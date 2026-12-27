package expo.modules.t3appupdate

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URISyntaxException
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.concurrent.thread

internal const val LATEST_RELEASE_URL =
  "https://api.github.com/repos/Kiriketsuki/deva-code/releases/latest"
internal const val MAX_APK_BYTES = 300L * 1024 * 1024
internal const val MAX_REDIRECTS = 3
private const val MAX_ANSWER_BYTES = 2 * 1024 * 1024

// app.config.ts gives the same hosts to the network security configuration.
private val GITHUB_HOSTS = setOf(
  "api.github.com",
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
)
private val REDIRECTS = setOf(301, 302, 303, 307, 308)

/** A request ends when fewer than [bytes] arrive in a window of [ms]. */
internal class Window(val ms: Long, val bytes: Long)

// The whole answer of a check must arrive in one window. A download may take long, but not stand still.
private val ANSWER_WINDOW = Window(30_000, Long.MAX_VALUE)
private val DOWNLOAD_WINDOW = Window(60_000, 256L * 1024)

/**
 * [reason] is the code that the app shows a text for. The message names only the kind of the cause,
 * because the message of a network error can hold a signed address.
 */
internal class UpdateException(val reason: String, cause: Throwable? = null) :
  Exception("The app update stopped: $reason${cause?.let { " (${it.javaClass.simpleName})" } ?: ""}.")

internal fun requireGitHub(uri: URI): URL {
  val allowed = uri.scheme == "https" && uri.host in GITHUB_HOSTS &&
    uri.port in setOf(-1, 443) && uri.rawUserInfo == null
  if (!allowed) throw UpdateException("address")
  return uri.toURL()
}

/** Copies exactly [size] bytes and returns their SHA-256. */
internal fun copyWithHash(
  input: InputStream,
  output: OutputStream,
  size: Long,
  onTotal: (Long) -> Unit = {},
): String {
  val digest = MessageDigest.getInstance("SHA-256")
  val buffer = ByteArray(64 * 1024)
  var total = 0L
  while (true) {
    val count = input.read(buffer)
    if (count < 0) break
    total += count
    if (total > size) throw UpdateException("size")
    try {
      output.write(buffer, 0, count)
    } catch (error: IOException) {
      throw UpdateException("storage", error)
    }
    digest.update(buffer, 0, count)
    onTotal(total)
  }
  if (total != size) throw UpdateException("network")
  return digest.digest().joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
}

/** One request or one download. It sends no cookie, no login and nothing about the device. */
internal class GitHubClient(
  private val answerWindow: Window = ANSWER_WINDOW,
  private val downloadWindow: Window = DOWNLOAD_WINDOW,
  private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
  @Volatile private var active: HttpURLConnection? = null

  @Volatile private var cancelled = false

  @Volatile private var received = 0L

  fun cancel() {
    cancelled = true
    // The other thread can close the same connection at this moment.
    runCatching { active?.disconnect() }
  }

  fun latestRelease(): Map<String, Any?> = within(answerWindow) {
    request(LATEST_RELEASE_URL, "application/vnd.github+json") { connection ->
      val status = connection.responseCode
      mapOf(
        "status" to status,
        "body" to if (status == 200) readText(connection.inputStream) else null,
        "retryAfter" to connection.getHeaderField("Retry-After"),
        "rateLimitReset" to connection.getHeaderField("X-RateLimit-Reset"),
      )
    }
  }

  /** Leaves [target] only if it is complete and has the hash. */
  fun download(
    address: String,
    size: Long,
    sha256: String,
    target: File,
    onPercent: (Int) -> Unit,
  ) {
    if (size !in 1..MAX_APK_BYTES) throw UpdateException("size")
    val folder = target.parentFile ?: throw UpdateException("storage")
    folder.mkdirs()
    if (folder.usableSpace < size) throw UpdateException("storage")
    within(downloadWindow) { downloadTo(target, folder, address, size, sha256, onPercent) }
  }

  private fun downloadTo(
    target: File,
    folder: File,
    address: String,
    size: Long,
    sha256: String,
    onPercent: (Int) -> Unit,
  ) {
    // A canceled download can end after the next one starts, so each has a file of its own.
    val part = try {
      File.createTempFile(target.name, ".part", folder)
    } catch (error: IOException) {
      throw UpdateException("storage", error)
    }
    var percent = -1
    try {
      val hash = request(address, "application/octet-stream") { connection ->
        if (connection.responseCode != 200) throw UpdateException("network")
        part.outputStream().use { output ->
          copyWithHash(connection.inputStream, output, size) { total ->
            received = total
            val next = (total * 100 / size).toInt()
            if (next != percent && !cancelled) onPercent(next)
            percent = next
          }
        }
      }
      if (hash != sha256) throw UpdateException("hash")
      if (cancelled) throw UpdateException("cancelled")
      if (!part.renameTo(target)) throw UpdateException("storage")
    } finally {
      part.delete()
    }
  }

  /**
   * Runs [work] on its own thread and stops to wait after a window with too few bytes. A timeout of
   * the connection counts for one read only, so a slow server could hold the app for hours.
   */
  private fun <T> within(window: Window, work: () -> T): T {
    val task = FutureTask(work)
    thread(isDaemon = true, name = "app-update") { task.run() }
    var seen = 0L
    while (true) {
      try {
        return task.get(window.ms, TimeUnit.MILLISECONDS)
      } catch (error: ExecutionException) {
        throw error.cause ?: error
      } catch (error: TimeoutException) {
        val total = received
        if (total - seen < window.bytes) {
          val reason = if (cancelled) "cancelled" else "network"
          cancel()
          throw UpdateException(reason, error)
        }
        seen = total
      }
    }
  }

  private fun <T> request(
    address: String,
    accept: String,
    read: (HttpURLConnection) -> T,
  ): T {
    try {
      var uri = URI(address)
      repeat(MAX_REDIRECTS + 1) {
        val connection = open(requireGitHub(uri))
        active = connection
        try {
          connection.instanceFollowRedirects = false
          connection.useCaches = false
          connection.connectTimeout = 15_000
          connection.readTimeout = 30_000
          // The default names the model of the phone.
          connection.setRequestProperty("User-Agent", "Deva-Code")
          connection.setRequestProperty("Accept", accept)
          if (cancelled) throw UpdateException("cancelled")
          if (connection.responseCode !in REDIRECTS) return read(connection)
          uri = uri.resolve(connection.getHeaderField("Location") ?: throw UpdateException("address"))
        } finally {
          connection.disconnect()
        }
      }
      throw UpdateException("address")
    } catch (error: Exception) {
      throw when {
        cancelled -> UpdateException("cancelled")
        error is UpdateException -> error
        error is URISyntaxException || error is IllegalArgumentException -> UpdateException("address")
        else -> UpdateException("network", error)
      }
    } finally {
      active = null
    }
  }

  private fun readText(input: InputStream): String {
    val bytes = input.use { it.readNBytesUpTo(MAX_ANSWER_BYTES + 1) }
    if (bytes.size > MAX_ANSWER_BYTES) throw UpdateException("size")
    return bytes.toString(Charsets.UTF_8)
  }
}

// InputStream.readNBytes needs Android 13.
private fun InputStream.readNBytesUpTo(limit: Int): ByteArray {
  val output = java.io.ByteArrayOutputStream()
  val buffer = ByteArray(16 * 1024)
  while (output.size() < limit) {
    val count = read(buffer, 0, minOf(buffer.size, limit - output.size()))
    if (count < 0) break
    output.write(buffer, 0, count)
  }
  return output.toByteArray()
}

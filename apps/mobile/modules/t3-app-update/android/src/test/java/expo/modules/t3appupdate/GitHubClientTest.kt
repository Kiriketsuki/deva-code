package expo.modules.t3appupdate

import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.rules.Timeout

private const val APK = "https://github.com/Kiriketsuki/deva-code/releases/download/v1/app.apk"
private const val STORE = "https://release-assets.githubusercontent.com/file?sig=secret"
private val CONTENT = "the new app".toByteArray()

// echo -n "the new app" | sha256sum
private const val HASH = "8db16634afbe5aa693b640f1f04138f752b2fe98ab8747e1e7c1c32858341bc8"

private class Reply(
  val status: Int,
  val headers: Map<String, String> = emptyMap(),
  val body: InputStream = ByteArrayInputStream(CONTENT),
)

/** Gives [first], then holds the reader like a silent server. [close] frees it like a closed socket. */
private class SlowBody(private val first: ByteArray, private val endsOnClose: Boolean = true) :
  InputStream() {
  val reading = CountDownLatch(1)
  val released = CountDownLatch(1)
  private var given = false

  override fun read(): Int = error("The client reads blocks.")

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
    if (!given) {
      given = true
      first.copyInto(buffer, offset)
      return first.size
    }
    reading.countDown()
    released.await()
    throw SocketTimeoutException("closed")
  }

  override fun close() {
    if (endsOnClose) released.countDown()
  }
}

private class FakeConnection(url: URL, private val reply: Reply) : HttpURLConnection(url) {
  override fun connect() = Unit
  override fun disconnect() = (reply.body as? SlowBody)?.close() ?: Unit
  override fun usingProxy() = false
  override fun getResponseCode() = reply.status
  override fun getHeaderField(name: String) = reply.headers[name]
  override fun getInputStream() = reply.body
}

class GitHubClientTest {
  @get:Rule val folder = TemporaryFolder()

  // A lost time limit must fail a test, not stop the run.
  @get:Rule val limit: Timeout = Timeout.seconds(20)
  private val opened = mutableListOf<FakeConnection>()
  private val target get() = File(folder.root, "app.apk")

  private fun client(vararg replies: Reply, window: Window = Window(60_000, 1)) =
    GitHubClient(answerWindow = window, downloadWindow = window) { url ->
      FakeConnection(url, replies[minOf(opened.size, replies.lastIndex)]).also(opened::add)
    }

  private fun <T> start(work: () -> T) = FutureTask(work).also { thread { it.run() } }

  private fun files() = folder.root.listFiles().orEmpty().map { it.name }

  private fun reason(work: () -> Unit) = assertThrows(UpdateException::class.java, work).reason

  private fun redirect(location: String) = Reply(302, mapOf("Location" to location))

  private fun GitHubClient.get(size: Long = CONTENT.size.toLong(), sha256: String = HASH) =
    download(APK, size, sha256, target) {}

  @Test
  fun followsARedirectToTheFileStoreOfGitHub() {
    client(redirect(STORE), Reply(200)).get()
    assertArrayEquals(CONTENT, target.readBytes())
    assertEquals(listOf(APK, STORE), opened.map { it.url.toString() })
    assertTrue(opened.none { it.instanceFollowRedirects })
    assertTrue(opened.all { it.getRequestProperty("User-Agent") == "Deva-Code" })
  }

  @Test
  fun opensOnlyHttpsAddressesOfTheFixedHosts() {
    for (address in listOf(
      "http://github.com/a",
      "https://github.com.example.com/a",
      "https://example.com/github.com",
      "https://evilgithub.com/a",
      "https://raw.githubusercontent.com/a",
      "https://github.com@example.com/a",
      "https://user@github.com/a",
      "https://github.com:8443/a",
      "file:///data/app.apk",
      "//example.com/a",
    )) {
      opened.clear()
      assertEquals(address, "address", reason { client(redirect(address), Reply(200)).get() })
      assertEquals(address, 1, opened.size)
      assertFalse(target.exists())
    }
    assertEquals("github.com", requireGitHub(URI(APK)).host)
  }

  @Test
  fun stopsAfterTooManyRedirects() {
    assertEquals("address", reason { client(redirect(APK)).get() })
    assertEquals(MAX_REDIRECTS + 1, opened.size)
  }

  @Test
  fun keepsNoFileThatIsNotTheAnnouncedOne() {
    val size = CONTENT.size.toLong()
    assertEquals("hash", reason { client(Reply(200)).get(sha256 = "0".repeat(64)) })
    assertEquals("size", reason { client(Reply(200)).get(size = size - 1) })
    assertEquals("network", reason { client(Reply(200)).get(size = size + 1) })
    assertEquals("network", reason { client(Reply(404)).get() })
    assertTrue(folder.root.listFiles().orEmpty().isEmpty())
  }

  @Test
  fun refusesAFileAboveTheFixedLimitWithoutARequest() {
    assertEquals("size", reason { client(Reply(200)).get(size = MAX_APK_BYTES + 1) })
    assertEquals(0, opened.size)
  }

  @Test
  fun aLostConnectionLeavesNoFileAndNoAddressInTheMessage() {
    val lost = object : InputStream() {
      override fun read(): Int = throw SocketTimeoutException("timeout at $STORE")
    }
    val error = assertThrows(UpdateException::class.java) {
      client(redirect(STORE), Reply(200, body = lost)).get()
    }
    assertEquals("network", error.reason)
    assertFalse(error.stackTraceToString().contains("secret"))
    assertTrue(folder.root.listFiles().orEmpty().isEmpty())
  }

  @Test
  fun cancelEndsTheDownloadAndDeletesTheHalfFile() {
    lateinit var client: GitHubClient
    val body = object : InputStream() {
      override fun read(): Int = 1.also { client.cancel() }
    }
    client = client(Reply(200, body = body))
    assertEquals("cancelled", reason { client.get() })
    assertTrue(folder.root.listFiles().orEmpty().isEmpty())
  }

  @Test
  fun aSlowAnswerEndsTheCheckAfterOneWindowAlsoWhenTheSocketStaysOpen() {
    for (endsOnClose in listOf(true, false)) {
      val body = SlowBody("{".toByteArray(), endsOnClose)
      val check = client(Reply(200, body = body), window = Window(50, Long.MAX_VALUE))
      assertEquals("network", reason { check.latestRelease() })
      body.released.countDown()
    }
  }

  @Test
  fun aDownloadThatStandsStillEndsAndLeavesNoFile() {
    val body = SlowBody(CONTENT.copyOf(4))
    val stalled = client(Reply(200, body = body), window = Window(50, 5))
    assertEquals("network", reason { stalled.get() })
    body.released.await(5, TimeUnit.SECONDS)
    assertFalse(target.exists())
  }

  @Test
  fun aSlowDownloadGoesOnWhileEnoughBytesArrive() {
    var left = CONTENT.toList()
    val body = object : InputStream() {
      override fun read(): Int = error("The client reads blocks.")
      override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        val next = left.firstOrNull() ?: return -1
        left = left.drop(1)
        Thread.sleep(40)
        buffer[offset] = next
        return 1
      }
    }
    client(Reply(200, body = body), window = Window(200, 1)).get()
    assertArrayEquals(CONTENT, target.readBytes())
  }

  @Test
  fun theLateEndOfACanceledDownloadLeavesTheNextOneAlone() {
    val old = SlowBody(CONTENT.copyOf(4), endsOnClose = false)
    val first = client(Reply(200, body = old))
    val canceled = start { reason { first.get() } }
    old.reading.await()
    first.cancel()

    val rest = CountDownLatch(1)
    val started = CountDownLatch(1)
    val next = object : InputStream() {
      private var given = false
      override fun read(): Int = error("The client reads blocks.")
      override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (given) return -1
        started.countDown()
        rest.await()
        given = true
        CONTENT.copyInto(buffer, offset)
        return CONTENT.size
      }
    }
    opened.clear()
    val second = start { client(Reply(200, body = next)).get() }
    started.await()
    old.released.countDown()
    assertEquals("cancelled", canceled.get())
    rest.countDown()
    second.get()
    assertArrayEquals(CONTENT, target.readBytes())
    assertEquals(listOf(target.name), files())
  }

  @Test
  fun givesTheResetTimeOfARefusedCheck() {
    val answer = client(Reply(403, mapOf("X-RateLimit-Reset" to "1798347665"))).latestRelease()
    assertEquals(403, answer["status"])
    assertEquals(null, answer["body"])
    assertEquals("1798347665", answer["rateLimitReset"])
    assertEquals(LATEST_RELEASE_URL, opened.single().url.toString())
  }
}

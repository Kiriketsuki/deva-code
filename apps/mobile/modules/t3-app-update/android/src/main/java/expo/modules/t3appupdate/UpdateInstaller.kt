package expo.modules.t3appupdate

import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.IntentCompat
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred

/**
 * One install session of Android at a time. The session gets the bytes whose hash is checked, so
 * the file can not change between the check and the installation.
 */
internal object UpdateInstaller {
  private const val NONE = -1
  private val copyLock = Any()
  private var checkedSession = NONE
  private var waitingSession = NONE
  private var result: CompletableDeferred<String>? = null

  /** The installer page of Android, until the app shows it. */
  @Volatile private var confirmation: Intent? = null

  /** Shows [confirmation] at once if the app is in front. */
  @Volatile var onConfirmation: (() -> Unit)? = null

  /**
   * Copies [file] into a new session. A file that fails a check leaves no session and is deleted.
   * The copy holds only [copyLock], because the main thread needs the other lock for a result.
   */
  fun prepare(context: Context, file: File, sha256: String) = synchronized(copyLock) {
    abandon(context)
    val installer = context.packageManager.packageInstaller
    var session = NONE
    try {
      val size = file.length()
      session = installer.createSession(sessionParams(context, size))
      val hash = installer.openSession(session).use { open ->
        open.openWrite("update", 0, size).use { output ->
          file.inputStream().use { copyWithHash(it, output, size) }.also { open.fsync(output) }
        }
      }
      if (hash != sha256) throw UpdateException("hash")
      requireUpdate(context, file)
      synchronized(this) { checkedSession = session }
    } catch (error: Exception) {
      if (session != NONE) abandonSession(installer, session)
      val fault = error as? UpdateException
      if (fault != null && fault.reason != "storage") file.delete()
      throw fault ?: UpdateException(if (error is IOException) "storage" else "unknown", error)
    }
  }

  /** Gives the checked session to Android. Android asks the person, and the result follows. */
  @Synchronized
  fun commit(context: Context): CompletableDeferred<String> {
    val session = checkedSession
    if (session == NONE) throw UpdateException("unknown")
    checkedSession = NONE
    waitingSession = session
    val answer = CompletableDeferred<String>()
    result = answer
    context.packageManager.packageInstaller.openSession(session).use {
      it.commit(resultIntent(context, session).intentSender)
    }
    return answer
  }

  /** Ends each session of this app, also one from before a restart. */
  @Synchronized
  fun abandon(context: Context) {
    checkedSession = NONE
    waitingSession = NONE
    confirmation = null
    result?.complete("cancelled")
    result = null
    val installer = context.packageManager.packageInstaller
    installer.mySessions.forEach { abandonSession(installer, it.sessionId) }
  }

  /** Opens the installer page once. A phone that refuses the page ends the session as "blocked". */
  fun showConfirmation(context: Context, open: (Intent) -> Unit) {
    val page = confirmation ?: return
    confirmation = null
    try {
      open(page)
    } catch (_: ActivityNotFoundException) {
      refuse(context)
    } catch (_: SecurityException) {
      refuse(context)
    }
  }

  @Synchronized
  private fun refuse(context: Context) {
    result?.complete("blocked")
    abandon(context)
  }

  @Synchronized
  internal fun onResult(intent: Intent) {
    // An abandoned session can still report its end.
    val session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, NONE)
    if (session == NONE || session != waitingSession) return
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      confirmation = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
      onConfirmation?.invoke()
      return
    }
    waitingSession = NONE
    confirmation = null
    result?.complete(resultReason(status))
    result = null
  }

  private fun resultReason(status: Int) = when (status) {
    PackageInstaller.STATUS_SUCCESS -> "installed"
    PackageInstaller.STATUS_FAILURE_ABORTED -> "cancelled"
    PackageInstaller.STATUS_FAILURE_BLOCKED -> "blocked"
    PackageInstaller.STATUS_FAILURE_STORAGE -> "storage"
    else -> "refused"
  }

  private fun sessionParams(context: Context, size: Long) =
    PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(context.packageName)
      setSize(size)
      if (Build.VERSION.SDK_INT >= 26) setInstallReason(PackageManager.INSTALL_REASON_USER)
      if (Build.VERSION.SDK_INT >= 31) {
        setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
      }
    }

  /** Android puts the result into the intent, so it must be mutable. It names its one receiver. */
  internal fun resultIntent(context: Context, session: Int): PendingIntent = PendingIntent.getBroadcast(
    context,
    session,
    Intent(context, InstallResultReceiver::class.java).setPackage(context.packageName),
    PendingIntent.FLAG_UPDATE_CURRENT or
      if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0,
  )

  private fun abandonSession(installer: PackageInstaller, session: Int) {
    // Android refuses this for a session that has just ended.
    runCatching { installer.abandonSession(session) }
  }
}

class InstallResultReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = UpdateInstaller.onResult(intent)
}

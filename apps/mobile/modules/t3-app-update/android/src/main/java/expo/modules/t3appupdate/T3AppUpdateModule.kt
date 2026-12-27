package expo.modules.t3appupdate

import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class T3AppUpdateModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("unknown", "The app is not active.", null)

  @Volatile private var download: GitHubClient? = null

  override fun definition() = ModuleDefinition {
    Name("T3AppUpdate")
    Events("onDownloadProgress")

    OnCreate { UpdateInstaller.onConfirmation = ::showConfirmation }
    OnDestroy {
      UpdateInstaller.onConfirmation = null
      download?.cancel()
    }
    OnActivityEntersForeground { showConfirmation() }

    AsyncFunction("latestRelease") Coroutine { -> offMain { GitHubClient().latestRelease() } }

    AsyncFunction("keepOnly") Coroutine { sha256: String? ->
      offMain {
        UpdateInstaller.abandon(context)
        val wanted = sha256?.let(::updateFile)
        updateFolder().listFiles().orEmpty().filter { it != wanted }.forEach { it.delete() }
        wanted?.isFile == true
      }
    }

    AsyncFunction("download") Coroutine { url: String, size: Long, sha256: String ->
      val client = GitHubClient()
      download = client
      offMain {
        client.download(url, size, sha256, updateFile(sha256)) { percent ->
          sendEvent("onDownloadProgress", mapOf("percent" to percent))
        }
      }
    }

    AsyncFunction("cancelDownload") { download?.cancel() }

    AsyncFunction("prepareInstall") Coroutine { sha256: String ->
      offMain { UpdateInstaller.prepare(context, updateFile(sha256), sha256) }
    }

    AsyncFunction("confirmInstall") Coroutine { ->
      offMain { UpdateInstaller.commit(context) }.await()
    }

    AsyncFunction("cancelInstall") { UpdateInstaller.abandon(context) }

    Function("canInstall") { canInstall() }

    Function("openInstallPermission") {
      val activity = appContext.currentActivity
      activity != null && openFirst(installPermissionPages(context.packageName), activity::startActivity)
    }
  }

  private suspend fun <T> offMain(work: () -> T): T = withContext(Dispatchers.IO) {
    try {
      work()
    } catch (error: UpdateException) {
      throw CodedException(error.reason, error.message, null)
    }
  }

  @Suppress("DEPRECATION")
  private fun canInstall() = if (Build.VERSION.SDK_INT >= 26) {
    context.packageManager.canRequestPackageInstalls()
  } else {
    Settings.Secure.getInt(context.contentResolver, Settings.Secure.INSTALL_NON_MARKET_APPS, 0) == 1
  }

  private fun updateFolder() = File(context.cacheDir, "app-update")

  private fun updateFile(sha256: String): File {
    if (!SHA256.matches(sha256)) throw UpdateException("hash")
    return File(updateFolder(), "$sha256.apk")
  }

  /** Android lets only an app in front open the installer page. Else the page waits for the return. */
  private fun showConfirmation() {
    val activity = appContext.currentActivity ?: return
    val state = (activity as? LifecycleOwner)?.lifecycle?.currentState ?: return
    if (!state.isAtLeast(Lifecycle.State.STARTED)) return
    UpdateInstaller.showConfirmation(context, activity::startActivity)
  }

  private companion object {
    val SHA256 = Regex("[0-9a-f]{64}")
  }
}

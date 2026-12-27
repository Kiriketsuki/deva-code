package expo.modules.t3appupdate

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings

/** The page for this app first, then the list of all apps, then the info page of this app. */
internal fun installPermissionPages(packageName: String): List<Intent> {
  val app = Uri.parse("package:$packageName")
  val sources = if (Build.VERSION.SDK_INT >= 26) {
    listOf(
      Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, app),
      Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES),
    )
  } else {
    listOf(Intent(Settings.ACTION_SECURITY_SETTINGS))
  }
  return sources + Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app)
}

/** A phone maker can leave out or protect a page. */
internal fun openFirst(pages: List<Intent>, open: (Intent) -> Unit): Boolean = pages.any { page ->
  try {
    open(page)
    true
  } catch (_: ActivityNotFoundException) {
    false
  } catch (_: SecurityException) {
    false
  }
}

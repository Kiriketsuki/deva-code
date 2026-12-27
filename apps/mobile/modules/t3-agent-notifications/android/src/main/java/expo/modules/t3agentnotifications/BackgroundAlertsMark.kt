package expo.modules.t3agentnotifications

import android.content.Context
import android.util.Log
import java.io.File
import java.io.IOException

internal data class BackgroundAlertsText(val channel: String, val title: String)

/**
 * Says that the person wants background alerts, with the translated texts of the notification.
 * Android restores preferences on a new phone, but not this folder, so a first install has no mark.
 */
internal object BackgroundAlertsMark {
  private const val TAG = "BackgroundAlertsMark"

  private fun file(context: Context) = File(context.noBackupFilesDir, "background-alerts-wanted")

  fun read(context: Context): BackgroundAlertsText? = try {
    file(context).takeIf { it.exists() }?.readLines()?.takeIf { it.size == 2 }
      ?.let { (channel, title) -> BackgroundAlertsText(channel, title) }
  } catch (error: IOException) {
    Log.w(TAG, "The mark is not readable. Alerts start later.", error)
    null
  }

  fun write(context: Context, text: BackgroundAlertsText) {
    if (read(context) == text) return
    try {
      file(context).writeText("${text.channel}\n${text.title}")
    } catch (error: IOException) {
      Log.w(TAG, "The mark is not writable. Alerts start later.", error)
    }
  }

  fun clear(context: Context) {
    val mark = file(context)
    if (mark.exists() && !mark.delete()) Log.w(TAG, "Android did not delete the mark.")
  }
}

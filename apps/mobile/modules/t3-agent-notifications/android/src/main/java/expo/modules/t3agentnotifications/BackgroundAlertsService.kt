package expo.modules.t3agentnotifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.Promise

class BackgroundAlertsService : Service() {
  private var task: Pair<HeadlessJsTaskContext, Int>? = null

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent == null || intent.getIntExtra("request", -1) != request) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    val react = (application as ReactApplication).reactHost?.currentReactContext
    val started = react != null && react.hasActiveReactInstance() &&
      NotificationManagerCompat.from(this).areNotificationsEnabled() && promote(intent, react)
    if (!started) stopSelf(startId)
    complete(started)
    return START_NOT_STICKY
  }

  private fun promote(intent: Intent, react: ReactContext): Boolean {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return false
    val channel = intent.getStringExtra("channel").orEmpty()
    val title = intent.getStringExtra("title").orEmpty()
    if (Build.VERSION.SDK_INT >= 26) {
      val manager = getSystemService(NotificationManager::class.java)
      val connection = NotificationChannel(CHANNEL, channel, NotificationManager.IMPORTANCE_LOW)
      connection.setSound(null, null)
      manager.createNotificationChannel(connection)
    }
    val open = PendingIntent.getActivity(
      this,
      NOTIFICATION,
      launch,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val notice = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.agent_activity_mark)
      .setContentTitle(title)
      .setContentIntent(open)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setGroup(CHANNEL)
      .setSilent(true)
      .setOngoing(true)
      .build()
    val type =
      if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
    return try {
      ServiceCompat.startForeground(this, NOTIFICATION, notice, type)
      if (task == null) {
        // Use the live React host without the wake lock that HeadlessJsTaskService acquires.
        val tasks = HeadlessJsTaskContext.getInstance(react)
        val config = HeadlessJsTaskConfig("DevaBackgroundAlerts", Arguments.createMap(), 0L, true)
        task = tasks to tasks.startTask(config)
      }
      instance = this
      true
    } catch (_: IllegalStateException) {
      false
    } catch (_: SecurityException) {
      false
    }
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    task?.let { (tasks, id) -> tasks.finishTask(id) }
    task = null
    super.onDestroy()
  }

  companion object {
    private const val NOTIFICATION = 281
    private const val CHANNEL = "background-alerts"

    @Volatile private var instance: BackgroundAlertsService? = null
    private var request = 0
    private val pending = mutableListOf<Promise>()

    val running: Boolean get() = instance != null

    // Serialize starts with stop on the main queue. A queued intent from before an off/on
    // switch must not own the next request or leave a task alive.
    fun start(context: Context?, channel: String, title: String, promise: Promise) {
      val react = context as? ReactContext
      if (react == null || react.lifecycleState != LifecycleState.RESUMED) {
        promise.resolve(false)
        return
      }
      pending.add(promise)
      if (pending.size > 1) return
      val intent = Intent(react, BackgroundAlertsService::class.java)
        .putExtra("request", ++request)
        .putExtra("channel", channel)
        .putExtra("title", title)
      try {
        // A visible start can be cancelled before promotion without a foreground-service timeout.
        if (react.startService(intent) == null) complete(false)
      } catch (_: IllegalStateException) {
        complete(false)
      } catch (_: SecurityException) {
        complete(false)
      }
    }

    fun stop(context: Context?) {
      if (!running && pending.isEmpty()) return
      request++
      complete(false)
      instance = null
      context?.stopService(Intent(context, BackgroundAlertsService::class.java))
    }

    private fun complete(started: Boolean) {
      pending.forEach { it.resolve(started) }
      pending.clear()
    }
  }
}

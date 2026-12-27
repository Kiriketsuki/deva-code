package expo.modules.t3agentnotifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.annotation.VisibleForTesting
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
      BackgroundStopTracker.markRunning(this)
      true
    } catch (_: IllegalStateException) {
      false
    } catch (_: SecurityException) {
      false
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    BackgroundStopTracker.clearRunningMark(this)
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    if (instance === this) {
      instance = null
      detach()
    }
    BackgroundReconnectAlarm.cancelAll(this)
    finishTask()
    super.onDestroy()
  }

  private fun finishTask() {
    task?.let { (tasks, id) -> tasks.finishTask(id) }
    task = null
  }

  companion object {
    private const val NOTIFICATION = 281
    private const val CHANNEL = "background-alerts"

    // Each start, stop and reload path writes this on the main thread.
    @Volatile
    @VisibleForTesting
    internal var instance: BackgroundAlertsService? = null
      set(value) {
        field = value
        BackgroundFrames.setServiceRunning(value != null)
      }
    private var owner: ReactApplication? = null
    private val beforeDestroy: () -> Unit = { stop() }
    private var request = 0
    private val pending = mutableListOf<Promise>()

    val running: Boolean get() = instance != null

    // Serialize starts with stop on the main queue. A queued intent from before an off/on
    // switch must not own the next request or leave a task alive.
    fun start(context: Context?, channel: String, title: String, promise: Promise) {
      val react = (context as? ReactContext)?.takeIf { it.lifecycleState == LifecycleState.RESUMED }
      val app = react?.applicationContext as? ReactApplication
      val host = app?.reactHost?.takeIf { it.currentReactContext === react }
      if (running || react == null || host == null) {
        promise.resolve(running)
        return
      }
      pending.add(promise)
      if (pending.size > 1) return
      // Both reload and shutdown invoke this listener on the UI thread before ReactContext.destroy.
      owner = app
      host.addBeforeDestroyListener(beforeDestroy)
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

    fun stop() {
      val context = instance ?: (owner as? Context) ?: return
      request++
      instance?.finishTask()
      instance = null
      BackgroundStopTracker.clearRunningMark(context)
      BackgroundReconnectAlarm.cancelAll(context)
      complete(false)
      context.stopService(Intent(context, BackgroundAlertsService::class.java))
    }

    private fun detach() {
      owner?.reactHost?.removeBeforeDestroyListener(beforeDestroy)
      owner = null
    }

    private fun complete(started: Boolean) {
      if (!started) detach()
      pending.forEach { it.resolve(started) }
      pending.clear()
    }
  }
}

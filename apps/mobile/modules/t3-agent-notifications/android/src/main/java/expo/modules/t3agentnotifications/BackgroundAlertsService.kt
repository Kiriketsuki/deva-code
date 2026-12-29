package expo.modules.t3agentnotifications

import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.VisibleForTesting
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.WritableMap
import com.facebook.react.common.LifecycleState
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.Promise
import kotlin.concurrent.thread

class BackgroundAlertsService : Service() {
  private var task: Pair<HeadlessJsTaskContext, Int>? = null
  private var waiting: ReactInstanceEventListener? = null
  private val handler = Handler(Looper.getMainLooper())
  private val giveUp = Runnable { abandon() }
  private var settled = false
  private var written = false

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent == null || intent.getIntExtra("request", -1) != request) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    val started = if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
      denied("Notifications are disabled")
    } else promote()
    if (!started) {
      stopSelf(startId)
      BackgroundStopTracker.recordNotStarted(this)
      complete(false)
    }
    return START_NOT_STICKY
  }

  private var displayed: BackgroundAlertsText? = null

  private fun notification(text: BackgroundAlertsText): Notification? {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    if (Build.VERSION.SDK_INT >= 26) {
      val manager = getSystemService(NotificationManager::class.java)
      val connection = NotificationChannel(CHANNEL, text.channel, NotificationManager.IMPORTANCE_LOW)
      connection.setSound(null, null)
      manager.createNotificationChannel(connection)
    }
    val open = PendingIntent.getActivity(
      this,
      NOTIFICATION,
      launch,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.agent_activity_mark)
      .setContentTitle(text.title)
      .setContentIntent(open)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setGroup(CHANNEL)
      .setSilent(true)
      .setOngoing(true)
      .build()
  }

  private fun refresh(text: BackgroundAlertsText) {
    if (displayed == text) return
    try {
      val notice = notification(text) ?: return
      getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notice)
      displayed = text
    } catch (error: SecurityException) {
      Log.w(TAG, "Cannot update the background alert notification.", error)
    }
  }

  private fun promote(): Boolean {
    val text = requestedText ?: return denied("Missing notification text")
    val type =
      if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
    return try {
      val notice = notification(text) ?: return denied("Missing launch activity")
      ServiceCompat.startForeground(this, NOTIFICATION, notice, type)
      displayed = text
      if (task == null && waiting == null) attachTask()
      instance = this
      settle()
      if (!settled) handler.postDelayed(giveUp, CONFIRM_LIMIT_MS)
      true
    } catch (error: IllegalStateException) {
      denied("Foreground promotion or task start failed", error)
    } catch (error: SecurityException) {
      denied("Foreground promotion denied", error)
    }
  }

  private fun attachTask() {
    val host = checkNotNull((application as ReactApplication).reactHost)
    val react = host.currentReactContext
    if (react != null && react.hasActiveReactInstance()) {
      startTask(react)
      return
    }
    val listener = object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        if (waiting !== this) return
        stopWaiting()
        try {
          startTask(context)
          settle()
        } catch (_: IllegalStateException) {
          abandon()
        }
      }
    }
    waiting = listener
    host.addReactInstanceEventListener(listener)
  }

  private fun startTask(react: ReactContext) {
    // Use the live React host without the wake lock that HeadlessJsTaskService acquires.
    val tasks = HeadlessJsTaskContext.getInstance(react)
    val config = HeadlessJsTaskConfig("DevaBackgroundAlerts", taskData(), 0L, true)
    task = tasks to tasks.startTask(config)
  }

  /** Alerts run only with the task and the word of JavaScript. A service without both closes no gap. */
  private fun settle() {
    if (settled || task == null || !confirmed) return
    settled = true
    handler.removeCallbacks(giveUp)
    val startedAt = System.currentTimeMillis()
    // The history writes to the disk at once. On the main thread that delays the first picture.
    thread(name = HISTORY_THREAD) {
      BackgroundStopTracker.markRunning(this, startedAt) { instance === this }
      // JavaScript reads the history right after the answer. A stop that came first already said false.
      handler.post {
        written = true
        if (instance === this) complete(true)
      }
    }
  }

  private fun stopWaiting() {
    waiting?.let { (application as ReactApplication).reactHost?.removeReactInstanceEventListener(it) }
    waiting = null
  }

  /** Ends a service that JavaScript never confirmed. Its notification must not promise alerts. */
  private fun abandon() {
    denied("React task or confirmation missing")
    stop()
    BackgroundStopTracker.recordNotStarted(this)
  }

  override fun onDestroy() {
    if (instance === this) {
      instance = null
      complete(false)
      BackgroundStopTracker.recordUserStop(this)
    }
    BackgroundReconnectAlarm.cancelAll(this)
    finishTask()
    super.onDestroy()
  }

  private fun finishTask() {
    handler.removeCallbacks(giveUp)
    stopWaiting()
    task?.let { (tasks, id) -> tasks.finishTask(id) }
    task = null
  }

  companion object {
    private const val TAG = "BackgroundAlertsService"
    private var requestedText: BackgroundAlertsText? = null

    private fun denied(reason: String, error: Exception? = null): Boolean {
      Log.w(TAG, "Background alerts did not start. $reason", error)
      return false
    }

    private const val NOTIFICATION = 281
    private const val CHANNEL = "background-alerts"
    private const val AGENT_ALERTS = "agent-alerts"

    // JavaScript needs about 5 seconds on an emulator, and more on a slow phone after an update.
    // If its saved servers never load, it never speaks. The clock stops while the phone sleeps, as React does.
    @VisibleForTesting
    internal const val CONFIRM_LIMIT_MS = 30_000L

    @VisibleForTesting
    internal const val HISTORY_THREAD = "background-alerts-history"

    // React Native makes this map in native code, which a unit test does not have.
    @VisibleForTesting
    internal var taskData: () -> WritableMap = { Arguments.createMap() }

    @VisibleForTesting
    internal fun resetForTesting() {
      decided = false
    }

    // Each start, stop and reload path writes this on the main thread.
    @Volatile
    @VisibleForTesting
    internal var instance: BackgroundAlertsService? = null
      set(value) {
        field = value
        BackgroundFrames.setServiceRunning(value != null)
      }

    // Set from a request until its service ends. Without an instance, the request is in flight.
    private var owner: ReactApplication? = null
    private val beforeDestroy: () -> Unit = {
      val app = owner as? Context
      val unconfirmed = instance?.settled != true
      stop()
      if (app != null && unconfirmed) BackgroundStopTracker.recordNotStarted(app)
    }
    private var request = 0

    // JavaScript asked for a start or a stop in this process.
    private var decided = false

    // JavaScript wants the present service, or the one that Android starts now. Each end takes this back.
    private var confirmed = false
    private val pending = mutableListOf<Promise>()

    val running: Boolean get() = instance != null

    /** Starts wanted alerts while the activity is on the screen, before JavaScript can ask. */
    fun startEarly(activity: Activity) {
      val visible = (activity as? LifecycleOwner)?.lifecycle?.currentState
        ?.isAtLeast(Lifecycle.State.STARTED) ?: false
      val app = activity.application
      val host = (app as? ReactApplication)?.reactHost
      if (running || !visible || host == null) return
      val text = BackgroundAlertsMark.read(app) ?: return
      if (!allowed(app) || request(app, host, text)) return
      complete(false)
      BackgroundStopTracker.recordNotStarted(app)
    }

    /** The person leaves before JavaScript could say if it wants alerts. Without a service it now stands still. */
    fun recordLeave(activity: Activity) {
      val app = activity.application
      // A request in flight still starts, or it records its own failure.
      if (owner == null && !decided && allowed(app)) {
        denied("Activity paused before a request")
        BackgroundStopTracker.recordNotStarted(app)
      }
    }

    private fun allowed(context: Context): Boolean {
      val manager = NotificationManagerCompat.from(context)
      return manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(AGENT_ALERTS)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    /** JavaScript wants alerts. It can say so in the background too, but it cannot start a service there. */
    fun confirm(promise: Promise) {
      decided = true
      // Without a service or a request there is nothing to confirm. A later early start must ask again.
      if (owner == null) return promise.resolve(false)
      confirmed = true
      pending.add(promise)
      instance?.settle()
      if (instance?.written == true) complete(true)
    }

    // Serialize starts with stop on the main queue. A queued intent from before an off/on
    // switch must not own the next request or leave a task alive.
    fun start(context: Context?, channel: String, title: String, promise: Promise) {
      decided = true
      val text = BackgroundAlertsText(channel, title)
      context?.let {
        BackgroundStopTracker.prepare(it)
        BackgroundAlertsMark.write(it, text)
      }
      if (owner != null) requestedText = text
      instance?.refresh(text)
      val react = (context as? ReactContext)?.takeIf { it.lifecycleState == LifecycleState.RESUMED }
      val app = react?.applicationContext as? Application
      val host = (app as? ReactApplication)?.reactHost?.takeIf { it.currentReactContext === react }
      if (running || app == null || host == null) {
        // The person switched the alerts on and left at once. Android allows no start from here.
        if (context != null && owner == null && allowed(context)) {
          denied("No resumed React activity")
          BackgroundStopTracker.recordNotStarted(context)
        }
        return confirm(promise)
      }
      pending.add(promise)
      if (pending.size > 1) return
      confirmed = true
      if (request(app, host, text)) return
      complete(false)
      BackgroundStopTracker.recordNotStarted(app)
    }

    private fun request(app: Application, host: ReactHost, text: BackgroundAlertsText): Boolean {
      // A new request replaces one that Android has not delivered yet.
      detach()
      // Both reload and shutdown invoke this listener on the UI thread before ReactContext.destroy.
      owner = app as ReactApplication
      host.addBeforeDestroyListener(beforeDestroy)
      requestedText = text
      val intent = Intent(app, BackgroundAlertsService::class.java).putExtra("request", ++request)
      return try {
        // A visible start can be cancelled before promotion without a foreground-service timeout.
        if (app.startService(intent) == null) return denied("Android found no service")
        BackgroundStopTracker.recordStarting(app)
        true
      } catch (error: IllegalStateException) {
        denied("Service request failed", error)
      } catch (error: SecurityException) {
        denied("Service request denied", error)
      }
    }

    /** Ends alerts that the person does not want or cannot get, so the next open starts none. */
    fun forget(context: Context?) {
      decided = true
      context?.let {
        BackgroundStopTracker.prepare(it)
        BackgroundAlertsMark.clear(it)
        BackgroundStopTracker.dropNotStarted(it)
      }
      stop()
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
      requestedText = null
    }

    private fun complete(started: Boolean) {
      if (!started) {
        detach()
        confirmed = false
      }
      pending.forEach { it.resolve(started) }
      pending.clear()
    }
  }
}

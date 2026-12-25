package expo.modules.t3agentnotifications

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock

internal interface ReconnectAlarmClock {
  fun elapsedRealtime(): Long
}

internal interface ReconnectAlarmPlatform {
  fun scheduleInexactWhileIdle(triggerAtElapsedMs: Long)
  fun cancelAlarm()
  fun acquireWakeLock(timeoutMs: Long)
  fun releaseWakeLock()
  fun postTimeout(task: Runnable, delayMs: Long)
  fun removeTimeout(task: Runnable)
  fun emitWakeEvent()
}

/**
 * Owns one inexact while-idle reconnect alarm and a bounded partial wake lock.
 * Runs on the main thread (via Expo module MAIN queue and BroadcastReceiver.onReceive).
 */
internal class ReconnectAlarmScheduler(
  private val clock: ReconnectAlarmClock,
  private val platform: ReconnectAlarmPlatform,
) {
  private var alertsActive = false
  private var missingIds: Set<String> = emptySet()
  private var intervalMs = INITIAL_INTERVAL_MS
  private var alarmScheduledAtMs: Long? = null
  private var wakeLockHeld = false
  private val wakeLockTimeout = Runnable { releaseWakeLock() }

  @Synchronized
  fun updateState(alertsActive: Boolean, missingIds: Set<String>) {
    if (!alertsActive || missingIds.isEmpty()) {
      this.alertsActive = alertsActive
      this.missingIds = missingIds
      intervalMs = INITIAL_INTERVAL_MS
      cancelAlarm()
      releaseWakeLock()
      return
    }

    val becameActive = !this.alertsActive
    val anyConnected = (this.missingIds - missingIds).isNotEmpty()
    val anyNewLoss = (missingIds - this.missingIds).isNotEmpty()
    this.alertsActive = true
    this.missingIds = missingIds

    if (becameActive || anyConnected || anyNewLoss) {
      intervalMs = INITIAL_INTERVAL_MS
    }

    val desiredAt = clock.elapsedRealtime() + intervalMs
    val currentScheduled = alarmScheduledAtMs
    if (
      currentScheduled == null ||
      ((becameActive || anyConnected || anyNewLoss) && desiredAt < currentScheduled)
    ) {
      alarmScheduledAtMs = desiredAt
      platform.scheduleInexactWhileIdle(desiredAt)
    }
  }

  @Synchronized
  fun onAlarmFired(processAlive: Boolean) {
    alarmScheduledAtMs = null
    if (!processAlive || !alertsActive || missingIds.isEmpty()) {
      cancelAlarm()
      releaseWakeLock()
      if (!processAlive) {
        alertsActive = false
        missingIds = emptySet()
        intervalMs = INITIAL_INTERVAL_MS
      }
      return
    }

    acquireWakeLock()
    intervalMs = (intervalMs * 2).coerceAtMost(MAX_INTERVAL_MS)
    val nextAt = clock.elapsedRealtime() + intervalMs
    alarmScheduledAtMs = nextAt
    platform.scheduleInexactWhileIdle(nextAt)
    platform.emitWakeEvent()
  }

  @Synchronized
  fun onAttemptFinished() {
    releaseWakeLock()
  }

  @Synchronized
  fun cancelAll() {
    alertsActive = false
    missingIds = emptySet()
    intervalMs = INITIAL_INTERVAL_MS
    cancelAlarm()
    releaseWakeLock()
  }

  private fun cancelAlarm() {
    alarmScheduledAtMs = null
    platform.cancelAlarm()
  }

  private fun acquireWakeLock() {
    platform.removeTimeout(wakeLockTimeout)
    platform.acquireWakeLock(WAKE_LOCK_TIMEOUT_MS)
    wakeLockHeld = true
    platform.postTimeout(wakeLockTimeout, WAKE_LOCK_TIMEOUT_MS)
  }

  private fun releaseWakeLock() {
    platform.removeTimeout(wakeLockTimeout)
    if (!wakeLockHeld) return
    wakeLockHeld = false
    platform.releaseWakeLock()
  }

  companion object {
    // Android inexact alarms add up to a 75% window, and Doze throttles while-idle alarms to 9m.
    // 8.5m -> 17m -> 34m keeps the first window end at 14.875m (<=15m) and max at 59.5m (<=60m).
    const val INITIAL_INTERVAL_MS = 510_000L
    const val MAX_INTERVAL_MS = 2_040_000L
    const val WAKE_LOCK_TIMEOUT_MS = 30_000L
  }
}

class ReconnectAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    BackgroundReconnectAlarm.onAlarmBroadcast(context)
  }
}

internal object BackgroundReconnectAlarm {
  private const val ALARM_REQUEST_CODE = 42301

  @Volatile
  var onWake: (() -> Unit)? = null

  @Volatile
  private var scheduler: ReconnectAlarmScheduler? = null

  private fun pendingIntent(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
      context.applicationContext,
      ALARM_REQUEST_CODE,
      Intent(context.applicationContext, ReconnectAlarmReceiver::class.java),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  @Synchronized
  private fun ensureScheduler(context: Context): ReconnectAlarmScheduler {
    scheduler?.let { return it }
    val appContext = context.applicationContext
    val created = ReconnectAlarmScheduler(
      clock = object : ReconnectAlarmClock {
        override fun elapsedRealtime() = SystemClock.elapsedRealtime()
      },
      platform = AndroidReconnectAlarmPlatform(appContext),
    )
    scheduler = created
    return created
  }

  fun sync(context: Context, alertsActive: Boolean, missingIds: Set<String>) {
    ensureScheduler(context).updateState(alertsActive, missingIds)
  }

  fun finishAttempt(context: Context) {
    scheduler?.onAttemptFinished()
  }

  fun cancelAll(context: Context) {
    scheduler?.cancelAll()
    val alarmManager = context.applicationContext.getSystemService(AlarmManager::class.java)
    alarmManager?.cancel(pendingIntent(context))
  }

  fun onAlarmBroadcast(context: Context) {
    val active = BackgroundAlertsService.running && onWake != null
    val current = scheduler
    if (!active || current == null) {
      // An inexact alarm cannot start a foreground service from the background on Android 12+.
      // Cancel cleanly so a dead process does not keep waking the device or crash.
      cancelAll(context)
      return
    }
    current.onAlarmFired(processAlive = true)
  }

  private class AndroidReconnectAlarmPlatform(
    private val appContext: Context,
  ) : ReconnectAlarmPlatform {
    private val handler = Handler(Looper.getMainLooper())
    private var wakeLock: PowerManager.WakeLock? = null

    override fun scheduleInexactWhileIdle(triggerAtElapsedMs: Long) {
      val alarmManager = appContext.getSystemService(AlarmManager::class.java) ?: return
      alarmManager.setAndAllowWhileIdle(
        AlarmManager.ELAPSED_REALTIME_WAKEUP,
        triggerAtElapsedMs,
        pendingIntent(appContext),
      )
    }

    override fun cancelAlarm() {
      val alarmManager = appContext.getSystemService(AlarmManager::class.java) ?: return
      alarmManager.cancel(pendingIntent(appContext))
    }

    override fun acquireWakeLock(timeoutMs: Long) {
      val lock = wakeLock ?: run {
        val powerManager = appContext.getSystemService(PowerManager::class.java) ?: return
        powerManager
          .newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "${appContext.packageName}:BackgroundReconnect",
          )
          .apply { setReferenceCounted(false) }
          .also { wakeLock = it }
      }
      lock.acquire(timeoutMs)
    }

    override fun releaseWakeLock() {
      val lock = wakeLock ?: return
      if (lock.isHeld) {
        lock.release()
      }
    }

    override fun postTimeout(task: Runnable, delayMs: Long) {
      handler.postDelayed(task, delayMs)
    }

    override fun removeTimeout(task: Runnable) {
      handler.removeCallbacks(task)
    }

    override fun emitWakeEvent() {
      onWake?.invoke()
    }
  }
}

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
 * Serialized across JS (sync Expo functions) and main threads (BroadcastReceiver, timeout, service lifecycle).
 */
internal class ReconnectAlarmScheduler(
  private val clock: ReconnectAlarmClock,
  private val platform: ReconnectAlarmPlatform,
) {
  private var alertsActive = false
  private var missingIds: Set<String> = emptySet()
  private var intervalMs = INITIAL_INTERVAL_MS
  private var alarmScheduledAtMs: Long? = null
  private var alarmWindowEndMs: Long? = null
  private var wakeLockHeld = false
  private val wakeLockTimeout = Runnable { onWakeLockTimeout() }

  @Synchronized
  fun updateState(alertsActive: Boolean, missingIds: Set<String>) {
    if (!alertsActive || missingIds.isEmpty()) {
      this.alertsActive = alertsActive
      this.missingIds = missingIds
      intervalMs = INITIAL_INTERVAL_MS
      cancelAlarmAndReleaseWakeLock()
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

    val now = clock.elapsedRealtime()
    val desiredAt = now + intervalMs
    val desiredWindowEnd = windowEndFor(now, intervalMs)
    val currentScheduled = alarmScheduledAtMs
    val currentWindowEnd = alarmWindowEndMs
    if (
      currentScheduled == null ||
      ((becameActive || anyConnected || anyNewLoss) &&
        (desiredAt < currentScheduled ||
          currentWindowEnd == null ||
          desiredWindowEnd < currentWindowEnd))
    ) {
      scheduleAlarm(now, intervalMs)
    }
  }

  @Synchronized
  fun onAlarmFired(processAlive: Boolean) {
    alarmScheduledAtMs = null
    alarmWindowEndMs = null
    if (!processAlive || !alertsActive || missingIds.isEmpty()) {
      if (!processAlive) {
        alertsActive = false
        missingIds = emptySet()
        intervalMs = INITIAL_INTERVAL_MS
      }
      cancelAlarmAndReleaseWakeLock()
      return
    }

    var scheduled = false
    try {
      acquireWakeLock()
      intervalMs = (intervalMs * 2).coerceAtMost(MAX_INTERVAL_MS)
      val now = clock.elapsedRealtime()
      val nextAt = now + intervalMs
      platform.scheduleInexactWhileIdle(nextAt)
      alarmScheduledAtMs = nextAt
      alarmWindowEndMs = windowEndFor(now, intervalMs)
      scheduled = true
      platform.emitWakeEvent()
    } catch (_: RuntimeException) {
      if (!scheduled) {
        alarmScheduledAtMs = null
        alarmWindowEndMs = null
      }
      releaseWakeLock()
    }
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
    cancelAlarmAndReleaseWakeLock()
  }

  @Synchronized
  private fun onWakeLockTimeout() {
    releaseWakeLock()
  }

  private fun scheduleAlarm(now: Long, delayMs: Long) {
    val triggerAt = now + delayMs
    try {
      platform.scheduleInexactWhileIdle(triggerAt)
      alarmScheduledAtMs = triggerAt
      alarmWindowEndMs = windowEndFor(now, delayMs)
    } catch (_: RuntimeException) {
      alarmScheduledAtMs = null
      alarmWindowEndMs = null
    }
  }

  private fun cancelAlarmAndReleaseWakeLock() {
    alarmScheduledAtMs = null
    alarmWindowEndMs = null
    try {
      platform.cancelAlarm()
    } catch (_: RuntimeException) {
      // Fall through so wake-lock release always runs even when AlarmManager.cancel throws.
    } finally {
      releaseWakeLock()
    }
  }

  private fun acquireWakeLock() {
    runCatching { platform.removeTimeout(wakeLockTimeout) }
    platform.acquireWakeLock(WAKE_LOCK_TIMEOUT_MS)
    wakeLockHeld = true
    runCatching { platform.postTimeout(wakeLockTimeout, WAKE_LOCK_TIMEOUT_MS) }
  }

  private fun releaseWakeLock() {
    runCatching { platform.removeTimeout(wakeLockTimeout) }
    if (!wakeLockHeld) return
    wakeLockHeld = false
    runCatching { platform.releaseWakeLock() }
  }

  private fun windowEndFor(now: Long, delayMs: Long): Long = now + (delayMs * 7L) / 4L

  companion object {
    // Android 15 emulator runs showed a +75% inexact window (8.5m -> +14m40s), and Doze throttles
    // while-idle alarms to 9m. 8.5m -> 17m -> 34m are scheduling targets; actual delivery can vary.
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

  @Synchronized
  fun sync(context: Context, alertsActive: Boolean, missingIds: Set<String>) {
    // Guard against a stale JS-thread sync racing after the foreground service stops.
    val effectiveActive = alertsActive && BackgroundAlertsService.running && onWake != null
    ensureScheduler(context).updateState(
      effectiveActive,
      if (effectiveActive) missingIds else emptySet(),
    )
  }

  @Synchronized
  fun finishAttempt(context: Context) {
    scheduler?.onAttemptFinished()
  }

  @Synchronized
  fun cancelAll(context: Context) {
    scheduler?.cancelAll()
    runCatching {
      val alarmManager = context.applicationContext.getSystemService(AlarmManager::class.java)
      alarmManager?.cancel(pendingIntent(context))
    }
  }

  @Synchronized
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

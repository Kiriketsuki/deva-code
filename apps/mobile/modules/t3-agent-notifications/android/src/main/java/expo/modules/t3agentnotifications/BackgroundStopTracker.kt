package expo.modules.t3agentnotifications

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import java.io.File
import java.io.IOException
import androidx.annotation.VisibleForTesting

internal enum class BackgroundStopCause(val wire: String) {
  SYSTEM("system"), BACKGROUND("background"), USER("user"), CRASH("crash"), ANR("anr"), UPDATE("update"), UNKNOWN("unknown"),
  NOT_STARTED("not-started"),
}

internal data class StopClassification(val cause: BackgroundStopCause, val mayBeBattery: Boolean)
internal data class RunningMark(val pid: Int, val startedAtMs: Long)
internal data class ProcessExitSample(val pid: Int, val timestampMs: Long, val reason: Int, val status: Int)
internal data class BackgroundStopRecord(val startedAtMs: Long, val endedAtMs: Long, val cause: BackgroundStopCause, val mayBeBattery: Boolean) {
  fun toWireMap(): Map<String, Any> = mapOf(
    "startedAt" to startedAtMs.toDouble(), "endedAt" to endedAtMs.toDouble(),
    "cause" to cause.wire, "mayBeBattery" to mayBeBattery,
  )
}

internal data class AndroidBatteryState(val ignoringBatteryOptimizations: Boolean, val backgroundRestricted: Boolean, val isXiaomi: Boolean) {
  fun toWireMap(): Map<String, Any> = mapOf(
    "ignoringBatteryOptimizations" to ignoringBatteryOptimizations,
    "backgroundRestricted" to backgroundRestricted, "isXiaomi" to isXiaomi,
  )
}

// POSIX signal numbers on Android (SIGILL=4, SIGTRAP=5, SIGABRT=6, SIGBUS=7, SIGFPE=8, SIGKILL=9, SIGSEGV=11, SIGSYS=31).
internal fun classifyExitReason(reason: Int, status: Int): StopClassification = when (reason) {
  ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> StopClassification(BackgroundStopCause.SYSTEM, true)
  ApplicationExitInfo.REASON_LOW_MEMORY, ApplicationExitInfo.REASON_FREEZER -> StopClassification(BackgroundStopCause.SYSTEM, false)
  ApplicationExitInfo.REASON_OTHER -> StopClassification(BackgroundStopCause.BACKGROUND, true)
  ApplicationExitInfo.REASON_SIGNALED -> when (status) {
    9 -> StopClassification(BackgroundStopCause.BACKGROUND, true)
    4, 5, 6, 7, 8, 11, 31 -> StopClassification(BackgroundStopCause.CRASH, false)
    else -> StopClassification(BackgroundStopCause.UNKNOWN, false)
  }
  ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_USER_STOPPED -> StopClassification(BackgroundStopCause.USER, false)
  ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE, ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> StopClassification(BackgroundStopCause.CRASH, false)
  ApplicationExitInfo.REASON_ANR -> StopClassification(BackgroundStopCause.ANR, false)
  ApplicationExitInfo.REASON_PACKAGE_UPDATED -> StopClassification(BackgroundStopCause.UPDATE, false)
  else -> StopClassification(BackgroundStopCause.UNKNOWN, false)
}

internal fun isXiaomiDevice(manufacturer: String?, brand: String?): Boolean =
  listOf(manufacturer, brand).any {
    it.equals("xiaomi", true) || it.equals("redmi", true) || it.equals("poco", true)
  }

internal const val MIN_USER_STOP_GAP_MS = 60_000L

internal fun resolvePreviousStop(
  mark: RunningMark?, currentPid: Int, nowMs: Long, elapsedRealtimeMs: Long, sdkInt: Int, exits: List<ProcessExitSample>,
): BackgroundStopRecord? {
  if (mark == null || mark.pid < 0 || mark.pid == currentPid || nowMs < mark.startedAtMs) return null
  if (sdkInt >= Build.VERSION_CODES.R) {
    val range = (mark.startedAtMs - 5_000L)..(nowMs + 5_000L)
    val exit = exits.firstOrNull { it.pid == mark.pid && it.timestampMs in range }
    if (exit != null) {
      val c = classifyExitReason(exit.reason, exit.status)
      val startedAt = exit.timestampMs.coerceIn(mark.startedAtMs, nowMs)
      if (c.cause == BackgroundStopCause.USER && nowMs - startedAt < MIN_USER_STOP_GAP_MS) return null
      return BackgroundStopRecord(startedAt, nowMs, c.cause, c.mayBeBattery)
    }
  }
  // Reboot fallback when no saved-PID exit exists; never blame the battery.
  val bootTime = nowMs - elapsedRealtimeMs
  if (bootTime > mark.startedAtMs + 5_000L && bootTime <= nowMs) {
    return BackgroundStopRecord(bootTime, nowMs, BackgroundStopCause.UNKNOWN, false)
  }
  return null
}

internal fun openBatterySettings(packageName: String, preferAppInfo: Boolean, startActivity: (Intent) -> Unit): Boolean {
  val appInfo = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
    .setData(Uri.fromParts("package", packageName, null))
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  val intents = if (preferAppInfo) listOf(appInfo) else listOf(
    Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    appInfo,
  )
  for (intent in intents) {
    try {
      startActivity(intent)
      return true
    } catch (_: ActivityNotFoundException) {
    } catch (_: SecurityException) {
    }
  }
  return false
}

internal object BackgroundStopTracker {
  private const val PREFS_NAME = "t3_background_alerts_stop"
  private const val KEY_STARTING = "starting"
  private var prepared = false
  private var interruptedAt: Long? = null
  private const val KEY_PID = "active_pid"
  private const val KEY_STARTED_AT = "active_started_at"
  private const val KEY_PENDING = "pending_stop"
  private const val KEY_NOT_STARTED = "not_started"
  private const val OPEN = -1L
  private var captured = false
  private var pendingStop: BackgroundStopRecord? = null
  private var pendingUserStopAtMs: Long? = null
  // Its own slot, because the stop before it can still wait for JavaScript.
  private var notStarted: BackgroundStopRecord? = null

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  // Android restores shared preferences on another phone. The local file stays here. On upgrade
  // the existing wanted mark identifies this installation before JavaScript writes a new one.
  @Synchronized fun prepare(context: Context) {
    if (prepared) return
    prepared = true
    val store = prefs(context)
    try {
      if (File(context.noBackupFilesDir, PREFS_NAME).createNewFile() && BackgroundAlertsMark.read(context) == null) {
        store.edit().clear().apply()
      }
    } catch (error: IOException) {
      Log.w("BackgroundStopTracker", "Cannot check the installation for alert history.", error)
    }
    interruptedAt = store.getLong(KEY_STARTING, -1L).takeIf { it >= 0L }
  }

  @Synchronized fun recordStarting(context: Context, nowMs: Long = System.currentTimeMillis()) {
    prepare(context)
    // Keep the earliest attempt through replacement requests. Write asynchronously and
    // defer the process exit query until history capture.
    val store = prefs(context)
    if (!store.contains(KEY_STARTING)) store.edit().putLong(KEY_STARTING, nowMs).apply()
  }

  private fun readMark(context: Context): RunningMark? {
    val store = prefs(context)
    val pid = store.getInt(KEY_PID, -1)
    val startedAt = store.getLong(KEY_STARTED_AT, -1L)
    return if (pid >= 0 && startedAt >= 0L) RunningMark(pid, startedAt) else null
  }

  private fun encodePending(r: BackgroundStopRecord) = "${r.startedAtMs},${r.endedAtMs},${r.cause.wire},${r.mayBeBattery}"

  private fun loadStoredPending(raw: String?) {
    val p = raw?.split(',') ?: return
    if (p.size != 4) return
    val start = p[0].toLongOrNull() ?: return
    val end = p[1].toLongOrNull() ?: return
    val cause = BackgroundStopCause.values().firstOrNull { it.wire == p[2] } ?: return
    if (start < 0L) return
    if (end == -1L && cause == BackgroundStopCause.USER) pendingUserStopAtMs = start
    else if (end >= start) pendingStop = BackgroundStopRecord(start, end, cause, p[3] == "true")
  }

  private fun saveNotStarted(context: Context, record: BackgroundStopRecord?) {
    notStarted = record
    val editor = prefs(context).edit()
    if (record == null) editor.remove(KEY_NOT_STARTED)
    else editor.putString(KEY_NOT_STARTED, "${record.startedAtMs},${record.endedAtMs}")
    editor.commit()
  }

  private fun loadNotStarted(raw: String?) {
    val (start, end) = raw?.split(',')?.mapNotNull { it.toLongOrNull() }?.takeIf { it.size == 2 } ?: return
    notStarted = BackgroundStopRecord(start, end, BackgroundStopCause.NOT_STARTED, false)
  }

  private fun closeNotStarted(context: Context, nowMs: Long) {
    val open = notStarted?.takeIf { it.endedAtMs == OPEN } ?: return
    val longEnough = nowMs - open.startedAtMs >= MIN_USER_STOP_GAP_MS
    saveNotStarted(context, if (longEnough) open.copy(endedAtMs = nowMs) else null)
  }

  private fun finalizeUserStopIfNeeded(context: Context, nowMs: Long) {
    val swipeAt = pendingUserStopAtMs ?: return
    pendingUserStopAtMs = null
    if (nowMs - swipeAt >= MIN_USER_STOP_GAP_MS) {
      val record = BackgroundStopRecord(swipeAt, nowMs, BackgroundStopCause.USER, false)
      pendingStop = record
      prefs(context).edit().putString(KEY_PENDING, encodePending(record)).commit()
    } else {
      prefs(context).edit().remove(KEY_PENDING).apply()
    }
  }

  private fun readExits(context: Context, savedPid: Int): List<ProcessExitSample> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
    val app = context.applicationContext
    val manager = app.getSystemService(ActivityManager::class.java) ?: return emptyList()
    return runCatching {
      manager.getHistoricalProcessExitReasons(app.packageName, savedPid, 1)
        .map { ProcessExitSample(it.pid, it.timestamp, it.reason, it.status) }
    }.getOrDefault(emptyList())
  }

  @Synchronized
  private fun captureIfNeeded(context: Context, nowMs: Long) {
    if (captured) return
    captured = true
    prepare(context)
    val store = prefs(context)
    loadStoredPending(store.getString(KEY_PENDING, null))
    loadNotStarted(store.getString(KEY_NOT_STARTED, null))
    val interrupted = interruptedAt?.takeIf { it <= nowMs }
    if (interrupted != null) {
      finalizeUserStopIfNeeded(context, interrupted)
      if (notStarted?.endedAtMs != OPEN) {
        saveNotStarted(context, BackgroundStopRecord(interrupted, OPEN, BackgroundStopCause.NOT_STARTED, false))
      }
    }
    val mark = readMark(context) ?: return
    if (mark.pid == Process.myPid()) return
    // Gap ends when alerts or history start again, not when an earlier headless process spawned.
    val resolved = resolvePreviousStop(
      mark, Process.myPid(), interrupted ?: nowMs, SystemClock.elapsedRealtime(),
      Build.VERSION.SDK_INT, readExits(context, mark.pid),
    )
    val editor = store.edit().remove(KEY_PID).remove(KEY_STARTED_AT)
    if (resolved != null) {
      pendingUserStopAtMs = null
      pendingStop = resolved
      editor.putString(KEY_PENDING, encodePending(resolved))
    }
    editor.commit()
  }

  /** `stillRunning` is read under the lock, so a stop that came first leaves no mark. */
  @Synchronized fun markRunning(
    context: Context,
    nowMs: Long = System.currentTimeMillis(),
    stillRunning: () -> Boolean = { true },
  ) {
    if (!stillRunning()) return
    captureIfNeeded(context, nowMs)
    finalizeUserStopIfNeeded(context, nowMs)
    closeNotStarted(context, nowMs)
    prefs(context).edit().remove(KEY_STARTING).putInt(KEY_PID, Process.myPid()).putLong(KEY_STARTED_AT, nowMs).apply()
  }

  @Synchronized fun clearRunningMark(context: Context, nowMs: Long = System.currentTimeMillis()) {
    captureIfNeeded(context, nowMs)
    prefs(context).edit().remove(KEY_STARTING).remove(KEY_PID).remove(KEY_STARTED_AT).apply()
  }

  /** Opens a gap without alerts. It closes when they run, and `dropNotStarted` ends it if nobody wants them. */
  @Synchronized fun recordNotStarted(context: Context, nowMs: Long = System.currentTimeMillis()) {
    captureIfNeeded(context, nowMs)
    finalizeUserStopIfNeeded(context, nowMs)
    prefs(context).edit().remove(KEY_STARTING).apply()
    if (notStarted?.endedAtMs == OPEN) return
    saveNotStarted(context, BackgroundStopRecord(nowMs, OPEN, BackgroundStopCause.NOT_STARTED, false))
  }

  @Synchronized fun dropNotStarted(context: Context, nowMs: Long = System.currentTimeMillis()) {
    captureIfNeeded(context, nowMs)
    prefs(context).edit().remove(KEY_STARTING).apply()
    if (notStarted?.endedAtMs == OPEN) saveNotStarted(context, null)
  }

  @Synchronized fun recordUserStop(context: Context, nowMs: Long = System.currentTimeMillis()) {
    captureIfNeeded(context, nowMs)
    prefs(context).edit().remove(KEY_STARTING).apply()
    // Without a start since then, the open gap goes on. A second line would overlap it.
    if (notStarted?.endedAtMs == OPEN) return
    pendingStop = null; pendingUserStopAtMs = nowMs
    prefs(context).edit().remove(KEY_PID).remove(KEY_STARTED_AT)
      .putString(KEY_PENDING, "$nowMs,-1,${BackgroundStopCause.USER.wire},false").commit()
  }

  @Synchronized fun readPendingStop(context: Context, allowFinalize: Boolean = true, nowMs: Long = System.currentTimeMillis()): BackgroundStopRecord? {
    if (allowFinalize) { captureIfNeeded(context, nowMs); finalizeUserStopIfNeeded(context, nowMs) }
    return pendingStop ?: notStarted?.takeIf { it.endedAtMs != OPEN }
  }

  @Synchronized fun clearPendingStop(context: Context, startedAtMs: Long) {
    if (pendingStop?.startedAtMs != startedAtMs) {
      if (notStarted?.startedAtMs == startedAtMs && notStarted?.endedAtMs != OPEN) saveNotStarted(context, null)
      return
    }
    pendingStop = null
    if (pendingUserStopAtMs == null) prefs(context).edit().remove(KEY_PENDING).apply()
  }

  fun readBatteryState(context: Context): AndroidBatteryState {
    val app = context.applicationContext
    val ignoring = runCatching {
      app.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(app.packageName) == true
    }.getOrDefault(false)
    val restricted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && runCatching {
      app.getSystemService(ActivityManager::class.java)?.isBackgroundRestricted == true
    }.getOrDefault(false)
    return AndroidBatteryState(ignoring, restricted, isXiaomiDevice(Build.MANUFACTURER, Build.BRAND))
  }

  fun openSettings(context: Context, preferAppInfo: Boolean): Boolean =
    openBatterySettings(context.applicationContext.packageName, preferAppInfo) { context.applicationContext.startActivity(it) }

  @VisibleForTesting @Synchronized internal fun readMarkForTesting(context: Context) = readMark(context)
  @VisibleForTesting @Synchronized internal fun writePendingStopForTesting(context: Context, record: BackgroundStopRecord) {
    captured = false; pendingStop = null; pendingUserStopAtMs = null; prefs(context).edit().putString(KEY_PENDING, encodePending(record)).commit()
  }
  @VisibleForTesting @Synchronized internal fun resetMemoryForTesting() {
    prepared = false; interruptedAt = null
    captured = false; pendingStop = null; pendingUserStopAtMs = null; notStarted = null
  }
  @VisibleForTesting @Synchronized internal fun resetForTesting(context: Context) {
    resetMemoryForTesting(); prefs(context).edit().clear().commit()
    prepare(context)
  }
}

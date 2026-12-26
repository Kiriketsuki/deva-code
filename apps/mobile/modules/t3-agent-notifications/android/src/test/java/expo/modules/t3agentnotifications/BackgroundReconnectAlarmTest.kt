package expo.modules.t3agentnotifications

import android.app.AlarmManager
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val MINUTE = 60_000L
private const val INITIAL = ReconnectAlarmScheduler.INITIAL_INTERVAL_MS
private const val SECOND = INITIAL * 2
private const val MAX = ReconnectAlarmScheduler.MAX_INTERVAL_MS

private class FakeElapsedClock(var nowMs: Long = 10_000L) : ReconnectAlarmClock {
  override fun elapsedRealtime() = nowMs
}

private class FakeReconnectPlatform(private val clock: FakeElapsedClock) : ReconnectAlarmPlatform {
  var scheduledAtMs: Long? = null
  var scheduleCalls = 0
  var cancelCalls = 0
  var wakeLockHeld = false
  var wakeLockAcquires = 0
  var wakeLockReleases = 0
  var lastWakeLockTimeoutMs: Long? = null
  var wakeEvents = 0
  var lastWakeRescheduled: Boolean? = null
  var throwOnSchedule = false
  var throwOnCancel = false
  var throwOnEmit = false
  var throwOnRelease = false
  private var timeouts = emptyList<Pair<Long, Runnable>>()

  override fun scheduleInexactWhileIdle(triggerAtElapsedMs: Long) {
    scheduleCalls += 1
    if (throwOnSchedule) throw SecurityException("schedule failed")
    scheduledAtMs = triggerAtElapsedMs
  }

  override fun cancelAlarm() {
    cancelCalls += 1
    if (throwOnCancel) throw SecurityException("cancel failed")
    scheduledAtMs = null
  }

  override fun acquireWakeLock(timeoutMs: Long) {
    wakeLockHeld = true
    wakeLockAcquires += 1
    lastWakeLockTimeoutMs = timeoutMs
  }

  override fun releaseWakeLock() {
    wakeLockReleases += 1
    if (throwOnRelease) throw RuntimeException("release failed")
    wakeLockHeld = false
  }

  override fun postTimeout(task: Runnable, delayMs: Long) {
    timeouts = timeouts + (clock.nowMs + delayMs to task)
  }

  override fun removeTimeout(task: Runnable) {
    timeouts = timeouts.filter { it.second !== task }
  }

  override fun emitWakeEvent(rescheduled: Boolean) {
    wakeEvents += 1
    lastWakeRescheduled = rescheduled
    if (throwOnEmit) throw IllegalStateException("sendEvent failed")
  }

  fun advance(ms: Long) {
    val end = clock.nowMs + ms
    while (true) {
      val next = timeouts.filter { it.first <= end }.minByOrNull { it.first } ?: break
      timeouts = timeouts - next
      clock.nowMs = next.first
      next.second.run()
    }
    clock.nowMs = end
  }
}

class BackgroundReconnectAlarmTest {
  private val clock = FakeElapsedClock()
  private val platform = FakeReconnectPlatform(clock)
  private val scheduler = ReconnectAlarmScheduler(clock, platform)

  @Test
  fun intervalBoundsRespectInexactWindowAndDozeMinimum() {
    // Bounds assume the +75% inexact window observed on Android 15 (7/4 * base), not a Doze guarantee.
    assertEquals(510_000L, INITIAL)
    assertEquals(2_040_000L, MAX)
    assertTrue((INITIAL * 7) / 4 <= 15 * MINUTE)
    assertTrue((INITIAL * 7) / 4 >= 9 * MINUTE)
    assertTrue(SECOND >= 9 * MINUTE)
    assertTrue((SECOND * 7) / 4 <= 30 * MINUTE)
    assertTrue(MAX >= 9 * MINUTE)
    assertTrue((MAX * 7) / 4 <= 60 * MINUTE)
  }

  @Test
  fun alarmTurnsOnAfterLossAndOffAfterConnect() {
    scheduler.updateState(alertsActive = true, missingIds = emptySet())
    assertNull(platform.scheduledAtMs)
    assertFalse(platform.wakeLockHeld)

    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    assertEquals(clock.nowMs + INITIAL, platform.scheduledAtMs)
    assertEquals(1, platform.scheduleCalls)

    scheduler.updateState(alertsActive = true, missingIds = emptySet())
    assertNull(platform.scheduledAtMs)
    assertFalse(platform.wakeLockHeld)
  }

  @Test
  fun alarmStaysOffWhenAlertsAreOffAndCancelsWhenTurnedOff() {
    scheduler.updateState(alertsActive = false, missingIds = setOf("server-a"))
    assertNull(platform.scheduledAtMs)
    assertEquals(0, platform.scheduleCalls)

    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    assertEquals(clock.nowMs + INITIAL, platform.scheduledAtMs)

    scheduler.updateState(alertsActive = false, missingIds = setOf("server-a"))
    assertNull(platform.scheduledAtMs)
    assertFalse(platform.wakeLockHeld)
  }

  @Test
  fun twoLostServersShareOneAlarm() {
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    val firstAt = platform.scheduledAtMs
    assertEquals(1, platform.scheduleCalls)

    platform.advance(5 * MINUTE)
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a", "server-b"))
    assertEquals(firstAt, platform.scheduledAtMs)
    assertEquals(1, platform.scheduleCalls)
  }

  @Test
  fun intervalGrowsToOneHourWindowCapAndResetsOnConnectOrNewLoss() {
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    assertEquals(clock.nowMs + INITIAL, platform.scheduledAtMs)

    // First fire at +8.5m -> next at +17m (window ends <= 30m).
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    assertEquals(clock.nowMs + SECOND, platform.scheduledAtMs)
    scheduler.onAttemptFinished()

    // Second fire at +17m -> next at +34m (window ends <= 60m).
    platform.advance(SECOND)
    scheduler.onAlarmFired(processAlive = true)
    assertEquals(clock.nowMs + MAX, platform.scheduledAtMs)
    scheduler.onAttemptFinished()

    // Third fire at +34m -> stays capped at +34m.
    platform.advance(MAX)
    scheduler.onAlarmFired(processAlive = true)
    assertEquals(clock.nowMs + MAX, platform.scheduledAtMs)
    scheduler.onAttemptFinished()

    // New loss resets interval to 8.5m and pulls in the 34m alarm.
    platform.advance(5 * MINUTE)
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a", "server-b"))
    assertEquals(clock.nowMs + INITIAL, platform.scheduledAtMs)

    // Grow again to 17m, then one server connects -> resets to 8.5m and pulls alarm in.
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    assertEquals(clock.nowMs + SECOND, platform.scheduledAtMs)
    scheduler.onAttemptFinished()

    platform.advance(2 * MINUTE)
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-b"))
    assertEquals(clock.nowMs + INITIAL, platform.scheduledAtMs)
  }

  @Test
  fun wakeLockReleasesAfterSuccessFailureAndThirtySecondTimeout() {
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))

    // Released on success (all servers connected).
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    assertTrue(platform.wakeLockHeld)
    assertEquals(30_000L, platform.lastWakeLockTimeoutMs)
    assertEquals(1, platform.wakeEvents)
    scheduler.updateState(alertsActive = true, missingIds = emptySet())
    assertFalse(platform.wakeLockHeld)
    assertNull(platform.scheduledAtMs)

    // Released on failure (onAttemptFinished).
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    assertTrue(platform.wakeLockHeld)
    scheduler.onAttemptFinished()
    assertFalse(platform.wakeLockHeld)

    // Released automatically after 30 seconds timeout if attempt never finishes.
    platform.advance(SECOND)
    scheduler.onAlarmFired(processAlive = true)
    assertTrue(platform.wakeLockHeld)
    platform.advance(29_999L)
    assertTrue(platform.wakeLockHeld)
    platform.advance(1L)
    assertFalse(platform.wakeLockHeld)
  }

  @Test
  fun deadProcessAlarmCancelsCleanlyWithoutWakeLockOrWakeEvent() {
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = false)
    assertNull(platform.scheduledAtMs)
    assertFalse(platform.wakeLockHeld)
    assertEquals(0, platform.wakeLockAcquires)
    assertEquals(0, platform.wakeEvents)
  }

  @Test
  fun lateNewLossOrPartialRecoveryResetsLongAlarmWindowWithoutPostponingShortAlarm() {
    // Grow server-a to a 34m alarm (observed window ends at +59.5m).
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    scheduler.onAttemptFinished()
    platform.advance(SECOND)
    scheduler.onAlarmFired(processAlive = true)
    scheduler.onAttemptFinished()
    val longScheduledAt = clock.nowMs + MAX
    assertEquals(longScheduledAt, platform.scheduledAtMs)

    // At minute 30 of the 34m alarm, server-b drops: 30 + 8.5 = 38.5 > 34,
    // yet its observed window end (44.875m) is earlier than the old 59.5m window end.
    platform.advance(30 * MINUTE)
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a", "server-b"))
    assertEquals(clock.nowMs + INITIAL, platform.scheduledAtMs)

    // Grow both servers back to a 34m alarm, then recover server-a at minute 30 -> resets window too.
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    scheduler.onAttemptFinished()
    platform.advance(SECOND)
    scheduler.onAlarmFired(processAlive = true)
    scheduler.onAttemptFinished()
    platform.advance(30 * MINUTE)
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-b"))
    assertEquals(clock.nowMs + INITIAL, platform.scheduledAtMs)

    // A short 8.5m alarm is NOT postponed when another server drops at minute 5.
    val shortAt = platform.scheduledAtMs
    val callsBefore = platform.scheduleCalls
    platform.advance(5 * MINUTE)
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-b", "server-c"))
    assertEquals(shortAt, platform.scheduledAtMs)
    assertEquals(callsBefore, platform.scheduleCalls)
  }

  @Test
  fun throwingScheduleStillRunsCurrentRetryAndRecoversOnUnchangedIds() {
    // 1. Single throw on initial schedule returns false, then unchanged-ID sync recovers and deduplicates.
    platform.throwOnSchedule = true
    assertFalse(scheduler.updateState(alertsActive = true, missingIds = setOf("server-a")))
    assertNull(platform.scheduledAtMs)

    platform.throwOnSchedule = false
    assertTrue(scheduler.updateState(alertsActive = true, missingIds = setOf("server-a")))
    val firstAt = clock.nowMs + INITIAL
    assertEquals(firstAt, platform.scheduledAtMs)
    val callsAfterInitial = platform.scheduleCalls
    // Normal deduplication: another unchanged-ID sync does not reschedule AlarmManager.
    assertTrue(scheduler.updateState(alertsActive = true, missingIds = setOf("server-a")))
    assertEquals(callsAfterInitial, platform.scheduleCalls)

    // 2. Single throw on reschedule inside onAlarmFired still runs the current retry (wake lock + event with rescheduled=false).
    platform.throwOnSchedule = true
    platform.advance(INITIAL)
    platform.scheduledAtMs = null
    scheduler.onAlarmFired(processAlive = true)
    assertTrue(platform.wakeLockHeld)
    assertEquals(1, platform.wakeEvents)
    assertEquals(false, platform.lastWakeRescheduled)
    assertNull(platform.scheduledAtMs)
    scheduler.onAttemptFinished()
    assertFalse(platform.wakeLockHeld)

    // Recovery with unchanged IDs schedules at the doubled interval (SECOND) and then deduplicates.
    platform.throwOnSchedule = false
    assertTrue(scheduler.updateState(alertsActive = true, missingIds = setOf("server-a")))
    assertEquals(clock.nowMs + SECOND, platform.scheduledAtMs)
    val callsAfterRecovery = platform.scheduleCalls
    assertTrue(scheduler.updateState(alertsActive = true, missingIds = setOf("server-a")))
    assertEquals(callsAfterRecovery, platform.scheduleCalls)

    // 3. Throwing emitWakeEvent after acquiring wake lock releases the lock immediately without escaping.
    platform.throwOnEmit = true
    platform.advance(SECOND)
    scheduler.onAlarmFired(processAlive = true)
    assertFalse(platform.wakeLockHeld)
    assertEquals(2, platform.wakeLockReleases)
    assertEquals(true, platform.lastWakeRescheduled)
    assertEquals(clock.nowMs + MAX, platform.scheduledAtMs)
  }

  @Test
  fun throwingCancelStillReleasesWakeLockAndThrowingReleaseClearsHeldState() {
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    assertTrue(platform.wakeLockHeld)

    platform.throwOnCancel = true
    scheduler.cancelAll()
    assertFalse(platform.wakeLockHeld)
    assertEquals(1, platform.wakeLockReleases)

    platform.throwOnCancel = false
    scheduler.updateState(alertsActive = true, missingIds = setOf("server-a"))
    platform.advance(INITIAL)
    scheduler.onAlarmFired(processAlive = true)
    platform.throwOnRelease = true
    scheduler.onAttemptFinished()
    assertEquals(2, platform.wakeLockReleases)
    // Calling again does not re-release since held state cleared despite the earlier throw.
    scheduler.onAttemptFinished()
    assertEquals(2, platform.wakeLockReleases)
  }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 36], manifest = Config.NONE)
class ReconnectAlarmReceiverTest {
  @Test
  fun deadProcessBroadcastDoesNotStartServiceOrCrash() {
    BackgroundAlertsService.instance = null
    BackgroundReconnectAlarm.onWake = null
    val app = RuntimeEnvironment.getApplication()
    ReconnectAlarmReceiver().onReceive(app, Intent(app, ReconnectAlarmReceiver::class.java))
    assertNull(shadowOf(app).nextStartedService)
    val alarms = shadowOf(app.getSystemService(AlarmManager::class.java))
    assertTrue(alarms.scheduledAlarms.isEmpty())
  }

  @Test
  fun staleSyncAfterServiceStopCancelsInsteadOfArming() {
    BackgroundAlertsService.instance = null
    BackgroundReconnectAlarm.onWake = { _ -> }
    val app = RuntimeEnvironment.getApplication()
    BackgroundReconnectAlarm.sync(app, alertsActive = true, missingIds = setOf("server-a"))
    val alarms = shadowOf(app.getSystemService(AlarmManager::class.java))
    assertTrue(alarms.scheduledAlarms.isEmpty())
    BackgroundReconnectAlarm.onWake = null
  }
}

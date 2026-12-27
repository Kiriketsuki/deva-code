package expo.modules.t3agentnotifications

import android.app.ApplicationExitInfo
import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class BackgroundStopTrackerTest {
  @Test
  fun classifiesEveryExitReasonTruthfully() {
    assertEquals(
      StopClassification(BackgroundStopCause.SYSTEM, mayBeBattery = true),
      classifyExitReason(ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE, 0),
    )

    for (reason in listOf(ApplicationExitInfo.REASON_LOW_MEMORY, ApplicationExitInfo.REASON_FREEZER)) {
      assertEquals(
        "reason=$reason",
        StopClassification(BackgroundStopCause.SYSTEM, mayBeBattery = false),
        classifyExitReason(reason, 0),
      )
    }

    val backgroundBatteryReasons = listOf(
      ApplicationExitInfo.REASON_OTHER to 0,
      ApplicationExitInfo.REASON_SIGNALED to 9,
    )
    for ((reason, status) in backgroundBatteryReasons) {
      assertEquals(
        "reason=$reason status=$status",
        StopClassification(BackgroundStopCause.BACKGROUND, mayBeBattery = true),
        classifyExitReason(reason, status),
      )
    }

    for (reason in listOf(ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_USER_STOPPED)) {
      assertEquals(
        StopClassification(BackgroundStopCause.USER, mayBeBattery = false),
        classifyExitReason(reason, 0),
      )
    }

    val crashReasons = listOf(
      ApplicationExitInfo.REASON_CRASH to 0,
      ApplicationExitInfo.REASON_CRASH_NATIVE to 0,
      ApplicationExitInfo.REASON_INITIALIZATION_FAILURE to 0,
      ApplicationExitInfo.REASON_SIGNALED to 11,
      ApplicationExitInfo.REASON_SIGNALED to 6,
    )
    for ((reason, status) in crashReasons) {
      assertEquals(
        "reason=$reason status=$status",
        StopClassification(BackgroundStopCause.CRASH, mayBeBattery = false),
        classifyExitReason(reason, status),
      )
    }

    assertEquals(
      StopClassification(BackgroundStopCause.ANR, mayBeBattery = false),
      classifyExitReason(ApplicationExitInfo.REASON_ANR, 0),
    )

    assertEquals(
      StopClassification(BackgroundStopCause.UPDATE, mayBeBattery = false),
      classifyExitReason(ApplicationExitInfo.REASON_PACKAGE_UPDATED, 0),
    )

    val unknownNoBatteryReasons = listOf(
      ApplicationExitInfo.REASON_UNKNOWN to 0,
      ApplicationExitInfo.REASON_EXIT_SELF to 0,
      ApplicationExitInfo.REASON_PERMISSION_CHANGE to 0,
      ApplicationExitInfo.REASON_DEPENDENCY_DIED to 0,
      ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE to 0,
      ApplicationExitInfo.REASON_SIGNALED to 15,
      999 to 0,
    )
    for ((reason, status) in unknownNoBatteryReasons) {
      assertEquals(
        "reason=$reason status=$status",
        StopClassification(BackgroundStopCause.UNKNOWN, mayBeBattery = false),
        classifyExitReason(reason, status),
      )
    }
  }

  @Test
  fun requiresSavedPidChecksExitBeforeRebootAndRejectsInvertedRanges() {
    val mark = RunningMark(pid = 100, startedAtMs = 1_000_000L)

    // Same process (e.g. JS reload) is not a process stop.
    assertNull(
      resolvePreviousStop(
        mark = mark,
        currentPid = 100,
        nowMs = 2_000_000L,
        elapsedRealtimeMs = 1_500_000L,
        sdkInt = 35,
        exits = emptyList(),
      ),
    )

    // F2: An exit from a different PID in the same package is ignored.
    assertNull(
      resolvePreviousStop(
        mark = mark,
        currentPid = 200,
        nowMs = 2_000_000L,
        elapsedRealtimeMs = 1_500_000L,
        sdkInt = 35,
        exits = listOf(
          ProcessExitSample(
            pid = 101,
            timestampMs = 1_200_000L,
            reason = ApplicationExitInfo.REASON_CRASH,
            status = 0,
          ),
        ),
      ),
    )

    // F5: Clock moving backward (inverted range) returns null without throwing.
    assertNull(
      resolvePreviousStop(
        mark = mark,
        currentPid = 200,
        nowMs = 999_000L,
        elapsedRealtimeMs = 1_500_000L,
        sdkInt = 35,
        exits = listOf(
          ProcessExitSample(
            pid = 100,
            timestampMs = 999_500L,
            reason = ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE,
            status = 0,
          ),
        ),
      ),
    )

    // Android 11+ system kill matching saved PID gives exact timestamp and battery hint eligibility.
    assertEquals(
      BackgroundStopRecord(1_200_000L, 2_000_000L, BackgroundStopCause.SYSTEM, mayBeBattery = true),
      resolvePreviousStop(
        mark = mark,
        currentPid = 200,
        nowMs = 2_000_000L,
        elapsedRealtimeMs = 1_500_000L,
        sdkInt = 35,
        exits = listOf(
          ProcessExitSample(
            pid = 100,
            timestampMs = 1_200_000L,
            reason = ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE,
            status = 0,
          ),
        ),
      ),
    )

    // F5: A valid matching exit of the saved PID wins over the reboot fallback.
    assertEquals(
      BackgroundStopRecord(1_750_000L, 2_000_000L, BackgroundStopCause.BACKGROUND, mayBeBattery = true),
      resolvePreviousStop(
        mark = mark,
        currentPid = 200,
        nowMs = 2_000_000L,
        elapsedRealtimeMs = 200_000L,
        sdkInt = 35,
        exits = listOf(
          ProcessExitSample(
            pid = 100,
            timestampMs = 1_750_000L,
            reason = ApplicationExitInfo.REASON_OTHER,
            status = 0,
          ),
        ),
      ),
    )

    // Phone restart with no matching exit reports unknown reason and never blames battery.
    assertEquals(
      BackgroundStopRecord(1_800_000L, 2_000_000L, BackgroundStopCause.UNKNOWN, mayBeBattery = false),
      resolvePreviousStop(
        mark = mark,
        currentPid = 200,
        nowMs = 2_000_000L,
        elapsedRealtimeMs = 200_000L,
        sdkInt = 35,
        exits = emptyList(),
      ),
    )

    // F14: User-closed exits under 60s are ignored; 60s and above record App was closed.
    for (reason in listOf(ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_USER_STOPPED)) {
      assertNull(
        "reason=$reason 59s",
        resolvePreviousStop(
          mark = mark,
          currentPid = 200,
          nowMs = 1_259_000L,
          elapsedRealtimeMs = 1_500_000L,
          sdkInt = 35,
          exits = listOf(ProcessExitSample(pid = 100, timestampMs = 1_200_000L, reason = reason, status = 0)),
        ),
      )
      assertEquals(
        "reason=$reason 60s",
        BackgroundStopRecord(1_200_000L, 1_260_000L, BackgroundStopCause.USER, mayBeBattery = false),
        resolvePreviousStop(
          mark = mark,
          currentPid = 200,
          nowMs = 1_260_000L,
          elapsedRealtimeMs = 1_500_000L,
          sdkInt = 35,
          exits = listOf(ProcessExitSample(pid = 100, timestampMs = 1_200_000L, reason = reason, status = 0)),
        ),
      )
    }

    // Android 10 and older (API 29): same boot has no known stop time -> null; reboot shows gap without reason.
    assertNull(
      resolvePreviousStop(
        mark = mark,
        currentPid = 200,
        nowMs = 2_000_000L,
        elapsedRealtimeMs = 1_500_000L,
        sdkInt = 29,
        exits = emptyList(),
      ),
    )
    assertEquals(
      BackgroundStopRecord(1_800_000L, 2_000_000L, BackgroundStopCause.UNKNOWN, mayBeBattery = false),
      resolvePreviousStop(
        mark = mark,
        currentPid = 200,
        nowMs = 2_000_000L,
        elapsedRealtimeMs = 200_000L,
        sdkInt = 29,
        exits = emptyList(),
      ),
    )
  }

  @Test
  fun detectsXiaomiAndSubBrandsOnly() {
    assertTrue(isXiaomiDevice("Xiaomi", "Xiaomi"))
    assertTrue(isXiaomiDevice("xiaomi", "Redmi"))
    assertTrue(isXiaomiDevice("Xiaomi", "POCO"))
    assertFalse(isXiaomiDevice("Google", "google"))
    assertFalse(isXiaomiDevice("samsung", "samsung"))
    assertFalse(isXiaomiDevice(null, null))
  }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 36], manifest = Config.NONE)
class BackgroundStopTrackerAndroidTest {
  @Test
  fun serviceOnDestroyRecordsUserStopForUnwantedEndAndNotForWantedStopOrStaleInstance() {
    val app = RuntimeEnvironment.getApplication()
    BackgroundStopTracker.resetForTesting(app)
    BackgroundAlertsService.instance = null

    val current = Robolectric.buildService(BackgroundAlertsService::class.java).create()
    val stale = Robolectric.buildService(BackgroundAlertsService::class.java).create()
    BackgroundAlertsService.instance = current.get()
    BackgroundStopTracker.markRunning(app)
    assertNotNull(BackgroundStopTracker.readMarkForTesting(app))

    // Destroying a non-current instance must not clear the active service's running mark.
    stale.destroy()
    assertNotNull(BackgroundStopTracker.readMarkForTesting(app))
    assertEquals(current.get(), BackgroundAlertsService.instance)

    // Wanted stop() clears the mark and records no user stop.
    BackgroundAlertsService.stop()
    assertNull(BackgroundAlertsService.instance)
    assertNull(BackgroundStopTracker.readMarkForTesting(app))
    current.destroy()
    assertNull(BackgroundStopTracker.readPendingStop(app, nowMs = System.currentTimeMillis() + 120_000L))

    // Unwanted onDestroy (Recents swipe with stopWithTask=true) clears the mark and records a user stop.
    val swiped = Robolectric.buildService(BackgroundAlertsService::class.java).create()
    BackgroundAlertsService.instance = swiped.get()
    BackgroundStopTracker.markRunning(app)
    val swipeAt = System.currentTimeMillis()
    swiped.destroy()
    assertNull(BackgroundAlertsService.instance)
    assertNull(BackgroundStopTracker.readMarkForTesting(app))

    // Reopening within 60 seconds stays quiet (same process).
    assertNull(BackgroundStopTracker.readPendingStop(app, nowMs = swipeAt + 30_000L))

    // Swipe again, stay in the same process, background syncs at 30s and 90s leave the open swipe untouched (F13).
    val swipedLong = Robolectric.buildService(BackgroundAlertsService::class.java).create()
    BackgroundAlertsService.instance = swipedLong.get()
    BackgroundStopTracker.markRunning(app)
    val longSwipeAt = System.currentTimeMillis()
    swipedLong.destroy()
    assertNull(BackgroundStopTracker.readPendingStop(app, allowFinalize = false, nowMs = longSwipeAt + 30_000L))
    assertNull(BackgroundStopTracker.readPendingStop(app, allowFinalize = false, nowMs = longSwipeAt + 90_000L))

    // App opens at 150s -> swipe closes at 150s and clears only when acknowledged with its own startedAt.
    val sameProcessStop = BackgroundStopTracker.readPendingStop(app, allowFinalize = true, nowMs = longSwipeAt + 150_000L)
    assertNotNull(sameProcessStop)
    assertEquals(BackgroundStopCause.USER, sameProcessStop?.cause)
    assertFalse(sameProcessStop!!.mayBeBattery)
    assertEquals(longSwipeAt + 150_000L, sameProcessStop.endedAtMs)
    BackgroundStopTracker.clearPendingStop(app, sameProcessStop.startedAtMs - 1L)
    assertEquals(sameProcessStop, BackgroundStopTracker.readPendingStop(app, allowFinalize = true, nowMs = longSwipeAt + 160_000L))
    BackgroundStopTracker.clearPendingStop(app, sameProcessStop.startedAtMs)
    assertNull(BackgroundStopTracker.readPendingStop(app, allowFinalize = true, nowMs = longSwipeAt + 170_000L))

    // Swipe followed by process death (simulated via memory reset) produces one "user" stop from swipe time, no battery blame.
    val swipedThenKilled = Robolectric.buildService(BackgroundAlertsService::class.java).create()
    BackgroundAlertsService.instance = swipedThenKilled.get()
    BackgroundStopTracker.markRunning(app)
    val killSwipeAt = System.currentTimeMillis()
    swipedThenKilled.destroy()
    assertNull(BackgroundStopTracker.readMarkForTesting(app))
    BackgroundStopTracker.resetMemoryForTesting()
    assertNull(BackgroundStopTracker.readPendingStop(app, allowFinalize = false, nowMs = killSwipeAt + 30_000L))
    val postKillStop = BackgroundStopTracker.readPendingStop(app, allowFinalize = true, nowMs = killSwipeAt + 90_000L)
    assertNotNull(postKillStop)
    assertEquals(BackgroundStopCause.USER, postKillStop?.cause)
    assertFalse(postKillStop!!.mayBeBattery)
    assertTrue(postKillStop.startedAtMs in (killSwipeAt - 1_000L)..(killSwipeAt + 5_000L))
    BackgroundStopTracker.clearPendingStop(app, postKillStop.startedAtMs)
    assertNull(BackgroundStopTracker.readPendingStop(app, allowFinalize = true, nowMs = killSwipeAt + 120_000L))
  }

  @Test
  fun persistsPendingStopAcrossProcessRestartsAndIgnoresLateClearForOlderStop() {
    val app = RuntimeEnvironment.getApplication()
    BackgroundStopTracker.resetForTesting(app)
    val record = BackgroundStopRecord(1_000_000L, 1_500_000L, BackgroundStopCause.BACKGROUND, true)

    BackgroundStopTracker.writePendingStopForTesting(app, record)
    assertEquals(record, BackgroundStopTracker.readPendingStop(app))

    // Simulating a process crash before JS saves preferences preserves the pending stop on disk.
    BackgroundStopTracker.resetMemoryForTesting()
    assertEquals(record, BackgroundStopTracker.readPendingStop(app))

    // A newer finalized stop replaces the old one; a late clear for the old startedAt must not delete it (F6).
    val newer = BackgroundStopRecord(2_000_000L, 2_500_000L, BackgroundStopCause.BACKGROUND, true)
    BackgroundStopTracker.writePendingStopForTesting(app, newer)
    assertEquals(newer, BackgroundStopTracker.readPendingStop(app))
    BackgroundStopTracker.clearPendingStop(app, record.startedAtMs)
    assertEquals(newer, BackgroundStopTracker.readPendingStop(app))

    // A newer open user swipe must also survive a late clear for an older stop.
    BackgroundStopTracker.recordUserStop(app, nowMs = 3_000_000L)
    BackgroundStopTracker.clearPendingStop(app, newer.startedAtMs)
    assertEquals(
      BackgroundStopRecord(3_000_000L, 3_090_000L, BackgroundStopCause.USER, false),
      BackgroundStopTracker.readPendingStop(app, allowFinalize = true, nowMs = 3_090_000L),
    )

    BackgroundStopTracker.clearPendingStop(app, 3_000_000L)
    assertNull(BackgroundStopTracker.readPendingStop(app))
    BackgroundStopTracker.resetMemoryForTesting()
    assertNull(BackgroundStopTracker.readPendingStop(app))
  }

  @Test
  fun opensBatteryOptimizationAndFallsBackToAppInfoWithoutCrashing() {
    val pkg = "dev.kiriketsuki.devacode.dev"

    val opened = mutableListOf<Intent>()
    assertTrue(openBatterySettings(pkg, preferAppInfo = false) { opened.add(it) })
    assertEquals(listOf(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS), opened.map { it.action })

    val fallbackOpened = mutableListOf<Intent>()
    assertTrue(
      openBatterySettings(pkg, preferAppInfo = false) { intent ->
        fallbackOpened.add(intent)
        if (intent.action == Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS) {
          throw ActivityNotFoundException("missing battery list")
        }
      },
    )
    assertEquals(
      listOf(
        Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS,
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
      ),
      fallbackOpened.map { it.action },
    )
    assertEquals("package:$pkg", fallbackOpened.last().dataString)

    val appInfoOpened = mutableListOf<Intent>()
    assertTrue(openBatterySettings(pkg, preferAppInfo = true) { appInfoOpened.add(it) })
    assertEquals(listOf(Settings.ACTION_APPLICATION_DETAILS_SETTINGS), appInfoOpened.map { it.action })
    assertEquals("package:$pkg", appInfoOpened.single().dataString)

    assertFalse(
      openBatterySettings(pkg, preferAppInfo = false) {
        throw ActivityNotFoundException("no settings")
      },
    )
  }
}

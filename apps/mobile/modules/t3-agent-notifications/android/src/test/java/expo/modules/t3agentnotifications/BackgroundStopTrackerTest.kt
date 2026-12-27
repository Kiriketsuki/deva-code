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
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class BackgroundStopTrackerTest {
  @Test
  fun classifiesEveryExitReasonTruthfully() {
    val systemBatteryReasons = listOf(
      ApplicationExitInfo.REASON_LOW_MEMORY to 0,
      ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE to 0,
      ApplicationExitInfo.REASON_FREEZER to 0,
      ApplicationExitInfo.REASON_OTHER to 0,
      ApplicationExitInfo.REASON_SIGNALED to 9,
    )
    for ((reason, status) in systemBatteryReasons) {
      assertEquals(
        "reason=$reason status=$status",
        StopClassification(BackgroundStopCause.SYSTEM, mayBeBattery = true),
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
  fun resolvesSystemKillRebootAndApi29GapsWithoutBlamingBatteryOnReboot() {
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

    // Phone restart (boot time after service start) reports unknown reason and never blames battery.
    assertEquals(
      BackgroundStopRecord(1_800_000L, 2_000_000L, BackgroundStopCause.UNKNOWN, mayBeBattery = false),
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
  fun setsMarkOnStartAndClearsOnWantedEnd() {
    val app = RuntimeEnvironment.getApplication()
    BackgroundStopTracker.resetForTesting(app)

    assertNull(BackgroundStopTracker.readMarkForTesting(app))
    BackgroundStopTracker.markRunning(app)
    val started = BackgroundStopTracker.readMarkForTesting(app)
    assertNotNull(started)
    assertEquals(android.os.Process.myPid(), started?.pid)

    BackgroundStopTracker.clearRunningMark(app)
    assertNull(BackgroundStopTracker.readMarkForTesting(app))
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

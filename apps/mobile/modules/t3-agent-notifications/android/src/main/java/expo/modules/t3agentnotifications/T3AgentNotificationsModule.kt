package expo.modules.t3agentnotifications

import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3AgentNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3AgentNotifications")
    Events("onBackgroundReconnectAlarm")

    OnCreate {
      BackgroundReconnectAlarm.onWake = { rescheduled ->
        sendEvent("onBackgroundReconnectAlarm", mapOf("rescheduled" to rescheduled))
      }
    }

    OnDestroy {
      BackgroundReconnectAlarm.onWake = null
      appContext.reactContext?.let { BackgroundReconnectAlarm.cancelAll(it) }
    }

    AsyncFunction("startBackgroundAlerts") { channel: String, title: String, promise: Promise ->
      BackgroundAlertsService.start(appContext.reactContext, channel, title, promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopBackgroundAlerts") {
      BackgroundAlertsService.stop()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("forgetBackgroundAlerts") {
      BackgroundAlertsService.forget(appContext.reactContext)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("confirmBackgroundAlerts") { promise: Promise ->
      BackgroundAlertsService.confirm(promise)
    }.runOnQueue(Queues.MAIN)

    Function("syncBackgroundReconnectAlarm") { alertsActive: Boolean, missingIds: List<String> ->
      appContext.reactContext?.let {
        BackgroundReconnectAlarm.sync(it, alertsActive, missingIds.toSet())
      } ?: false
    }

    Function("finishBackgroundReconnectAttempt") {
      appContext.reactContext?.let {
        BackgroundReconnectAlarm.finishAttempt(it)
      }
    }

    Function("readBackgroundStop") { allowFinalize: Boolean ->
      appContext.reactContext?.let { BackgroundStopTracker.readPendingStop(it, allowFinalize)?.toWireMap() }
    }

    Function("clearBackgroundStop") { startedAt: Double ->
      if (startedAt.isFinite()) {
        appContext.reactContext?.let { BackgroundStopTracker.clearPendingStop(it, startedAt.toLong()) }
      }
    }

    Function("getBatterySettingsState") {
      appContext.reactContext?.let { BackgroundStopTracker.readBatteryState(it).toWireMap() }
    }

    Function("openBatterySettings") { preferAppInfo: Boolean ->
      appContext.reactContext?.let { BackgroundStopTracker.openSettings(it, preferAppInfo) } ?: false
    }

    Function("configure") {
        deviceId: String,
        userId: String,
        scheme: String,
        ongoingEnabled: Boolean
      ->
      appContext.reactContext?.let {
        AgentNotifications.configure(it, deviceId, userId, scheme, ongoingEnabled)
      }
    }

    Function("clear") {
      appContext.reactContext?.let { AgentNotifications.clear(it) }
    }

    Function("showShowcaseActivity") { scheme: String, data: Map<String, String> ->
      appContext.reactContext?.let { AgentNotifications.showcase(it, scheme, data) }
    }

    Function("setThreadOnScreen") { path: String? ->
      AgentNotifications.setThreadOnScreen(path)
    }

    Function("claimAwayAlert") { path: String ->
      AgentNotifications.claimAwayAlert(path)
    }

    Function("openLiveUpdateSettings") {
      val context = appContext.reactContext
      if (context == null || Build.VERSION.SDK_INT < 36) {
        false
      } else {
        try {
          context.startActivity(
            Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS)
              .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
              .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          )
          true
        } catch (_: ActivityNotFoundException) {
          false
        }
      }
    }
  }
}

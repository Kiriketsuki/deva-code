package expo.modules.t3agentnotifications

import android.app.Activity
import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

// Expo autolinking finds this class by its file name and its Package import.
class T3AgentNotificationsPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context) =
    listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) = BackgroundFrames.install()
    })

  override fun createReactActivityLifecycleListeners(activityContext: Context) =
    listOf(object : ReactActivityLifecycleListener {
      override fun onResume(activity: Activity) = BackgroundAlertsService.startEarly(activity)

      override fun onPause(activity: Activity) = BackgroundAlertsService.recordLeave(activity)
    })
}

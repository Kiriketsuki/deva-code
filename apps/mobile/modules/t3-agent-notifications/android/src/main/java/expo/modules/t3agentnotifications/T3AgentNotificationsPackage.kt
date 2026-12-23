package expo.modules.t3agentnotifications

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

// Expo autolinking finds this class by its file name and its Package import.
class T3AgentNotificationsPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context) =
    listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) = BackgroundFrames.install()
    })
}

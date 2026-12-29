package expo.modules.t3agentnotifications

import android.app.Activity
import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Callback
import com.facebook.react.bridge.CatalystInstance
import com.facebook.react.bridge.JavaOnlyMap
import com.facebook.react.bridge.JavaScriptContextHolder
import com.facebook.react.bridge.JavaScriptModule
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.RuntimeExecutor
import com.facebook.react.bridge.UIManager
import com.facebook.react.turbomodule.core.interfaces.CallInvokerHolder
import expo.modules.kotlin.Promise
import java.lang.reflect.Proxy
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog

/** A ready React context. It has no JavaScript, so it counts the tasks that it gets. */
class ReadyReactContext(app: Application) : ReactApplicationContext(app) {
  var tasks = 0

  @Suppress("UNCHECKED_CAST")
  override fun <T : JavaScriptModule> getJSModule(jsInterface: Class<T>): T? =
    Proxy.newProxyInstance(jsInterface.classLoader, arrayOf(jsInterface)) { _, _, _ -> tasks++; null } as T

  override fun hasActiveReactInstance() = true
  override fun hasReactInstance() = true
  @Deprecated("React Native keeps it") override fun hasActiveCatalystInstance() = true
  @Deprecated("React Native keeps it") override fun hasCatalystInstance() = false
  @Deprecated("React Native keeps it") override fun isBridgeless() = true
  @Deprecated("React Native keeps it") override fun getFabricUIManager(): UIManager? = null
  @Deprecated("React Native keeps it") override fun getCatalystInstance(): CatalystInstance = error("no instance")
  override fun <T : NativeModule> hasNativeModule(nativeModuleInterface: Class<T>) = false
  override fun <T : NativeModule> getNativeModule(nativeModuleInterface: Class<T>): T? = null
  override fun getNativeModule(moduleName: String): NativeModule? = null
  override fun getNativeModules(): Collection<NativeModule> = emptyList()
  override fun getRuntimeExecutor(): RuntimeExecutor? = null
  override fun getJavaScriptContextHolder(): JavaScriptContextHolder? = null
  override fun getJSCallInvokerHolder(): CallInvokerHolder? = null
  override fun getSourceURL(): String? = null
  override fun registerSegment(segmentId: Int, path: String, callback: Callback) = Unit
  override fun handleException(e: Exception) = throw e
  override fun destroy() = Unit
}

/** React without a context, as in the first seconds of a cold start. */
class ColdReactApplication : Application(), ReactApplication {
  val contextListeners = mutableListOf<Any>()
  val destroyListeners = mutableListOf<() -> Unit>()
  var react: ReactContext? = null
  var refusesStarts = false

  override fun startService(service: Intent): ComponentName? =
    if (refusesStarts) throw IllegalStateException("The app is in the background") else super.startService(service)

  @Suppress("UNCHECKED_CAST")
  override val reactHost: ReactHost =
    Proxy.newProxyInstance(ReactHost::class.java.classLoader, arrayOf(ReactHost::class.java)) { proxy, method, args ->
      when (method.name) {
        "addReactInstanceEventListener" -> contextListeners.add(args[0])
        "removeReactInstanceEventListener" -> contextListeners.remove(args[0])
        "addBeforeDestroyListener" -> destroyListeners.add(args[0] as () -> Unit)
        "removeBeforeDestroyListener" -> destroyListeners.remove(args[0] as () -> Unit)
        "getCurrentReactContext" -> return@newProxyInstance react
        "hashCode" -> return@newProxyInstance System.identityHashCode(proxy)
      }
      null
    } as ReactHost
}

class ScreenActivity : Activity(), LifecycleOwner {
  override val lifecycle = LifecycleRegistry(this)
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36], manifest = Config.NONE, application = ColdReactApplication::class)
class BackgroundEarlyStartTest {
  private val app get() = RuntimeEnvironment.getApplication() as ColdReactApplication
  private val text = BackgroundAlertsText("Sample channel", "Sample title")
  private val activity by lazy { Robolectric.buildActivity(ScreenActivity::class.java).setup().get() }

  @Before
  fun setUp() {
    shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(true)
    val launcher = ComponentName(app, Activity::class.java)
    shadowOf(app.packageManager).addActivityIfNotPresent(launcher)
    shadowOf(app.packageManager).addIntentFilterForActivity(
      launcher,
      IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) },
    )
    BackgroundStopTracker.resetForTesting(app)
    BackgroundAlertsService.resetForTesting()
    activity.lifecycle.currentState = Lifecycle.State.STARTED
    BackgroundAlertsMark.write(app, text)
    BackgroundAlertsService.taskData = { JavaOnlyMap() }
  }

  @After
  fun tearDown() {
    BackgroundAlertsService.forget(app)
    BackgroundAlertsService.taskData = { Arguments.createMap() }
  }

  private fun requested(): Intent? {
    BackgroundAlertsService.startEarly(activity)
    return shadowOf(app).nextStartedService
  }

  private fun deliver(intent: Intent): ServiceController<BackgroundAlertsService> =
    Robolectric.buildService(BackgroundAlertsService::class.java, intent).create().startCommand(0, 1)

  /** The history writes in its own thread. */
  private fun writeHistory() = Thread.getAllStackTraces().keys
    .filter { it.name == BackgroundAlertsService.HISTORY_THREAD }.forEach { it.join() }

  private fun reactGetsReady(): ReadyReactContext {
    val react = ReadyReactContext(app)
    app.react = react
    app.contextListeners.toList().forEach { (it as ReactInstanceEventListener).onReactContextInitialized(react) }
    writeHistory()
    return react
  }

  private fun pass(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

  /** What JavaScript gets, and the gap that it can read at that moment. */
  private inner class Answer : Promise {
    var value: Any? = null
    var gap: BackgroundStopRecord? = null

    override fun resolve(value: Any?) {
      assertNull("One answer for each call", this.value)
      this.value = value
      gap = BackgroundStopTracker.readPendingStop(app)
    }

    override fun reject(code: String?, message: String?, cause: Throwable?) = error("$code $message")
  }

  /** This waits for nothing. Use `finishHistory` to let the answer come. */
  private fun confirm() = Answer().also { BackgroundAlertsService.confirm(it) }

  private fun startFromJavaScript(react: ReactContext) =
    Answer().also { BackgroundAlertsService.start(react, text.channel, text.title, it) }

  private fun finishHistory() {
    writeHistory()
    shadowOf(Looper.getMainLooper()).idle()
  }

  /** The gap that the history shows when the alerts run again after two minutes. */
  private fun gapAfterNextStart(ms: Long = 120_000L): BackgroundStopRecord? {
    val later = System.currentTimeMillis() + ms
    BackgroundStopTracker.markRunning(app, later)
    return BackgroundStopTracker.readPendingStop(app, nowMs = later)
  }

  @Test
  fun startsNothingWithoutTheMarkThePermissionTheChannelOrAScreen() {
    val manager = app.getSystemService(NotificationManager::class.java)
    BackgroundAlertsMark.clear(app)
    assertNull(requested())
    BackgroundAlertsMark.write(app, text)
    shadowOf(manager).setNotificationsEnabled(false)
    assertNull(requested())
    shadowOf(manager).setNotificationsEnabled(true)
    activity.lifecycle.currentState = Lifecycle.State.CREATED
    assertNull(requested())
    activity.lifecycle.currentState = Lifecycle.State.STARTED
    manager.createNotificationChannel(
      NotificationChannel("agent-alerts", "Sample", NotificationManager.IMPORTANCE_NONE),
    )
    assertNull(requested())
    assertNull(gapAfterNextStart())
    BackgroundStopTracker.clearRunningMark(app)
    manager.deleteNotificationChannel("agent-alerts")
    assertNotNull(requested())
  }

  @Test
  fun runsBeforeReactAndJavaScriptEndsItForGood() {
    val service = deliver(requested()!!)
    assertTrue(BackgroundAlertsService.running)
    val notice = shadowOf(service.get()).lastForegroundNotification
    assertEquals("Sample title", notice.extras.getString(NotificationCompat.EXTRA_TITLE))
    assertEquals(1, app.contextListeners.size)
    assertNull("A second resume starts no second service", requested())

    // A reload or an unmount ends the service, but alerts are still wanted.
    BackgroundAlertsService.stop()
    assertFalse(BackgroundAlertsService.running)
    assertTrue(app.contextListeners.isEmpty())
    assertTrue(app.destroyListeners.isEmpty())
    assertEquals(text, BackgroundAlertsMark.read(app))

    val second = requested()!!
    BackgroundAlertsService.forget(app)
    val late = deliver(second)
    assertFalse("A queued start must not win over a later stop", BackgroundAlertsService.running)
    assertTrue(shadowOf(late.get()).isStoppedBySelf)
    assertNull(requested())
    assertNull(gapAfterNextStart())
  }

  @Test
  fun aServiceWithoutReactEndsAfterTheLimitAndTheHistorySaysSo() {
    deliver(requested()!!)
    val main = shadowOf(Looper.getMainLooper())
    main.idleFor(Duration.ofMillis(BackgroundAlertsService.CONFIRM_LIMIT_MS - 1_000L))
    assertTrue(BackgroundAlertsService.running)
    main.idleFor(Duration.ofSeconds(2))
    assertFalse(BackgroundAlertsService.running)
    assertTrue(app.contextListeners.isEmpty())
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)
  }

  @Test
  fun twoStartsWithoutReactMakeOneGapUntilTheAlertsRun() {
    val first = System.currentTimeMillis() - 600_000L
    BackgroundStopTracker.recordNotStarted(app, first)
    repeat(2) {
      deliver(requested()!!)
      writeHistory()
      pass(BackgroundAlertsService.CONFIRM_LIMIT_MS + 1_000L)
      assertFalse(BackgroundAlertsService.running)
      assertNull(BackgroundStopTracker.readPendingStop(app))
    }
    deliver(requested()!!)
    assertEquals(1, reactGetsReady().tasks)
    assertNull("React alone does not mean that alerts run", BackgroundStopTracker.readPendingStop(app))
    val answer = confirm()
    finishHistory()
    assertEquals(true, answer.value)
    val gap = BackgroundStopTracker.readPendingStop(app)!!
    assertEquals(BackgroundStopCause.NOT_STARTED, gap.cause)
    assertEquals(first, gap.startedAtMs)
    BackgroundStopTracker.clearPendingStop(app, first)
    assertNull(BackgroundStopTracker.readPendingStop(app))
  }

  @Test
  fun reopeningDuringARequestKeepsTheAnswerAndUsesTheLatestLanguage() {
    val first = requested()!!
    val answer = confirm()
    val second = requested()!!
    assertTrue(shadowOf(deliver(first).get()).isStoppedBySelf)
    assertNull(answer.value)
    val react = reactGetsReady()
    val translated = Answer()
    BackgroundAlertsService.start(react, "Kanal", "Titel", translated)
    val service = deliver(second)
    finishHistory()
    assertEquals("Titel", shadowOf(service.get()).lastForegroundNotification.extras.getString(NotificationCompat.EXTRA_TITLE))
    assertEquals(true, answer.value)
    assertEquals(true, translated.value)
    assertEquals(1, react.tasks)
    assertEquals(true, startFromJavaScript(react).value)
    val notice = shadowOf(app.getSystemService(NotificationManager::class.java)).getNotification(281)
    assertEquals(text.title, notice.extras.getString(NotificationCompat.EXTRA_TITLE))
    assertEquals(1, react.tasks)
  }

  @Test
  fun unmountBeforeReactIsReadyCancelsTheAnswerAndTheTimeout() {
    deliver(requested()!!)
    val answer = confirm()
    BackgroundAlertsService.stop()
    assertEquals(false, answer.value)
    assertEquals(0, reactGetsReady().tasks)
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS * 2)
    BackgroundStopTracker.resetMemoryForTesting()
    assertNull(gapAfterNextStart())
    assertEquals(text, BackgroundAlertsMark.read(app))
  }

  @Test
  fun reloadWhileRunningReleasesTheTaskAndLeavesNoGap() {
    deliver(requested()!!)
    reactGetsReady()
    val answer = confirm()
    finishHistory()
    assertEquals(true, answer.value)
    app.destroyListeners.single().invoke()
    assertFalse(BackgroundAlertsService.running)
    assertTrue(app.destroyListeners.isEmpty())
    assertNull(BackgroundStopTracker.readMarkForTesting(app))
    assertEquals(text, BackgroundAlertsMark.read(app))
    BackgroundStopTracker.resetMemoryForTesting()
    assertNull(gapAfterNextStart())
  }

  @Test
  fun anInterruptedRequestSurvivesAnotherStartAndNeverLooksLikeRunningAlerts() {
    requested()!!
    val start = System.currentTimeMillis()
    BackgroundStopTracker.resetMemoryForTesting()
    requested()!!
    assertNull(BackgroundStopTracker.readMarkForTesting(app))
    val gap = gapAfterNextStart()!!
    assertTrue(gap.startedAtMs <= start)
    assertEquals(BackgroundStopCause.NOT_STARTED, gap.cause)
    BackgroundStopTracker.clearPendingStop(app, gap.startedAtMs)
    BackgroundStopTracker.resetMemoryForTesting()
    assertNull(gapAfterNextStart())
  }

  @Test
  fun aRestoredPhoneCannotInheritAnOpenGap() {
    BackgroundStopTracker.recordNotStarted(app, 1000L)
    BackgroundStopTracker.resetMemoryForTesting()
    BackgroundAlertsMark.clear(app)
    java.io.File(app.noBackupFilesDir, "t3_background_alerts_stop").delete()
    val react = ReadyReactContext(app)
    startFromJavaScript(react)
    assertNull(gapAfterNextStart(5000L))
  }

  @Test
  fun aProcessThatDiesBeforeReactLeavesNoStoppedLine() {
    deliver(requested()!!)
    writeHistory()
    assertNull("Alerts do not run without React", BackgroundStopTracker.readMarkForTesting(app))
    reactGetsReady()
    assertNull("JavaScript did not speak yet", BackgroundStopTracker.readMarkForTesting(app))
    confirm()
    finishHistory()
    assertNotNull(BackgroundStopTracker.readMarkForTesting(app))

    // React is ready at once when the process already lived.
    BackgroundAlertsService.stop()
    assertNull(BackgroundStopTracker.readMarkForTesting(app))
    deliver(requested()!!)
    confirm()
    finishHistory()
    assertNotNull(BackgroundStopTracker.readMarkForTesting(app))
  }

  @Test
  fun aServiceThatJavaScriptNeverConfirmsEndsAndKeepsTheMark() {
    // The saved servers never load, so JavaScript never speaks.
    val service = deliver(requested()!!)
    assertEquals(1, reactGetsReady().tasks)
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS - 1_000L)
    assertTrue(BackgroundAlertsService.running)
    pass(2_000L)
    assertFalse(BackgroundAlertsService.running)
    service.destroy()
    assertEquals("The person did not switch anything off", text, BackgroundAlertsMark.read(app))
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)
  }

  @Test
  fun aLateConfirmationInTheBackgroundKeepsTheService() {
    deliver(requested()!!)
    reactGetsReady()
    activity.lifecycle.currentState = Lifecycle.State.CREATED
    BackgroundAlertsService.recordLeave(activity)
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS - 1L)
    val answer = confirm()
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS * 2)
    finishHistory()
    assertEquals(true, answer.value)
    assertTrue(BackgroundAlertsService.running)

    // The next early service needs its own confirmation.
    BackgroundAlertsService.stop()
    assertEquals(false, confirm().value)
    activity.lifecycle.currentState = Lifecycle.State.STARTED
    deliver(requested()!!)
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS + 1_000L)
    assertFalse(BackgroundAlertsService.running)
  }

  @Test
  fun aStartFromJavaScriptHasNoLimitAndInheritsNone() {
    deliver(requested()!!)
    val react = reactGetsReady()
    react.onHostResume(activity)
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS - 1_000L)
    BackgroundAlertsService.stop()
    shadowOf(app).nextStartedService
    val answer = startFromJavaScript(react)
    deliver(shadowOf(app).nextStartedService)
    finishHistory()
    assertEquals(true, answer.value)
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS * 2)
    assertTrue(BackgroundAlertsService.running)
  }

  @Test
  fun aConfirmationBeforeAndroidDeliversTheRequestGetsTheRealResult() {
    val react = ReadyReactContext(app)
    app.react = react
    val request = requested()!!
    // The app is no longer on the screen, so React is not resumed. JavaScript can ask in both ways.
    val answers = listOf(confirm(), startFromJavaScript(react))
    assertEquals(listOf(null, null), answers.map { it.value })
    deliver(request)
    finishHistory()
    assertEquals(listOf(true, true), answers.map { it.value })
    pass(BackgroundAlertsService.CONFIRM_LIMIT_MS * 2)
    assertTrue(BackgroundAlertsService.running)

    // A stop before the delivery is the real result too.
    BackgroundAlertsService.stop()
    val late = requested()!!
    val refused = confirm()
    BackgroundAlertsService.stop()
    assertEquals(false, refused.value)
    deliver(late)
    assertFalse(BackgroundAlertsService.running)
  }

  @Test
  fun aLeaveBeforeAndroidDeliversTheRequestIsNoGap() {
    val request = requested()!!
    BackgroundAlertsService.recordLeave(activity)
    deliver(request).destroy()
    assertEquals("The person closed the app", BackgroundStopCause.USER, gapAfterNextStart()?.cause)
  }

  @Test
  fun aRequestThatAndroidDeniesAfterALeaveIsAGap() {
    val request = requested()!!
    BackgroundAlertsService.recordLeave(activity)
    val answer = confirm()
    val service = Robolectric.buildService(BackgroundAlertsService::class.java, request).create()
    shadowOf(service.get()).setThrowInStartForeground(IllegalStateException("Android denied the start"))
    service.startCommand(0, 1)
    assertEquals(false, answer.value)
    assertFalse(BackgroundAlertsService.running)
    assertTrue(ShadowLog.getLogsForTag("BackgroundAlertsService").any {
      it.throwable?.message == "Android denied the start"
    })
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)
  }

  @Test
  fun aLateSwitchToOnIsAGapUnlessThePersonComesBackSoon() {
    // React is paused, and JavaScript spoke before: it said that the alerts are off.
    val react = ReadyReactContext(app)
    app.react = react
    val switchOnAndLeave = {
      BackgroundStopTracker.resetForTesting(app)
      BackgroundAlertsService.forget(app)
      BackgroundAlertsService.recordLeave(activity)
      assertEquals(false, startFromJavaScript(react).value)
    }
    switchOnAndLeave()
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)
    switchOnAndLeave()
    assertNull(gapAfterNextStart(59_000L))
    switchOnAndLeave()
    BackgroundAlertsService.forget(app)
    assertNull("Off again", gapAfterNextStart())

    // No permission: the alerts cannot run, and that is no failed start.
    shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(false)
    switchOnAndLeave()
    assertNull(gapAfterNextStart())
    shadowOf(app.getSystemService(NotificationManager::class.java)).setNotificationsEnabled(true)

    // A second start while the service runs.
    BackgroundStopTracker.resetForTesting(app)
    deliver(requested()!!)
    startFromJavaScript(react)
    finishHistory()
    assertNull(gapAfterNextStart())
  }

  @Test
  fun aReactFailureBeforeAndroidDeliversTheRequestIsAGapButAReloadIsNone() {
    val end = { app.destroyListeners.toList().forEach { it() } }
    requested()!!
    end()
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)

    // A reload: the new JavaScript starts the alerts again after some seconds.
    BackgroundStopTracker.resetForTesting(app)
    requested()!!
    end()
    assertNull(gapAfterNextStart(5_000L))

    // An unmount is no failure.
    BackgroundStopTracker.resetForTesting(app)
    requested()!!
    BackgroundAlertsService.stop()
    assertNull(gapAfterNextStart())
  }

  @Test
  fun javaScriptCanReadTheClosedGapWithTheAnswer() {
    val first = System.currentTimeMillis() - 600_000L
    BackgroundStopTracker.recordNotStarted(app, first)
    deliver(requested()!!)
    reactGetsReady()
    val answer = confirm()
    assertNull("The history is not on the disk yet", answer.value)
    finishHistory()
    assertEquals(true, answer.value)
    assertEquals(first, answer.gap?.startedAtMs)

    // A stop that comes before the answer wins.
    BackgroundAlertsService.stop()
    deliver(requested()!!)
    val stopped = confirm()
    BackgroundAlertsService.stop()
    assertEquals(false, stopped.value)
    finishHistory()
    assertEquals(false, stopped.value)
  }

  @Test
  fun aSwipeBeforeReactDoesNotOverlapAnOpenGap() {
    val first = System.currentTimeMillis() - 600_000L
    BackgroundStopTracker.recordNotStarted(app, first)
    deliver(requested()!!).destroy()
    val gap = gapAfterNextStart()!!
    assertEquals(first, gap.startedAtMs)
    BackgroundStopTracker.clearPendingStop(app, first)
    assertNull(BackgroundStopTracker.readPendingStop(app))
  }

  @Test
  fun aStartThatAndroidRefusesIsAGap() {
    BackgroundAlertsMark.clear(app)
    val react = ReadyReactContext(app)
    react.onHostResume(activity)
    app.react = react
    app.refusesStarts = true
    assertEquals(false, startFromJavaScript(react).value)
    assertTrue(ShadowLog.getLogsForTag("BackgroundAlertsService").any {
      it.throwable?.message == "The app is in the background"
    })
    BackgroundAlertsService.recordLeave(activity)
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)
  }

  @Test
  fun aReactFailureEndsTheServiceAndTheHistorySaysSo() {
    deliver(requested()!!)
    app.destroyListeners.toList().forEach { it() }
    assertFalse(BackgroundAlertsService.running)
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)
  }

  @Test
  fun aSwipeDuringTheStartIsNoFailedStart() {
    val service = deliver(requested()!!)
    service.destroy()
    assertFalse(BackgroundAlertsService.running)
    assertTrue(app.contextListeners.isEmpty())
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(BackgroundAlertsService.CONFIRM_LIMIT_MS))
    assertEquals(BackgroundStopCause.USER, gapAfterNextStart()?.cause)
  }

  @Test
  fun anEarlyLeaveWithoutAServiceIsAGapUnlessNobodyWantsAlerts() {
    // The first open after an update from an app without the mark.
    BackgroundAlertsMark.clear(app)
    assertNull(requested())
    BackgroundAlertsService.recordLeave(activity)
    assertEquals(BackgroundStopCause.NOT_STARTED, gapAfterNextStart()?.cause)

    // At the next open, JavaScript says that the alerts are off.
    BackgroundStopTracker.resetForTesting(app)
    BackgroundAlertsService.recordLeave(activity)
    BackgroundAlertsService.forget(app)
    BackgroundAlertsService.recordLeave(activity)
    assertNull(gapAfterNextStart())

    BackgroundStopTracker.resetForTesting(app)
    BackgroundAlertsService.resetForTesting()
    deliver(BackgroundAlertsMark.write(app, text).let { requested()!! })
    BackgroundAlertsService.recordLeave(activity)
    assertNull(gapAfterNextStart())
  }

  @Test
  fun eachGapMakesOneLineAcrossProcesses() {
    // Alerts ran in an old process. The next open starts none, and the open after it does.
    val minute = 60_000L
    val start = System.currentTimeMillis()
    BackgroundStopTracker.recordUserStop(app, start)
    BackgroundStopTracker.resetMemoryForTesting()
    BackgroundStopTracker.recordNotStarted(app, start + 5 * minute)
    BackgroundStopTracker.recordNotStarted(app, start + 6 * minute)
    BackgroundStopTracker.resetMemoryForTesting()
    BackgroundStopTracker.markRunning(app, start + 9 * minute)

    val closed = BackgroundStopTracker.readPendingStop(app)
    assertEquals(BackgroundStopRecord(start, start + 5 * minute, BackgroundStopCause.USER, false), closed)
    BackgroundStopTracker.clearPendingStop(app, start)
    val missed = BackgroundStopRecord(start + 5 * minute, start + 9 * minute, BackgroundStopCause.NOT_STARTED, false)
    assertEquals(missed, BackgroundStopTracker.readPendingStop(app))
    BackgroundStopTracker.clearPendingStop(app, missed.startedAtMs)
    assertNull(BackgroundStopTracker.readPendingStop(app))

    // A retry that works within a minute makes no line.
    BackgroundStopTracker.clearRunningMark(app)
    BackgroundStopTracker.recordNotStarted(app, start + 20 * minute)
    BackgroundStopTracker.markRunning(app, start + 20 * minute + 59_000L)
    assertNull(BackgroundStopTracker.readPendingStop(app))
  }
}

package expo.modules.t3agentnotifications

import android.os.Looper
import android.util.Log
import android.view.Choreographer.FrameCallback
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ProcessLifecycleOwner
import com.facebook.react.internal.ChoreographerProvider
import com.facebook.react.modules.core.ReactChoreographer
import java.lang.reflect.Modifier
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 36], manifest = Config.NONE)
class BackgroundFramesTest {
  private val display = FakeDisplay()
  private val clock = FakeClock()
  private val source = BackgroundFrameSource(display, clock)
  private val lifecycle get() = ProcessLifecycleOwner.get().lifecycle as LifecycleRegistry

  private fun warnings() =
    ShadowLog.getLogsForTag("BackgroundFrames").filter { it.type == Log.WARN }

  // React Native keeps the first source for the life of the process.
  private fun resetReact() {
    val field = ReactChoreographer::class.java.declaredFields
      .first { Modifier.isStatic(it.modifiers) && it.type == ReactChoreographer::class.java }
    field.isAccessible = true
    field.set(null, null)
  }

  @Before
  fun setUp() {
    resetReact()
    ShadowLog.clear()
    lifecycle.currentState = Lifecycle.State.RESUMED
    BackgroundFrames.source = source
  }

  @After
  fun tearDown() {
    BackgroundAlertsService.instance = null
    BackgroundFrames.source = null
    resetReact()
  }

  private fun startService() =
    Robolectric.buildService(BackgroundAlertsService::class.java).create()
      .also { BackgroundAlertsService.instance = it.get() }

  @Test
  fun onlyAHiddenProcessWithTheServiceGetsSlowTicks() {
    lifecycle.currentState = Lifecycle.State.CREATED
    assertFalse(source.slow)
    lifecycle.currentState = Lifecycle.State.RESUMED
    startService()
    assertFalse(source.slow)
    // A started activity without focus: split screen, picture in picture, a dialog.
    lifecycle.currentState = Lifecycle.State.STARTED
    assertFalse(source.slow)
    lifecycle.currentState = Lifecycle.State.CREATED
    assertTrue(source.slow)
    lifecycle.currentState = Lifecycle.State.STARTED
    assertFalse(source.slow)
  }

  @Test
  fun aServiceThatStartsInTheBackgroundGetsSlowTicksAtOnce() {
    lifecycle.currentState = Lifecycle.State.CREATED
    startService()
    assertTrue(source.slow)
  }

  @Test
  fun aServiceThatStartsBeforeReactAsksForFramesGetsSlowTicks() {
    BackgroundFrames.source = null
    startService()
    BackgroundFrames.getChoreographer()
    lifecycle.currentState = Lifecycle.State.CREATED
    assertTrue(BackgroundFrames.source!!.slow)
  }

  @Test
  fun aReturnToTheFrontMovesTheWaitingCallbackToTheDisplay() {
    startService()
    lifecycle.currentState = Lifecycle.State.CREATED
    val callback = FrameCallback {}
    source.postFrameCallback(callback)
    assertTrue(display.waiting.isEmpty())
    lifecycle.currentState = Lifecycle.State.STARTED
    assertSame(callback, display.waiting.single())
  }

  @Test
  fun aStopOrAReloadReturnsDisplayFrames() {
    // A reload calls stop() through the React host listener.
    startService()
    lifecycle.currentState = Lifecycle.State.CREATED
    assertTrue(source.slow)
    BackgroundAlertsService.stop()
    assertFalse(source.slow)
    lifecycle.currentState = Lifecycle.State.STARTED
    lifecycle.currentState = Lifecycle.State.CREATED
    assertFalse(source.slow)
  }

  @Test
  fun aServiceThatAndroidDestroysReturnsDisplayFrames() {
    val service = startService()
    lifecycle.currentState = Lifecycle.State.CREATED
    assertTrue(source.slow)
    service.destroy()
    assertFalse(source.slow)
  }

  @Test
  fun reactNativeUsesTheInstalledSource() {
    BackgroundFrames.source = null
    T3AgentNotificationsPackage()
      .createApplicationLifecycleListeners(RuntimeEnvironment.getApplication())
      .forEach { it.onCreate(RuntimeEnvironment.getApplication()) }
    shadowOf(Looper.getMainLooper()).idle()
    val installed = BackgroundFrames.source!!
    assertEquals(0, warnings().size)

    installed.slow = true
    var ran = 0
    val callback = FrameCallback { ran++ }
    val react = ReactChoreographer.getInstance()
    react.postFrameCallback(ReactChoreographer.CallbackType.TIMERS_EVENTS, callback)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
    assertEquals(0, ran)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(60))
    assertEquals(1, ran)
    react.postFrameCallback(ReactChoreographer.CallbackType.TIMERS_EVENTS, callback)
    react.removeFrameCallback(ReactChoreographer.CallbackType.TIMERS_EVENTS, callback)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
    assertEquals(1, ran)
  }

  @Test
  fun aLostFirstCallKeepsTheOtherSourceAndLogsOnce() {
    BackgroundFrames.source = null
    ReactChoreographer.initialize(object : ChoreographerProvider {
      override fun getChoreographer() = display
    })
    BackgroundFrames.install()
    shadowOf(Looper.getMainLooper()).idle()
    val callback = FrameCallback {}
    ReactChoreographer.getInstance()
      .postFrameCallback(ReactChoreographer.CallbackType.TIMERS_EVENTS, callback)
    assertEquals(1, display.waiting.size)
    startService()
    lifecycle.currentState = Lifecycle.State.CREATED
    assertEquals(1, warnings().size)
  }

  @Test
  fun aFailedInstallDoesNotCrashAndLogsOnce() {
    BackgroundFrames.source = null
    listOf(IllegalStateException("changed"), NoSuchMethodError("initialize")).forEach { error ->
      ShadowLog.clear()
      BackgroundFrames.install { throw error }
      shadowOf(Looper.getMainLooper()).idle()
      assertEquals(1, warnings().size)
    }
  }
}

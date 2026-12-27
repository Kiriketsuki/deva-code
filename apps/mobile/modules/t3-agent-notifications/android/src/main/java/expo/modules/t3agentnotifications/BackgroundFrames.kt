package expo.modules.t3agentnotifications

import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import androidx.annotation.VisibleForTesting
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.facebook.react.internal.ChoreographerProvider
import com.facebook.react.modules.core.ReactChoreographer

/**
 * Gives React Native its frame source. JavaTimerManager asks for each display frame while a
 * headless task runs, also when no timer is due, so the display wakes a hidden app all the time.
 */
internal object BackgroundFrames : ChoreographerProvider {
  private const val TAG = "BackgroundFrames"

  @VisibleForTesting
  internal var source: BackgroundFrameSource? = null

  /** Call this on the main thread before React Native starts, because the first caller wins. */
  fun install(initialize: (ChoreographerProvider) -> Unit = { ReactChoreographer.initialize(it) }) {
    try {
      initialize(this)
    } catch (error: RuntimeException) {
      Log.w(TAG, "React Native refused the frame source. Display frames stay on.", error)
      return
    } catch (error: LinkageError) {
      Log.w(TAG, "React Native has no usable frame source hook. Display frames stay on.", error)
      return
    }
    // A lost first call is silent. React Native requests the source on this queue, ahead of this check.
    Handler(Looper.getMainLooper()).post {
      if (source == null) Log.w(TAG, "Another frame source came first. Display frames stay on.")
    }
  }

  override fun getChoreographer(): ChoreographerProvider.Choreographer =
    BackgroundFrameSource(Display(), MainClock()).also {
      source = it
      // An early service can run before React Native asks for the source.
      if (BackgroundAlertsService.running) setServiceRunning(true)
    }

  fun setServiceRunning(running: Boolean) {
    val frames = source ?: return
    val lifecycle = ProcessLifecycleOwner.get().lifecycle
    if (running) {
      lifecycle.addObserver(frames)
      // A new observer gets no onStop when the app is already in the background.
      frames.slow = !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    } else {
      lifecycle.removeObserver(frames)
      frames.slow = false
    }
  }

  private class Display : ChoreographerProvider.Choreographer {
    private val choreographer = Choreographer.getInstance()

    override fun postFrameCallback(callback: Choreographer.FrameCallback) =
      choreographer.postFrameCallback(callback)

    override fun removeFrameCallback(callback: Choreographer.FrameCallback) =
      choreographer.removeFrameCallback(callback)
  }

  private class MainClock : TickClock {
    private val handler = Handler(Looper.getMainLooper())

    // The display and JavaTimerManager use the same time base.
    override fun nanoTime() = System.nanoTime()

    override fun postDelayed(task: Runnable, delayMs: Long) {
      handler.postDelayed(task, delayMs)
    }

    override fun remove(task: Runnable) = handler.removeCallbacks(task)
  }
}

package expo.modules.t3agentnotifications

import android.view.Choreographer.FrameCallback
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.facebook.react.internal.ChoreographerProvider

internal interface TickClock {
  fun nanoTime(): Long
  fun postDelayed(task: Runnable, delayMs: Long)
  fun remove(task: Runnable)
}

/**
 * Passes callbacks to the display, or runs them on one slow tick while [slow] is true.
 * The main thread changes [slow]. Any thread can post and remove.
 */
internal class BackgroundFrameSource(
  private val display: ChoreographerProvider.Choreographer,
  private val clock: TickClock,
) : ChoreographerProvider.Choreographer, DefaultLifecycleObserver {
  private val lock = Any()
  private val tick = Runnable { runTick() }
  private var waiting = emptyList<FrameCallback>()
  private var lastTickNanos = 0L

  // A display frame that already waits when this becomes true still runs once on the display.
  var slow = false
    set(value) {
      synchronized(lock) {
        if (field == value) return
        field = value
        if (value) {
          lastTickNanos = clock.nanoTime()
        } else {
          clock.remove(tick)
          waiting.forEach(display::postFrameCallback)
          waiting = emptyList()
        }
      }
    }

  override fun onStart(owner: LifecycleOwner) {
    slow = false
  }

  override fun onStop(owner: LifecycleOwner) {
    slow = true
  }

  override fun postFrameCallback(callback: FrameCallback) {
    synchronized(lock) {
      if (!slow) {
        display.postFrameCallback(callback)
        return
      }
      if (waiting.isEmpty()) {
        // Count from the last tick, so that a remove and a new post cannot postpone it.
        val elapsedMs = (clock.nanoTime() - lastTickNanos) / NANOS_PER_MS
        clock.postDelayed(tick, (TICK_MS - elapsedMs).coerceIn(0, TICK_MS))
      }
      waiting = waiting + callback
    }
  }

  override fun removeFrameCallback(callback: FrameCallback) {
    synchronized(lock) {
      // The callback can wait in either place after a change of the source.
      display.removeFrameCallback(callback)
      if (waiting.isEmpty()) return
      waiting = waiting.filter { it !== callback }
      if (waiting.isEmpty()) clock.remove(tick)
    }
  }

  private fun runTick() {
    val now = clock.nanoTime()
    val due = synchronized(lock) {
      lastTickNanos = now
      waiting.also { waiting = emptyList() }
    }
    // ReactChoreographer takes its own lock in doFrame and holds it when it posts here.
    // A call under this lock could deadlock.
    due.forEach { it.doFrame(now) }
  }

  companion object {
    const val TICK_MS = 250L
    private const val NANOS_PER_MS = 1_000_000L
  }
}

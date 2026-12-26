package expo.modules.t3agentnotifications

import android.view.Choreographer.FrameCallback
import com.facebook.react.internal.ChoreographerProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MS = 1_000_000L

internal class FakeDisplay : ChoreographerProvider.Choreographer {
  var waiting = emptyList<FrameCallback>()

  override fun postFrameCallback(callback: FrameCallback) {
    waiting = waiting + callback
  }

  override fun removeFrameCallback(callback: FrameCallback) {
    waiting = waiting.filter { it !== callback }
  }

  fun frame(timeNanos: Long) {
    val due = waiting
    waiting = emptyList()
    due.forEach { it.doFrame(timeNanos) }
  }
}

internal class FakeClock : TickClock {
  var nowMs = 1_000L
  private var tasks = emptyList<Pair<Long, Runnable>>()

  override fun nanoTime() = nowMs * MS

  override fun postDelayed(task: Runnable, delayMs: Long) {
    tasks = tasks + (nowMs + delayMs to task)
  }

  override fun remove(task: Runnable) {
    tasks = tasks.filter { it.second !== task }
  }

  fun advance(ms: Long) {
    val end = nowMs + ms
    while (true) {
      val next = tasks.filter { it.first <= end }.minByOrNull { it.first } ?: break
      tasks = tasks - next
      nowMs = next.first
      next.second.run()
    }
    nowMs = end
  }
}

class BackgroundFrameSourceTest {
  private val display = FakeDisplay()
  private val clock = FakeClock()
  private val source = BackgroundFrameSource(display, clock)
  private var frames = emptyList<Long>()
  private val once = FrameCallback { frames = frames + it }

  // Posts itself again from each frame, as JavaTimerManager does.
  private val loop = object : FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      frames = frames + frameTimeNanos
      source.postFrameCallback(this)
    }
  }

  @Test
  fun inFrontTheDisplayOwnsEachFrameAndItsTime() {
    source.postFrameCallback(loop)
    val at120Hz = (1L..120L).map { it * 8_333_333L }
    at120Hz.forEach(display::frame)
    clock.advance(10_000)
    assertEquals(at120Hz, frames)
    assertTrue(display.waiting.single() === loop)
  }

  @Test
  fun inTheBackgroundTheLoopRunsFourTimesPerSecondWithTheClockTime() {
    source.slow = true
    source.postFrameCallback(loop)
    clock.advance(1_000)
    assertEquals(listOf(1_250L, 1_500L, 1_750L, 2_000L).map { it * MS }, frames)
    assertTrue(display.waiting.isEmpty())
  }

  @Test
  fun aWaitingDisplayFrameRunsOnceAfterTheChangeToSlowTicks() {
    source.postFrameCallback(loop)
    source.slow = true
    clock.advance(1_000)
    assertTrue(frames.isEmpty())
    display.frame(2_000 * MS)
    assertTrue(display.waiting.isEmpty())
    clock.advance(1_000)
    assertEquals(2_000 * MS, frames.first())
    assertTrue("ticks: ${frames.size - 1}", frames.size - 1 in 4..5)
  }

  @Test
  fun aWaitingTickMovesToTheNextDisplayFrameAndRunsOnce() {
    source.slow = true
    source.postFrameCallback(once)
    clock.advance(100)
    source.slow = false
    assertTrue(display.waiting.single() === once)
    display.frame(1_116 * MS)
    clock.advance(1_000)
    display.frame(2_200 * MS)
    assertEquals(listOf(1_116 * MS), frames)
  }

  @Test
  fun aRemovedCallbackNeverRunsInAnyState() {
    source.postFrameCallback(once)
    source.removeFrameCallback(once)

    source.postFrameCallback(once)
    source.slow = true
    source.removeFrameCallback(once)

    source.postFrameCallback(once)
    source.removeFrameCallback(once)

    source.postFrameCallback(once)
    source.slow = false
    source.removeFrameCallback(once)

    display.frame(1)
    clock.advance(1_000)
    assertTrue(frames.isEmpty())
  }

  @Test
  fun aRemovedCallbackLeavesTheOthersOnTheirTick() {
    source.slow = true
    source.postFrameCallback(once)
    source.postFrameCallback(loop)
    source.removeFrameCallback(loop)
    clock.advance(1_000)
    assertEquals(listOf(1_250 * MS), frames)
  }

  @Test
  fun removesAndNewPostsDoNotPostponeTheTick() {
    source.slow = true
    repeat(4) {
      source.postFrameCallback(once)
      clock.advance(60)
      source.removeFrameCallback(once)
    }
    source.postFrameCallback(once)
    clock.advance(10)
    assertEquals(listOf(1_250 * MS), frames)
  }

  @Test
  fun aTickRunsCallbacksWithoutItsLock() {
    source.slow = true
    source.postFrameCallback {
      val other = Thread { source.postFrameCallback(once) }
      other.start()
      other.join(2_000)
      assertTrue(!other.isAlive)
    }
    clock.advance(500)
    assertEquals(1, frames.size)
  }

  @Test
  fun quickChangesLoseNoCallback() {
    source.postFrameCallback(loop)
    repeat(20) { turn ->
      source.slow = turn % 2 == 0
      clock.advance(30)
      display.frame(clock.nanoTime())
    }
    val before = frames.size
    display.frame(clock.nanoTime())
    assertEquals(before + 1, frames.size)
    assertTrue(display.waiting.single() === loop)
  }

  @Test
  fun slowTicksWaitWhileUptimeClockStandsStill() {
    source.slow = true
    source.postFrameCallback(loop)
    // Uptime does not advance during deep sleep, so no delayed tick runs until uptime resumes.
    clock.advance(0)
    assertTrue(frames.isEmpty())
    clock.advance(BackgroundFrameSource.TICK_MS)
    assertEquals(listOf((1_000L + BackgroundFrameSource.TICK_MS) * MS), frames)
  }
}

package expo.modules.t3agentnotifications

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertOverlapTest {
  @Test
  fun leavesAnOverlappingIdUnseenUntilARetryCanPost() {
    val gate = AlertOverlap()
    val data = mapOf("alert_path" to "/threads/env/thread", "alert_body" to "Input: Project")
    val seen = listOf("earlier")
    assertTrue(gate.accept("needs-you:/threads/env/thread", true, 0))
    assertNull(gate.nextSeen(seen, "request", data, true, 100))
    assertEquals(seen + "request", gate.nextSeen(seen, "request", data, true, 6100))
  }

  @Test
  fun suppressesOnlyTheOtherDeliveryPathWithinTheBatch() {
    val gate = AlertOverlap()
    val thread = "/threads/env/thread"
    val other = "/threads/other/thread"
    assertTrue(gate.acceptRelay(thread, "Failed: Project", 0))
    assertFalse(gate.accept("failure:$thread", true, 5100))
    assertTrue(gate.accept("needs-you:$thread", true, 5100))
    assertTrue(gate.acceptRelay(thread, "Approval: Project", 5200))
    assertTrue(gate.acceptRelay(thread, "Failed: Project", 5200))
    assertFalse(gate.acceptRelay(thread, "Input: Project", 5300))
    assertTrue(gate.acceptRelay(other, "Input: Project", 5400))
    assertFalse(gate.accept("needs-you:$other", true, 5500))
    assertTrue(gate.acceptRelay(thread, "Input: Project", 12000))
  }
}

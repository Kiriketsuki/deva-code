package expo.modules.t3agentnotifications

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertOverlapTest {
  @Test
  fun suppressesOnlyTheOtherDeliveryPathWithinTheBatch() {
    val gate = AlertOverlap()
    assertTrue(gate.accept("/threads/env/thread", false, 0))
    assertFalse(gate.accept("/threads/env/thread", true, 5100))
    assertTrue(gate.accept("/threads/other/thread", true, 5100))
    assertFalse(gate.accept("/threads/other/thread", false, 5500))
    assertTrue(gate.accept("/threads/env/thread", true, 7000))
    assertTrue(gate.accept("/threads/env/thread", true, 11000))
  }
}

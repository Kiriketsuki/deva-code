package expo.modules.t3agentnotifications

internal class AlertOverlap {
  private data class Delivery(val away: Boolean, val at: Long)
  private val recent = mutableMapOf<String, Delivery>()

  fun accept(path: String, away: Boolean, now: Long): Boolean {
    // Match the five-second batch and one second of delivery jitter on the JS side.
    recent.entries.removeAll { now - it.value.at > 6000L }
    val previous = recent[path]
    if (previous != null && previous.away != away) return false
    recent[path] = Delivery(away, now)
    return true
  }
}

package expo.modules.t3agentnotifications

internal class AlertOverlap {
  private data class Delivery(val away: Boolean, val at: Long)
  private val recent = mutableMapOf<String, Delivery>()

  // An overlap must leave the id eligible for retry if local presentation fails.
  fun nextSeen(
    seen: List<String>,
    alertId: String,
    data: Map<String, String>,
    show: Boolean,
    now: Long
  ): List<String>? {
    val path = data["alert_path"]
    if (show && path != null && !acceptRelay(path, data["alert_body"], now)) return null
    return seen.takeLast(63) + alertId
  }

  fun acceptRelay(path: String, body: String?, now: Long): Boolean {
    // The activity phase belongs to the aggregate, which can show a different thread.
    val kind = when {
      body?.startsWith("Failed:") == true -> "failure"
      body?.startsWith("Input:") == true -> "needs-you"
      else -> return true
    }
    return accept("$kind:$path", false, now)
  }

  fun accept(key: String, away: Boolean, now: Long): Boolean {
    // Match the five-second batch and one second of delivery jitter on the JS side.
    recent.entries.removeAll { now - it.value.at > 6000L }
    if (!away && key.startsWith("needs-you:")) {
      val escalation = "sirke-escalation:" + key.removePrefix("needs-you:")
      if (recent[escalation]?.away == true) return false
    }
    val previous = recent[key]
    if (previous != null && previous.away != away) return false
    recent[key] = Delivery(away, now)
    return true
  }
}

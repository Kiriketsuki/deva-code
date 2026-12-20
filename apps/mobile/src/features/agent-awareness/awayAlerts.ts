import { awayAlertText, mostUrgentAwayAlert } from "@deva/client-runtime/state/away-notifications";
import type { AwayAlertBatch, EnvironmentId } from "@deva/contracts";
import { msg } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";
import { encodeThreadDeepLink, extractAgentNotificationDeepLink } from "./notificationPayload";

// The server collects five seconds of updates. Allow one second for delivery jitter.
const overlapMs = 6000;

export function recentIosRelayPaths(
  presented: readonly {
    date: number;
    request: { content: { data?: Record<string, unknown> | undefined } };
  }[],
  now: number,
) {
  const paths = new Set<string>();
  for (const notification of presented) {
    // Expo's iOS NotificationRecord uses timeIntervalSince1970 in seconds.
    if (
      notification.request.content.data?.awayAlert === true ||
      now - notification.date * 1000 > overlapMs
    )
      continue;
    const path = extractAgentNotificationDeepLink({ notification });
    if (path) paths.add(path);
  }
  return paths;
}

export function createAlertGate() {
  const recent = new Map<string, { source: "away" | "relay"; at: number }>();
  return (path: string, source: "away" | "relay", now: number) => {
    for (const [key, entry] of recent) if (now - entry.at > overlapMs) recent.delete(key);
    const previous = recent.get(path);
    if (previous && previous.source !== source) return false;
    recent.set(path, { source, at: now });
    return true;
  };
}

export function awayNotificationContent(
  environmentId: EnvironmentId,
  batch: AwayAlertBatch,
  m: MessageResolver,
  accept: (path: string) => boolean,
) {
  const items = batch.items.filter((item) => {
    const path = encodeThreadDeepLink({ environmentId, threadId: item.deepLink.threadId });
    return path !== null && accept(path);
  });
  const first = mostUrgentAwayAlert(items);
  if (!first) return null;
  const { title, body } = awayAlertText(first, {
    "needs-you": m(msg("Needs you")),
    "sirke-escalation": m(msg("Sirke escalation")),
    failure: m(msg("Run failed")),
  });
  return {
    title:
      items.length === 1 ? title : m(msg`${{ count: items.length }} updates while you were away`),
    body: items.length === 1 ? body : m(msg`${{ title }}: ${{ body }}`),
    data: { awayAlert: true, environmentId, ...first.deepLink },
    sound: "default",
  };
}

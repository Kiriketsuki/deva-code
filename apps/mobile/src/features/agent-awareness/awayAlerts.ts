import { awayAlertText, mostUrgentAwayAlert } from "@deva/client-runtime/state/away-notifications";
import type { AwayAlertBatch, AwayAlertItem, EnvironmentId } from "@deva/contracts";
import { msg } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";
import { encodeThreadDeepLink, extractAgentNotificationDeepLink } from "./notificationPayload";

// The server collects five seconds of updates. Allow one second for delivery jitter.
const overlapMs = 6000;

type AlertKind = AwayAlertItem["kind"];

// The activity phase can describe another thread. The relay prefixes each alert with its own status.
export function relayAlertKind(body: string | null | undefined) {
  if (body?.startsWith("Failed:")) return "failure";
  if (body?.startsWith("Input:")) return "needs-you";
  return null;
}

export function alertKey(path: string, kind: AlertKind) {
  return kind + ":" + path;
}

export function recentIosRelayKeys(
  presented: readonly {
    date: number;
    request: { content: { body?: string | null; data?: Record<string, unknown> | undefined } };
  }[],
  now: number,
) {
  const keys = new Set<string>();
  for (const notification of presented) {
    // Expo's iOS NotificationRecord uses timeIntervalSince1970 in seconds.
    if (
      notification.request.content.data?.awayAlert === true ||
      now - notification.date * 1000 > overlapMs
    )
      continue;
    const path = extractAgentNotificationDeepLink({ notification });
    const kind = relayAlertKind(notification.request.content.body);
    if (path && kind) keys.add(alertKey(path, kind));
  }
  return keys;
}

export function createAlertGate() {
  const recent = new Map<string, { source: "away" | "relay"; at: number }>();
  return (path: string, kind: AlertKind, source: "away" | "relay", now: number) => {
    for (const [key, entry] of recent) if (now - entry.at > overlapMs) recent.delete(key);
    const key = alertKey(path, kind);
    // Relay input can represent either kind of request. Only a known escalation can suppress it.
    if (
      source === "relay" &&
      kind === "needs-you" &&
      recent.get(alertKey(path, "sirke-escalation"))?.source === "away"
    )
      return false;
    const previous = recent.get(key);
    if (previous && previous.source !== source) return false;
    recent.set(key, { source, at: now });
    return true;
  };
}

export function awayNotificationContent(
  environmentId: EnvironmentId,
  batch: AwayAlertBatch,
  m: MessageResolver,
  accept: (path: string, kind: AlertKind) => boolean,
) {
  const items = batch.items.filter((item) => {
    if (item.deepLink.needsYouId?.startsWith("bot-decision:")) return false;
    const path = encodeThreadDeepLink({ environmentId, threadId: item.deepLink.threadId });
    return path !== null && accept(path, item.kind);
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

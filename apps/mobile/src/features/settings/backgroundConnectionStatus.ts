import type { EnvironmentConnectionPhase } from "@deva/client-runtime/connection";
import { msg } from "gt-react-native";

import type { BackgroundLossEntry } from "../../connection/background-loss-history";
import type { MessageResolver } from "../../i18n/messages";

export interface BackgroundServerStatusInput {
  readonly isEnabled: boolean;
  readonly connectionState: EnvironmentConnectionPhase;
  readonly connectedSince?: number | null;
  readonly disconnectedSince?: number | null;
}

export interface FormattedBackgroundLossEntry {
  readonly title: string;
  readonly subtitle: string;
  readonly accessibilityLabel: string;
}

export function backgroundServerStatusText(
  server: BackgroundServerStatusInput,
  formatTime: (iso: string) => string,
  resolve: MessageResolver,
): string {
  if (!server.isEnabled) {
    return resolve(msg({ context: "server connection state" })`Off`);
  }
  if (server.connectionState === "connected") {
    if (server.connectedSince != null) {
      const time = formatTime(new Date(server.connectedSince).toISOString());
      return resolve(msg`Connected since ${{ time }}`);
    }
    return resolve(msg({ context: "connection status" })`Connected`);
  }
  if (server.disconnectedSince != null) {
    const time = formatTime(new Date(server.disconnectedSince).toISOString());
    return resolve(msg`Lost since ${{ time }}`);
  }
  if (server.connectionState === "connecting") {
    return resolve(msg("Connecting..."));
  }
  return resolve(msg({ context: "connection status" })`Disconnected`);
}

function formatLossTimeRange(
  startedAt: number,
  endedAt: number,
  formatTime: (iso: string, nowMs?: number) => string,
  nowMs: number,
) {
  const start = formatTime(new Date(startedAt).toISOString(), nowMs);
  const endIso = new Date(endedAt).toISOString();
  const endVsNow = formatTime(endIso, nowMs);
  const endVsStart = formatTime(endIso, startedAt);
  // Drop the repeated date when end is today or on the same day as start.
  return { start, end: endVsNow.length <= endVsStart.length ? endVsNow : endVsStart };
}

export function formatBackgroundLossEntry(
  entry: BackgroundLossEntry,
  liveServerLabel: string | undefined,
  formatTime: (iso: string, nowMs?: number) => string,
  nowMs: number,
  resolve: MessageResolver,
): FormattedBackgroundLossEntry {
  const server = liveServerLabel ?? entry.serverLabel;
  if (entry.endedAt === null) {
    const start = formatTime(new Date(entry.startedAt).toISOString(), nowMs);
    return {
      title: server,
      subtitle: resolve(msg`Lost since ${{ start }}`),
      accessibilityLabel: resolve(msg`${{ server }}: lost since ${{ start }}`),
    };
  }
  const { start, end } = formatLossTimeRange(entry.startedAt, entry.endedAt, formatTime, nowMs);
  return {
    title: server,
    subtitle: resolve(msg`Lost ${{ start }} to ${{ end }}`),
    accessibilityLabel: resolve(msg`${{ server }}: lost ${{ start }} to ${{ end }}`),
  };
}

import type { EnvironmentConnectionPhase } from "@deva/client-runtime/connection";
import { msg, part, plural, type Msg } from "gt-react-native";

import type {
  AndroidBatterySettingsState,
  BackgroundAppStopCause,
  BackgroundLossEntry,
} from "../../connection/background-loss-history";
import { BACKGROUND_RECONNECT_FIRST_ALARM_WINDOW_MS } from "../../connection/background-reconnect";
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

const STOP_COPY: Record<
  BackgroundAppStopCause,
  { readonly title: string; readonly a11y: (start: string, end: string) => string | Msg }
> = {
  system: {
    title: msg("Android stopped the app"),
    a11y: (start, end) => msg`Android stopped the app from ${{ start }} to ${{ end }}`,
  },
  background: {
    title: msg("The app was stopped in the background"),
    a11y: (start, end) =>
      msg`The app was stopped in the background from ${{ start }} to ${{ end }}`,
  },
  user: {
    title: msg("App was closed"),
    a11y: (start, end) => msg`App was closed from ${{ start }} to ${{ end }}`,
  },
  crash: {
    title: msg("App crashed"),
    a11y: (start, end) => msg`App crashed from ${{ start }} to ${{ end }}`,
  },
  anr: {
    title: msg("App stopped responding"),
    a11y: (start, end) => msg`App stopped responding from ${{ start }} to ${{ end }}`,
  },
  update: {
    title: msg("App updated"),
    a11y: (start, end) => msg`App updated from ${{ start }} to ${{ end }}`,
  },
  unknown: {
    title: msg("App was not running"),
    a11y: (start, end) => msg`App was not running from ${{ start }} to ${{ end }}`,
  },
  "not-started": {
    title: msg("Background alerts did not start"),
    a11y: (start, end) =>
      msg`Background alerts did not start. They were off from ${{ start }} to ${{ end }}`,
  },
};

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
  if (entry.kind === "server-loss") {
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
    const retries = entry.alarmRetries;
    if (retries !== undefined && retries > 0) {
      return {
        title: server,
        subtitle: resolve(
          msg`Lost ${{ start }} to ${{ end }}, ${plural(
            { count: retries },
            {
              one: part`${{ count: retries }} alarm retry`,
              other: part`${{ count: retries }} alarm retries`,
            },
          )}`,
        ),
        accessibilityLabel: resolve(
          msg`${{ server }}: lost ${{ start }} to ${{ end }}, ${plural(
            { count: retries },
            {
              one: part`${{ count: retries }} alarm retry`,
              other: part`${{ count: retries }} alarm retries`,
            },
          )}`,
        ),
      };
    }
    if (
      retries === 0 &&
      entry.endedAt - entry.startedAt >= BACKGROUND_RECONNECT_FIRST_ALARM_WINDOW_MS
    ) {
      return {
        title: server,
        subtitle: resolve(msg`Lost ${{ start }} to ${{ end }}, no alarm retries`),
        accessibilityLabel: resolve(
          msg`${{ server }}: lost ${{ start }} to ${{ end }}, no alarm retries`,
        ),
      };
    }
    return {
      title: server,
      subtitle: resolve(msg`Lost ${{ start }} to ${{ end }}`),
      accessibilityLabel: resolve(msg`${{ server }}: lost ${{ start }} to ${{ end }}`),
    };
  }
  const { start, end } = formatLossTimeRange(entry.startedAt, entry.endedAt, formatTime, nowMs);
  const copy = STOP_COPY[entry.cause];
  return {
    title: resolve(copy.title),
    subtitle: resolve(msg`${{ start }} to ${{ end }}`),
    accessibilityLabel: resolve(copy.a11y(start, end)),
  };
}

export function batterySettingsHintText(
  battery: AndroidBatterySettingsState,
  resolve: MessageResolver,
): string {
  if (battery.isXiaomi) {
    return resolve(
      msg`Battery settings can stop ${{ product: "Deva Code" }} in the background. Set Battery saver or Power to No restrictions and turn on Autostart or Background autostart to make this less likely.`,
    );
  }
  if (battery.backgroundRestricted) {
    return resolve(
      msg`Android restricted background activity for ${{ product: "Deva Code" }}. Set Battery usage to Unrestricted in App info to make stops less likely.`,
    );
  }
  return resolve(
    msg`Battery settings can stop ${{ product: "Deva Code" }} in the background. Set Battery usage to Unrestricted to make this less likely.`,
  );
}

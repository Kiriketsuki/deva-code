import type { EnvironmentConnectionPhase } from "@deva/client-runtime/connection";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export interface BackgroundServerStatusInput {
  readonly isEnabled: boolean;
  readonly connectionState: EnvironmentConnectionPhase;
  readonly connectedSince?: number | null;
  readonly disconnectedSince?: number | null;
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

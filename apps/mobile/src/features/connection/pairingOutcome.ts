import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
  type EnvironmentConnectionPresentation,
} from "@deva/client-runtime/connection";
import { errorDisplayMessage, errorI18nMessage } from "@deva/client-runtime/errors";
import type { EnvironmentId } from "@deva/contracts";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-react-native";

export type PairingFailure = {
  readonly ok: false;
  readonly error: string;
  readonly reason: ConnectionAttemptError["reason"] | undefined;
  readonly hop: ConnectionAttemptError["hop"];
  readonly failureCause: ConnectionAttemptError["failureCause"];
};

export type PairingOutcome =
  | { readonly ok: true; readonly environmentId: EnvironmentId }
  | PairingFailure;

const isAttemptError = Schema.is(Schema.Union([ConnectionBlockedError, ConnectionTransientError]));

export function pairingFailure(error: unknown, m: M): PairingFailure {
  const cause = isAttemptError(error) ? error : null;
  return {
    ok: false,
    error:
      (cause || errorI18nMessage(error) ? errorDisplayMessage(error, m) : null) ??
      m(msg("Could not finish pairing. Check the address and try again.")),
    reason: cause?.reason,
    hop: cause?.hop,
    failureCause: cause?.failureCause,
  };
}

export function pairingRecovery(failure: PairingFailure) {
  if (failure.reason === "authentication" && failure.hop === "server" && !failure.failureCause) {
    return "new-code";
  }
  if (failure.reason === "unsupported") return "update";
  if (failure.reason === "approval-pending") return "approval";
  if (
    failure.reason === "network" ||
    failure.reason === "timeout" ||
    failure.reason === "transport" ||
    failure.reason === "remote-unavailable" ||
    failure.reason === "endpoint-unavailable" ||
    failure.reason === "relay-unavailable"
  ) {
    return "network";
  }
  return "review";
}

export function savedPairingStatus(
  enabled: boolean | undefined,
  connection: Pick<EnvironmentConnectionPresentation, "phase" | "awaitingApproval"> | undefined,
) {
  if (enabled === undefined || !connection) return "pending";
  if (!enabled) return "disabled";
  if (connection.awaitingApproval) return "approval";
  return connection.phase;
}

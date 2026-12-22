import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import type { EnvironmentId, ThreadId } from "@deva/contracts";

import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export type QueueEnvironment = Pick<
  WorkspaceEnvironment,
  "environmentId" | "environmentLabel" | "isEnabled" | "connectionState"
>;

export type EmptyQueueState = "loading" | "failed" | "offline" | "clear";

// An unreachable environment stays in "reconnecting", so waiting for it would never end.
const RESPONDING_PHASES: ReadonlySet<QueueEnvironment["connectionState"]> = new Set([
  "connected",
  "connecting",
]);

/**
 * What an empty section may claim. "clear" needs an answer from every environment that can still
 * give one, so a slow or failed environment never reads as nothing to do. The screen names each
 * disconnected environment beside "clear".
 */
export function emptyQueueState(
  environments: ReadonlyArray<QueueEnvironment>,
  loaded: ReadonlySet<EnvironmentId>,
  failed: ReadonlySet<EnvironmentId>,
): EmptyQueueState {
  const missing = environments.filter(
    (environment) => environment.isEnabled && !loaded.has(environment.environmentId),
  );
  if (missing.some((environment) => failed.has(environment.environmentId))) return "failed";
  if (missing.some((environment) => RESPONDING_PHASES.has(environment.connectionState))) {
    return "loading";
  }
  return loaded.size === 0 ? "offline" : "clear";
}

/** Enabled environments whose items are missing or can be out of date. */
export function disconnectedQueueLabels(
  environments: ReadonlyArray<QueueEnvironment>,
): ReadonlyArray<string> {
  return environments
    .filter((environment) => environment.isEnabled && environment.connectionState !== "connected")
    .map((environment) => environment.environmentLabel);
}

/** Open waits that one thread owns. Needs You items never count here (issue 152). */
export function openThreadWaitCount(
  snapshot: Pick<CoordinatorQueuesEnvironmentSnapshot["snapshot"], "waits"> | null,
  threadId: ThreadId,
): number {
  return (
    snapshot?.waits.filter((wait) => wait.threadId === threadId && wait.status === "open").length ??
    0
  );
}

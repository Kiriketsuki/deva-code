import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import type { EnvironmentId, ThreadId } from "@deva/contracts";

import type { OverrideDraft } from "./MadeDecisionCard";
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
  if (failedQueueLabels(missing, failed).length > 0) return "failed";
  if (missing.some((environment) => RESPONDING_PHASES.has(environment.connectionState))) {
    return "loading";
  }
  return loaded.size === 0 ? "offline" : "clear";
}

/**
 * What an empty section of one group may claim. A null name means that no thread in the client
 * has the group. The tag filter or the group setting can hide a group too, so this never says that
 * the group is gone. Either claim needs an answer from every listed host.
 */
export function emptyGroupQueueState(input: {
  readonly state: EmptyQueueState;
  readonly listed: ReadonlyArray<EnvironmentId>;
  readonly loaded: ReadonlySet<EnvironmentId>;
  readonly groupName: string | null;
}): EmptyQueueState | "not-listed" {
  if (input.state !== "clear") return input.state;
  if (input.listed.some((environmentId) => !input.loaded.has(environmentId))) return "offline";
  return input.groupName === null ? "not-listed" : "clear";
}

/** Connected environments that did not return their items. */
export function failedQueueLabels(
  environments: ReadonlyArray<QueueEnvironment>,
  failed: ReadonlySet<EnvironmentId>,
): ReadonlyArray<string> {
  return environments
    .filter(
      (environment) =>
        environment.isEnabled &&
        environment.connectionState === "connected" &&
        failed.has(environment.environmentId),
    )
    .map((environment) => environment.environmentLabel);
}

/** Enabled environments whose items are missing or can be out of date. */
export function disconnectedQueueLabels(
  environments: ReadonlyArray<QueueEnvironment>,
): ReadonlyArray<string> {
  return environments
    .filter((environment) => environment.isEnabled && environment.connectionState !== "connected")
    .map((environment) => environment.environmentLabel);
}

export type DecisionDrafts = ReadonlyMap<
  string,
  { readonly environmentId: EnvironmentId; readonly draft: OverrideDraft }
>;

/** Clears or unlocks the draft that an override sent. A newer draft of the item stays as it is. */
export function settleDraft(
  drafts: DecisionDrafts,
  key: string,
  sent: OverrideDraft,
  saved: boolean,
): DecisionDrafts {
  const entry = drafts.get(key);
  if (entry?.draft.id !== sent.id) return drafts;
  const next = new Map(drafts);
  if (saved) next.delete(key);
  else next.set(key, { ...entry, draft: sent });
  return next;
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

import {
  WS_METHODS,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type PriorityQuotaStateSnapshot,
  type PriorityQuotaSetGroupPriorityInput,
  type GroupPriorityEntry,
  type FallbackRerouteEvent,
  type ThreadPriority,
  type ThreadId,
  type ProviderInstanceId,
  type ServerProvider,
  type ThreadGroup,
  type UsageLimitSourceSnapshots,
} from "@deva/contracts";
import { resolveEffectivePriority, type GroupParents } from "@deva/shared/priorityQuota";
import { hubRoutes, instanceHubs } from "@deva/shared/usageLimits";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { sameData } from "./sameData.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { enabledEnvironmentIds, type EnvironmentCatalogState } from "./connections.ts";

export const quotaStatus = {
  healthy: msg("Healthy"),
  low: msg("Low quota"),
  exhausted: msg("Exhausted"),
  credits_empty: msg("No credits"),
  unknown: msg("Unknown quota"),
};
export const priorities = ["P0", "P1", "P2", "P3", "hold"] as const;
export const priorityChoices = [...priorities, null] as const;
export function priorityLabel(priority: ThreadPriority | null) {
  return priority === null ? msg("Clear priority") : priority === "hold" ? msg("Hold") : priority;
}
export function priorityFromAction(action: string) {
  return priorityChoices.find((value) => action === "priority:" + (value ?? "clear"));
}
export function badgeSource(source: ReturnType<typeof resolveEffectivePriority>["source"]) {
  switch (source) {
    case "explicit":
      return msg("Thread priority");
    case "group":
      return msg("Inherited from group");
    case "subgroup":
      return msg("Inherited from subgroup");
    case "parent":
      return msg("Inherited from parent thread");
    case "default":
      return null;
  }
}
type PriorityThread = Pick<OrchestrationV2ThreadShell, "id" | "priority" | "group" | "lineage">;
export function threadPriority(
  thread: PriorityThread,
  groups: readonly GroupPriorityEntry[],
  parents: ReadonlyMap<ThreadId, PriorityThread>,
  groupParents?: GroupParents,
) {
  const visited = new Set<ThreadId>();
  let current: PriorityThread | undefined = thread;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    const result = resolveEffectivePriority({
      threadPriority: current.priority ?? null,
      group: current.group ?? null,
      groupPriorities: groups,
      ...(groupParents ? { groupParents } : {}),
    });
    if (result.source !== "default")
      return current === thread ? result : { priority: result.priority, source: "parent" as const };
    current = current.lineage.parentThreadId
      ? parents.get(current.lineage.parentThreadId)
      : undefined;
  }
  return null;
}
export function groupPriorityInput(
  group: ThreadGroup,
  priority: ThreadPriority | null,
): PriorityQuotaSetGroupPriorityInput {
  return {
    scopeId: group.id,
    scopeKind: group.parentGroupId ? "subgroup" : "group",
    parentGroupId: group.parentGroupId ?? null,
    priority,
  };
}
export function groupPriority(
  group: ThreadGroup,
  groups: readonly GroupPriorityEntry[],
  groupParents?: GroupParents,
) {
  return resolveEffectivePriority({
    group,
    groupPriorities: groups,
    ...(groupParents ? { groupParents } : {}),
  });
}
/** Parents of every group a listed thread names, for groups nested more than one level. */
function groupParentsOf(threads: ReadonlyMap<ThreadId, PriorityThread>): GroupParents {
  const parents = new Map<string, string | null>();
  for (const thread of threads.values()) {
    if (thread.group) parents.set(thread.group.id, thread.group.parentGroupId ?? null);
  }
  return parents;
}
export function crunchSummary(snapshot: PriorityQuotaStateSnapshot) {
  if (!snapshot.crunchActive) return null;
  return {
    providers: snapshot.providers.filter((provider) => provider.crunchActive),
    allowed: snapshot.crunchPolicy.allowedPriorities.filter((priority) => priority !== "hold"),
  };
}
/**
 * The providers whose spend cap is $0 by choice: their own cap, or the cap of every pool account
 * that serves them. The server reads both cases as `credits_empty` with 0% left.
 */
export function providersWithoutCreditPlan(
  providers: ReadonlyArray<ServerProvider>,
  sources: UsageLimitSourceSnapshots,
): ReadonlySet<ProviderInstanceId> {
  return new Set(
    providers
      .filter((provider) => {
        if (provider.usageLimits?.zeroSpendCap === true) return true;
        const hubs = instanceHubs(provider, sources);
        const accounts = hubs
          .flatMap((hub) => hub.accounts)
          .filter(hubRoutes(hubs, provider.driver, null));
        return (
          accounts.length > 0 &&
          accounts.every((account) => account.usageLimits.zeroSpendCap === true)
        );
      })
      .map((provider) => provider.instanceId),
  );
}
/**
 * What the user should know about one machine's quota, or null for nothing. The Usage screen shows
 * it, and `alert` puts the badge on the Usage tab, so a badge always has a notice behind it.
 * `withoutCreditPlan` names providers whose spend cap is $0 by choice: no credits is no fault there.
 */
export function quotaNotice(
  snapshot: PriorityQuotaStateSnapshot,
  withoutCreditPlan: ReadonlySet<ProviderInstanceId>,
) {
  const crunch = crunchSummary(snapshot);
  const suggestions = snapshot.recentReroutes.filter((event) => event.status === "suggested");
  const atFault = snapshot.providers.filter(
    ({ quotaStatus, providerInstanceId }) =>
      quotaStatus === "low" ||
      quotaStatus === "exhausted" ||
      (quotaStatus === "credits_empty" && !withoutCreditPlan.has(providerInstanceId)),
  );
  if (!crunch && !atFault.length && !suggestions.length) return null;
  return {
    alert: atFault.length > 0 || suggestions.length > 0,
    lowestPct: atFault.reduce<number | null>(
      (lowest, { remainingPct }) =>
        remainingPct === null ? lowest : Math.min(lowest ?? 100, Math.round(remainingPct)),
      null,
    ),
    allowed: crunch?.allowed ?? null,
    providers: snapshot.providers.filter(
      (provider) => atFault.includes(provider) || crunch?.providers.includes(provider),
    ),
    suggestions,
  };
}
/** The Usage badge for all machines: the lowest quota left, or null `lowestPct` when none is known. */
export function quotaAlert(
  notices: Iterable<ReturnType<typeof quotaNotice>>,
): { readonly lowestPct: number | null } | null {
  let alert = false;
  let lowestPct: number | null = null;
  for (const notice of notices) {
    if (!notice?.alert) continue;
    alert = true;
    if (notice.lowestPct !== null) lowestPct = Math.min(lowestPct ?? 100, notice.lowestPct);
  }
  return alert ? { lowestPct } : null;
}
export function newReroutes(
  previous: readonly FallbackRerouteEvent[] | null,
  events: readonly FallbackRerouteEvent[],
) {
  const seen = new Map(previous?.map((event) => [event.id, event.status]));
  return events.filter(
    (event) =>
      event.status !== "dismissed" &&
      (previous !== null || event.status === "suggested") &&
      seen.get(event.id) !== event.status,
  );
}
const emptyGroups: readonly GroupPriorityEntry[] = [];
const emptyParents: ReadonlyMap<ThreadId, PriorityThread> = new Map();
export function createPriorityQuotaAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  catalog: Atom.Atom<EnvironmentCatalogState>,
  index: (id: EnvironmentId) => Atom.Atom<ReadonlyMap<ThreadId, PriorityThread>>,
) {
  const family = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:priority-quota",
    idleTtlMs: 30000,
    tag: WS_METHODS.priorityQuotaSubscribe,
  });
  const snapshotAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(get(family({ environmentId, input: {} })), () => null),
    ),
  );
  const groupsAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(snapshotAtom(id))?.groupPriorities ?? emptyGroups).pipe(
      Atom.withEquality((a, b) => sameData(a, b)),
    ),
  );
  const noParents = Atom.make(emptyParents);
  const parentsAtom = (id: EnvironmentId | null) => (id === null ? noParents : index(id));
  const noGroupParents = Atom.make<GroupParents>(new Map());
  const groupParentsFamily = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => groupParentsOf(get(index(id)))).pipe(
      Atom.withEquality((a: GroupParents, b: GroupParents) => sameData([...a], [...b])),
    ),
  );
  // Only a nested group needs the thread index, so other rows do not subscribe to it.
  const groupParentsAtom = (id: EnvironmentId | null) =>
    id === null ? noGroupParents : groupParentsFamily(id);
  return {
    snapshotAtom,
    groupsAtom,
    parentsAtom,
    groupParentsAtom,
    environmentIdsAtom: Atom.make((get) => Array.from(enabledEnvironmentIds(get(catalog)))),
    setGroupPriority: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:priority-quota:set-group",
      tag: WS_METHODS.priorityQuotaSetGroupPriority,
    }),
    applyReroute: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:priority-quota:apply",
      tag: WS_METHODS.priorityQuotaApplyReroute,
    }),
    dismissReroute: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:priority-quota:dismiss",
      tag: WS_METHODS.priorityQuotaDismissReroute,
    }),
  };
}

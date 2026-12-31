import type { ModelSelection, ProjectId, ThreadId, ThreadPriority } from "@deva/contracts";
import { isPriorityAllowedInCrunch, resolveEffectivePriority } from "@deva/shared/priorityQuota";
import * as Effect from "effect/Effect";

import * as PriorityQuotaService from "../orchestration-v2/PriorityQuotaService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as MoneyManager from "../usage/MoneyManager.ts";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";

// These reads may contact services outside the writer. Only the subsequent claim reserves a slot.
export const check = Effect.fn("BotCapacity.check")(
  function* (
    threadId: ThreadId,
    project: ProjectId,
    { instanceId, model }: ModelSelection,
    background: boolean,
  ) {
    const health = yield* QuotaHealthService.QuotaHealthService;
    const quota = yield* PriorityQuotaService.PriorityQuotaService;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const money = yield* MoneyManager.MoneyManager;
    const snapshot = yield* health.getProviderSnapshot(instanceId, model);
    if (
      !snapshot ||
      snapshot.providerInstanceId !== instanceId ||
      snapshot.quotaStatus === "unknown"
    )
      return "quota_held" as const;
    if (
      snapshot.quotaStatus === "exhausted" ||
      snapshot.quotaStatus === "credits_empty" ||
      (snapshot.totalPoolAccounts > 0 && !snapshot.healthyPoolAccounts)
    )
      return "rate_limited" as const;

    const { crunchPolicy } = yield* quota.getState();
    const ancestors = [];
    const seen = new Set<ThreadId>();
    let current = yield* projections.findThread(threadId);
    while (current) {
      if (seen.has(current.id) || seen.size >= 64) return "quota_held" as const;
      seen.add(current.id);
      ancestors.push(current);
      const parent: ThreadId | null = current.lineage.parentThreadId;
      if (!parent || current.priority) break;
      current = yield* projections.findThread(parent);
      if (!current) return "quota_held" as const;
    }
    const grouped = ancestors.some((thread) => thread.group);
    const groupPriorities = grouped ? yield* quota.listGroupPriorities() : [];
    const groupParents = new Map(
      grouped
        ? Array.from(
            yield* projections.listLiveThreadGroupTopology(),
            ([id, node]) => [id, node.parentGroupId] as const,
          )
        : [],
    );
    let priority: ThreadPriority = "P2";
    for (const thread of ancestors.reverse()) {
      priority = resolveEffectivePriority({
        threadPriority: thread.priority ?? null,
        group: thread.group ?? null,
        groupPriorities,
        groupParents,
        parentEffectivePriority: priority,
      }).priority;
    }
    if (priority === "hold") return "quota_held" as const;
    priority = background || priority === "P3" ? "P3" : "P2";
    if (
      !isPriorityAllowedInCrunch(priority, crunchPolicy, snapshot.remainingPct) ||
      (snapshot.crunchActive &&
        crunchPolicy.enabled &&
        !crunchPolicy.allowedPriorities.includes(priority))
    )
      return "quota_held" as const;
    const denied = yield* money.check(threadId, instanceId, model, "message.dispatch", false, {
      project,
    });
    return denied ? ("quota_held" as const) : undefined;
  },
  Effect.orElseSucceed(() => "quota_held" as const),
);

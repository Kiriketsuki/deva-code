import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  compareRecoveryCandidates,
  isPriorityAllowedInCrunch,
  resolveEffectivePriority,
} from "@deva/shared/priorityQuota";
import * as PriorityQuotaService from "./PriorityQuotaService.ts";
import * as QuotaRerouteService from "./QuotaRerouteService.ts";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2AppThread,
  ServerSettings as Settings,
  ThreadId,
  ThreadPriority,
} from "@deva/contracts";
import { windowFor } from "../usage/moneyLedger.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@deva/shared/observability";
import { limitRecoveryCommand, quotaObservation } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const health = yield* QuotaHealthService.QuotaHealthService;
  const quota = yield* PriorityQuotaService.PriorityQuotaService;
  const reroutes = yield* QuotaRerouteService.QuotaRerouteService;
  const due = DueHint.make();
  let nextBudgetReset = 0;
  let previous: Settings | undefined;
  yield* forkParked(Stream.runForEach(quota.streamChanges, () => due.invalidate));
  yield* forkParked(Stream.runForEach(health.streamChanges, () => due.invalidate));
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
      if (!affectsLimitRecovery(event)) return Effect.void;
      if (
        event.type === "turn-item.updated" &&
        event.payload.type === "error" &&
        event.payload.status === "failed" &&
        event.providerInstanceId
      ) {
        const failure = event.payload.failure;
        // A single model group can run out while the rest of the provider still works.
        if (failure.quotaKind === "credits_exhausted" || failure.quotaKind === "pool_saturated") {
          return health
            .recordFailureSignal(
              event.providerInstanceId,
              failure.quotaKind,
              failure.resetAt,
              failure.quotaModel,
            )
            .pipe(Effect.andThen(due.invalidate));
        }
      }
      return due.invalidate;
    }),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    // Settings edits outside Money Manager can also unblock queued work.
    if (
      nowMs >= nextBudgetReset ||
      !Equal.equals(previous?.usagePriceOverrides, preferences.usagePriceOverrides) ||
      !Equal.equals(previous?.usageModelAliases, preferences.usageModelAliases) ||
      !Equal.equals(previous?.spendBudgets, preferences.spendBudgets) ||
      !Equal.equals(previous?.providerInstances, preferences.providerInstances)
    ) {
      yield* orchestrator.resumeQueuedRuns;
    }
    previous = preferences;
    nextBudgetReset = Infinity;
    for (const budget of preferences.spendBudgets) {
      if (!budget.hard || budget.period === "session") continue;
      const { resetAt } = windowFor(budget.period, nowMs, 0, budget.timeZone);
      nextBudgetReset = Math.min(nextBudgetReset, resetAt ?? Infinity);
    }
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      includeFallbacks: true,
      includePendingResumes: true,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    const groupPriorities =
      preferences.threadGroupsEnabled && candidates.length
        ? yield* quota.listGroupPriorities()
        : [];
    const policy = preferences.quotaCrunchPolicy;
    const priorities = new Map<ThreadId, ThreadPriority>();
    // A thread's group names only its own parent. The topology names every ancestor.
    const groupParents = new Map(
      groupPriorities.length
        ? Array.from(
            yield* projections.listLiveThreadGroupTopology(),
            ([id, node]) => [id, node.parentGroupId] as const,
          )
        : [],
    );
    const rank = Effect.fn("UsageLimitRecoveryWorker.rank")(function* (
      current: OrchestrationV2AppThread,
    ) {
      const ancestors = [];
      const seen = new Set<ThreadId>();
      let cursor: OrchestrationV2AppThread | null = current;
      while (cursor && !priorities.has(cursor.id) && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        ancestors.push(cursor);
        const parentId: ThreadId | null = cursor.lineage.parentThreadId;
        cursor = parentId && !cursor.priority ? yield* projections.findThread(parentId) : null;
      }
      let priority = cursor && priorities.get(cursor.id);
      for (const ancestor of ancestors.reverse()) {
        priority = resolveEffectivePriority({
          threadPriority: ancestor.priority ?? null,
          group: ancestor.group ?? null,
          parentEffectivePriority: priority ?? null,
          groupPriorities,
          groupParents,
        }).priority;
        priorities.set(ancestor.id, priority);
      }
      return priority ?? "P2";
    });
    const ranked = [];
    for (const candidate of candidates) {
      const current = candidate.thread;
      if (
        !current ||
        !(yield* Effect.isSuccess(
          projections.botAuthority.ordinary(candidate.id, candidate.latestRunId),
        )) ||
        (!candidate.appliedRerouteId && current.modelSelection.model !== candidate.latestRunModel)
      )
        continue;
      ranked.push({
        thread: candidate,
        current,
        threadId: candidate.id,
        priority: yield* rank(current),
        waitingSinceMs: DateTime.toEpochMillis(
          candidate.latestRunCompletedAt ?? candidate.updatedAt,
        ),
      });
    }
    const resumed = new Map<string, number>();
    let acted = false;
    for (const { thread, current, priority } of ranked.sort(compareRecoveryCandidates)) {
      if (priority === "hold") continue;
      yield* Effect.gen(function* () {
        const failedMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
        const { instanceId, model } = current.modelSelection;
        const windows = yield* health.limitWindows(instanceId, model);
        const observed = quotaObservation(thread, windows, failedMs, nowMs);
        if (observed) {
          acted = true;
          yield* orchestrator.dispatch(observed);
          return;
        }
        if (!thread.fallbackHandled && thread.latestRunId) {
          const runId = thread.latestRunId;
          const credits = thread.lastErrorQuotaKind === "credits_exhausted";
          const handled = yield* Effect.gen(function* () {
            const chain = QuotaRerouteService.fallbackChain(preferences, current);
            if (chain && chain.mode !== "off") {
              return yield* reroutes.handleFailure(thread, current, preferences, chain, now);
            }
            if (credits || !thread.usageLimitResetAt) {
              yield* reroutes.requestProvider(
                current,
                runId,
                credits
                  ? `${current.providerInstanceId} has no credits left.`
                  : `${current.providerInstanceId} reported no reset time.`,
              );
              return true;
            }
            return false;
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("orchestration-v2.limit-recovery.fallback-failed", {
                threadId: thread.id,
                cause,
              }).pipe(Effect.as(credits)),
            ),
          );
          if (handled) return;
        }
        const command = limitRecoveryCommand(
          thread,
          preferences.autoResumeLimitedThreads,
          nowMs,
          preferences.snoozeLimitedThreads,
        );
        if (command === null) return;
        if (command.type === "message.dispatch") {
          const id = thread.providerInstanceId;
          const count = resumed.get(id) ?? 0;
          if (count >= policy.maxParallelResumesPerTick) {
            acted = true;
            return;
          }
          const snapshot = yield* health.getProviderSnapshot(id, current.modelSelection.model);
          if (
            snapshot?.quotaStatus === "exhausted" ||
            snapshot?.quotaStatus === "credits_empty" ||
            !isPriorityAllowedInCrunch(priority, policy, snapshot?.remainingPct ?? null)
          )
            return;
          resumed.set(id, count + 1);
        }
        acted = true;
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
          // A later reading can replace the told reset time, so this pass stores the window too.
          const limitRecovery = { ...command.limitRecovery, autoResume: true };
          const ranOut = quotaObservation({ ...thread, limitRecovery }, windows, failedMs, nowMs);
          if (ranOut) yield* orchestrator.dispatch(ranOut);
        } else {
          yield* threads.dispatch(
            thread.appliedRerouteId && command.type === "message.dispatch"
              ? { ...command, modelSelection: current.modelSelection }
              : command,
          );
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, Math.min(wakeAt ?? Infinity, nextBudgetReset), nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);

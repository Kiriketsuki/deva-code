import {
  CommandId,
  RunId,
  CoordinatorNeedsYouId,
  PriorityQuotaError,
  resolveProjectProviderInstanceEnabled,
  type FallbackRerouteEvent,
  type OrchestrationV2AppThread,
  type ProviderFallbackChain,
  type ProviderInstanceId,
  type ServerSettings,
} from "@deva/contracts";
import { resolveEffectiveEnvironmentTemplate } from "@deva/shared/environmentTemplates";
import { modelSelectionCommandType } from "@deva/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as EventSink from "./EventSink.ts";
import * as PriorityQuotaService from "./PriorityQuotaService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

type Candidate = ProjectionStore.ProjectionLimitRecoveryCandidate & {
  readonly latestRunModel: string;
};

export function fallbackChain(settings: ServerSettings, thread: OrchestrationV2AppThread) {
  const template = resolveEffectiveEnvironmentTemplate(
    settings,
    thread.projectId,
    thread.toolOverrides,
  );
  const role = thread.delegationRole ?? template.defaultRole;
  const chains = settings.providerFallbackChains;
  return (
    chains.find((chain) => chain.templateId === template.id) ??
    (role && chains.find((chain) => !chain.templateId && chain.role === role)) ??
    chains.find((chain) => !chain.templateId && (!chain.role || chain.role === "default"))
  );
}

export class QuotaRerouteService extends Context.Service<
  QuotaRerouteService,
  {
    readonly requestProvider: (
      thread: OrchestrationV2AppThread,
      runId: string,
      reason: string,
    ) => Effect.Effect<void, PriorityQuotaError>;
    readonly handleFailure: (
      candidate: Candidate,
      thread: OrchestrationV2AppThread,
      settings: ServerSettings,
      chain: ProviderFallbackChain,
      now: DateTime.Utc,
    ) => Effect.Effect<boolean, PriorityQuotaError>;
    readonly applyReroute: (id: string) => Effect.Effect<void, PriorityQuotaError>;
    readonly dismissReroute: (id: string) => Effect.Effect<void, PriorityQuotaError>;
  }
>()("deva/orchestration-v2/QuotaRerouteService") {}

const make = Effect.gen(function* () {
  const quota = yield* PriorityQuotaService.PriorityQuotaService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const health = yield* QuotaHealthService.QuotaHealthService;
  const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const serialized = lock.withPermits(1);

  const nextHop = Effect.fn("QuotaRerouteService.nextHop")(function* (
    chain: ProviderFallbackChain,
    thread: OrchestrationV2AppThread,
    settings: ServerSettings,
    failed: ProviderInstanceId,
  ) {
    const providers = yield* registry.getProviders;
    const index = chain.hops.findIndex((hop) => hop.providerInstanceId === failed);
    for (const hop of chain.hops.slice(index + 1)) {
      const id = hop.providerInstanceId;
      if (id === failed || !resolveProjectProviderInstanceEnabled(settings, thread.projectId, id))
        continue;
      const provider = providers.find((p) => p.instanceId === id);
      const model =
        hop.model ?? provider?.models.find((m) => m.isDefault)?.slug ?? provider?.models[0]?.slug;
      if (model && (yield* health.isFallbackAvailable(id, model))) {
        return { instanceId: id, model };
      }
    }
    return null;
  });

  const apply = Effect.fn("QuotaRerouteService.apply")(function* (
    event: FallbackRerouteEvent,
    actor: "user" | "agent",
  ) {
    if (event.status !== "suggested" || !event.toModel)
      return yield* new PriorityQuotaError({ operation: "invalidSuggestion" });
    yield* projections.botAuthority.ordinary(
      event.threadId,
      event.runId ? RunId.make(event.runId) : undefined,
    );
    const thread = yield* projections.getThreadShell(event.threadId);
    const switched =
      actor === "user" &&
      thread?.providerInstanceId === event.toProviderInstanceId &&
      thread.modelSelection.model === event.toModel;
    if (
      !thread ||
      thread.latestRunId !== event.runId ||
      thread.status !== "failed" ||
      thread.latestRunStopRequested ||
      thread.archivedAt ||
      thread.settledOverride === "settled" ||
      thread.pendingRuntimeRequest ||
      (!switched &&
        (thread.providerInstanceId !== event.fromProviderInstanceId ||
          thread.modelSelection.model !== event.fromModel))
    ) {
      return yield* new PriorityQuotaError({ operation: "staleSuggestion" });
    }
    const modelSelection = { instanceId: event.toProviderInstanceId, model: event.toModel };
    if (!(yield* health.isFallbackAvailable(modelSelection.instanceId, modelSelection.model))) {
      return yield* new PriorityQuotaError({ operation: "unavailableTarget" });
    }
    if (!switched) {
      // Rejected switch commands keep a receipt. A user retry needs a new command id.
      const commandId =
        actor === "user"
          ? CommandId.make(`quota-apply:${yield* random.uuidV4()}`)
          : CommandId.make(event.id);
      yield* threads
        .dispatch({
          type: modelSelectionCommandType(thread.providerInstanceId, modelSelection),
          threadId: thread.id,
          commandId,
          modelSelection,
        })
        .pipe(
          Effect.provideService(EventSink.RerouteCommit, {
            commandId,
            markApplied: quota.markRerouteApplied(event.id),
          }),
        );
    } else if (!(yield* quota.markRerouteApplied(event.id))) {
      return yield* new PriorityQuotaError({ operation: "staleSuggestion" });
    }
    const decision = yield* queues.recordDecision({
      threadId: thread.id,
      projectId: thread.projectId,
      actor,
      title: "Switch provider after a quota failure",
      chosenOption: `${modelSelection.instanceId} / ${modelSelection.model}`,
      rationale: event.reason,
      alternatives: [event.fromProviderInstanceId],
      reversible: true,
    });
    yield* quota.linkRerouteDecision(event.id, decision.id);
  }, Effect.uninterruptible);

  const requestProvider = Effect.fn("QuotaRerouteService.requestProvider")(
    function* (
      thread: Pick<OrchestrationV2AppThread, "id" | "projectId">,
      runId: string,
      reason: string,
    ) {
      yield* queues.addNeedsYou({
        id: CoordinatorNeedsYouId.make(`quota:${thread.id}:${runId}`),
        threadId: thread.id,
        projectId: thread.projectId,
        category: "other",
        title: "Choose a provider to continue",
        summary: reason,
      });
    },
    Effect.mapError((cause) => new PriorityQuotaError({ operation: "requestProvider", cause })),
  );

  const handleFailure = Effect.fn("QuotaRerouteService.handleFailure")(
    function* (
      candidate: Candidate,
      thread: OrchestrationV2AppThread,
      settings: ServerSettings,
      chain: ProviderFallbackChain,
      now: DateTime.Utc,
    ) {
      const runId = candidate.latestRunId;
      if (!runId || !(yield* Effect.isSuccess(projections.botAuthority.ordinary(thread.id, runId))))
        return false;
      const id = `quota:${thread.id}:${runId}`;
      const credits = candidate.lastErrorQuotaKind === "credits_exhausted";
      const waitMs = candidate.usageLimitResetAt
        ? Date.parse(candidate.usageLimitResetAt) - DateTime.toEpochMillis(now)
        : Infinity;
      if (chain.mode === "off" || (!credits && !(waitMs > chain.maxWaitMinutes * 60000)))
        return false;
      if (yield* quota.getRerouteEvent(id)) return credits;
      const reason = credits
        ? `${thread.providerInstanceId} has no credits left.`
        : !candidate.usageLimitResetAt
          ? `${thread.providerInstanceId} reported no reset time.`
          : `${thread.providerInstanceId} resets at ${candidate.usageLimitResetAt}, beyond the configured wait.`;
      const target = yield* nextHop(chain, thread, settings, candidate.providerInstanceId);
      if (!target) {
        yield* requestProvider(thread, runId, reason);
        return credits;
      }
      const event: FallbackRerouteEvent = {
        id,
        threadId: thread.id,
        runId,
        fromProviderInstanceId: candidate.providerInstanceId,
        fromModel: candidate.latestRunModel,
        toProviderInstanceId: target.instanceId,
        toModel: target.model,
        quotaKind: candidate.lastErrorQuotaKind ?? "quota_window_exhausted",
        mode: chain.mode,
        status: "suggested",
        reason,
        decisionId: null,
        createdAt: DateTime.formatIso(now),
      };
      if (chain.mode === "suggest") {
        yield* quota.recordRerouteEvent(event);
        return credits;
      }
      yield* quota.recordRerouteEvent(event).pipe(
        Effect.andThen(apply(event, "agent")),
        Effect.tapError(() =>
          queues.addNeedsYou({
            id: CoordinatorNeedsYouId.make(id),
            threadId: thread.id,
            projectId: thread.projectId,
            category: "other",
            title: "Review the automatic provider switch",
            summary:
              reason +
              " The switch or its decision record failed. Check the current provider before continuing.",
          }),
        ),
      );
      return true;
    },
    serialized,
    Effect.mapError((cause) => new PriorityQuotaError({ operation: "handleFailure", cause })),
  );

  return QuotaRerouteService.of({
    handleFailure,
    requestProvider,
    applyReroute: Effect.fn("QuotaRerouteService.applyReroute")(
      function* (id) {
        const event = yield* quota.getRerouteEvent(id);
        if (!event) return yield* new PriorityQuotaError({ operation: "missingSuggestion" });
        yield* apply(event, "user");
      },
      serialized,
      Effect.mapError((cause) => new PriorityQuotaError({ operation: "applyReroute", cause })),
    ),
    dismissReroute: Effect.fn("QuotaRerouteService.dismissReroute")(
      function* (id) {
        const event = yield* quota.getRerouteEvent(id);
        if (event?.status === "suggested" && event.runId) {
          const credits = event.quotaKind === "credits_exhausted";
          const thread = yield* projections.getThreadShell(event.threadId);
          // Credits and undated windows never resume alone, so a dismissal needs a follow-up.
          if (
            thread?.latestRunId === event.runId &&
            thread.status === "failed" &&
            (credits || (thread.lastErrorClass === "usage_limit" && !thread.usageLimitResetAt)) &&
            thread.providerInstanceId === event.fromProviderInstanceId &&
            thread.modelSelection.model === event.fromModel
          ) {
            // Keep the suggestion actionable if the queue cannot accept a follow-up.
            yield* requestProvider(thread, event.runId, event.reason);
          }
        }
        yield* quota.dismissRerouteEvent(id);
      },
      serialized,
      Effect.mapError((cause) => new PriorityQuotaError({ operation: "dismissReroute", cause })),
    ),
  });
});

export const layer = Layer.effect(QuotaRerouteService, make);

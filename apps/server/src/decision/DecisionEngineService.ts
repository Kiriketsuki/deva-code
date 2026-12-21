import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  DecisionEngineError,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentTemplateRole,
  type DecisionEngineTier,
  type DecisionEngineTestInput,
  type DecisionRouteAnswer,
  type DecisionRouteEvaluateInput,
  type DecisionRouteFeedbackInput,
  type DecisionEngineSettings,
} from "@deva/contracts";
import { listEnvironmentTemplates } from "@deva/shared/environmentTemplates";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DecisionLogStore from "./DecisionLogStore.ts";
import * as RouteRepository from "./RouteRepository.ts";
import * as Drivers from "./decisionDrivers.ts";
import { privacyBlockReason } from "./decisionPrivacyGuard.ts";

const MAX_PENDING_ROUTE_OPERATIONS = 8;
const isRole = Schema.is(EnvironmentTemplateRole);

function resolvePrediction(
  settings: DecisionEngineSettings,
  input: Drivers.RouteContext,
  prediction: Drivers.Prediction,
) {
  const { fits, probability, confidence, calibration, provider, role, template, thread } =
    prediction;
  const targetThreadId =
    fits && probability >= settings.scopeThreshold
      ? (input.candidateThreads.find((t) => t.threadId === thread)?.threadId ?? null)
      : null;
  const targetRole = isRole(role) ? role : null;
  const targetTemplateId =
    input.candidateTemplates.find((t) => t.templateId === template)?.templateId ?? null;
  const action = targetThreadId === null ? "new_thread" : "route_existing";
  const autoRouteEligible =
    settings.mode === "auto" &&
    input.allowAutoRoute !== false &&
    calibration !== "uncalibrated" &&
    confidence >= settings.confidenceThreshold &&
    (targetThreadId !== null ||
      (!fits && 1 - probability >= settings.scopeThreshold && targetTemplateId !== null));
  return {
    action,
    provider,
    calibration,
    confidence,
    fitsExistingThread: fits,
    fitsExistingThreadConfidence: probability,
    targetThreadId,
    targetRole,
    targetTemplateId,
    autoRouteEligible,
  } as const;
}

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  let pendingDatabaseWork = 0;
  const forkDatabaseWork = Effect.fn("DecisionEngineService.forkDatabaseWork")(function* <A, E>(
    work: Effect.Effect<A, E>,
  ) {
    if (pendingDatabaseWork >= MAX_PENDING_ROUTE_OPERATIONS) {
      return yield* new DecisionEngineError({ detail: "Routing storage is busy." });
    }
    pendingDatabaseWork++;
    const fiber = yield* Effect.forkIn(work, scope, {
      startImmediately: true,
      uninterruptible: false,
    });
    fiber.addObserver(() => {
      pendingDatabaseWork--;
    });
    return fiber;
  }, Effect.uninterruptible);
  // The timeout parent awaits its children on exit. Only join the service-owned SQL fiber.
  const readForRoute = <A, E>(read: Effect.Effect<A, E>) =>
    forkDatabaseWork(read).pipe(Effect.flatMap(Fiber.join));
  const random = yield* SecureRandom.SecureRandom;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const log = yield* DecisionLogStore.DecisionLogStore;
  const repositories = yield* RouteRepository.RouteRepository;
  const predict = yield* Drivers.make;
  const cooldowns = yield* Ref.make<Partial<Record<DecisionEngineTier, number>>>({});
  const readSettings = settingsService.getSettings.pipe(
    Effect.tapError((error) => Effect.logWarning("Could not read routing settings", error._tag)),
    Effect.mapError(() => new DecisionEngineError({ detail: "Could not read routing settings." })),
  );
  const cool = Effect.fn("DecisionEngineService.cool")(function* (
    tier: DecisionEngineTier,
    seconds: number,
  ) {
    const until = (yield* Clock.currentTimeMillis) + seconds * 1000;
    yield* Ref.update(cooldowns, (current) => ({ ...current, [tier]: until }));
  });

  const inserts = new Map<string, Fiber.Fiber<void>>();
  const evaluateRoute = Effect.fn("DecisionEngineService.evaluateRoute")(function* (
    input: DecisionRouteEvaluateInput,
  ) {
    const start = yield* Clock.currentTimeMillis;
    const decisionId = yield* random.uuidV4();
    let privacyReason: string | null = null;
    const failOpen = (timedOut = false): DecisionRouteAnswer => ({
      decisionId,
      action: "none",
      tier: "fail_open",
      provider: "fail-open",
      calibration: "uncalibrated",
      autoRouteEligible: false,
      fitsExistingThread: false,
      fitsExistingThreadConfidence: 0,
      confidence: 0,
      targetThreadId: null,
      targetRole: null,
      targetTemplateId: null,
      privacyDowngraded: privacyReason !== null,
      privacyReason,
      timedOut,
      latencyMs: 0,
    });
    const initialBudget = DEFAULT_SERVER_SETTINGS.decisionEngine.timeoutMs;
    const settings = yield* readForRoute(readSettings).pipe(
      Effect.orElseSucceed(() => null),
      Effect.timeoutOrElse({
        duration: Duration.millis(initialBudget),
        orElse: () => Effect.undefined,
      }),
    );
    if (settings === undefined) return { ...failOpen(true), latencyMs: initialBudget };
    if (!settings || settings.decisionEngine.mode === "off") return failOpen();
    const config = settings.decisionEngine;
    const remaining = config.timeoutMs - ((yield* Clock.currentTimeMillis) - start);
    if (remaining <= 0) return { ...failOpen(true), latencyMs: config.timeoutMs };
    let activeTier: DecisionEngineTier | undefined;
    const { projectId: suppliedProject, ...source } = input;
    let projectId = input.sourceThreadId ? undefined : suppliedProject;
    const cascade = Effect.gen(function* () {
      if (input.sourceThreadId) {
        projectId = yield* readForRoute(projections.getRouteProjectId(input.sourceThreadId));
      }
      const mismatch = suppliedProject !== undefined && projectId !== suppliedProject;
      const candidateThreads =
        !projectId || input.candidateThreads?.length === 0
          ? []
          : yield* readForRoute(
              projections.listRouteCandidates(
                projectId,
                input.sourceThreadId,
                input.candidateThreads?.map((t) => t.threadId),
              ),
            );
      const requested =
        input.candidateTemplates && new Set(input.candidateTemplates.map((t) => t.templateId));
      const candidateTemplates = listEnvironmentTemplates(settings)
        .filter((t) => !requested || requested.has(t.id))
        .map(({ id, name, description }) => ({
          templateId: id,
          name,
          description,
        }));
      const repository = projectId ? yield* readForRoute(repositories.get(projectId)) : undefined;
      const context = {
        ...source,
        ...(projectId ? { projectId } : {}),
        repo: repository?.nameWithOwner,
        candidateThreads,
        candidateTemplates: candidateTemplates.slice(0, 100),
      };
      for (const tier of new Set(config.cascadeOrder)) {
        if (!Drivers.configured(tier, config)) continue;
        if (((yield* Ref.get(cooldowns))[tier] ?? 0) > (yield* Clock.currentTimeMillis)) continue;
        // Report a downgrade only when the guard skipped a usable Tier 1.
        if (tier === "dekide") {
          privacyReason = privacyBlockReason(config, mismatch ? "unknown" : repository?.visibility);
          if (privacyReason) continue;
        }
        activeTier = tier;
        const prediction = yield* Effect.acquireUseRelease(
          Effect.forkIn(predict(tier, settings, context), scope, {
            startImmediately: true,
            uninterruptible: false,
          }),
          Fiber.join,
          (fiber) => Effect.sync(() => fiber.interruptUnsafe()),
        ).pipe(
          Effect.tapError(() => cool(tier, config.cooldownSeconds)),
          Effect.orElseSucceed(() => undefined),
        );
        activeTier = undefined;
        if (prediction)
          return { ...failOpen(), tier, ...resolvePrediction(config, context, prediction) };
      }
      return failOpen();
    });
    const answer = yield* cascade.pipe(
      Effect.orElseSucceed(() => failOpen()),
      Effect.timeoutOrElse({
        duration: Duration.millis(remaining),
        orElse: () =>
          (activeTier ? cool(activeTier, config.cooldownSeconds) : Effect.void).pipe(
            Effect.as(failOpen(true)),
          ),
      }),
    );
    const result = { ...answer, latencyMs: (yield* Clock.currentTimeMillis) - start };
    const insert = yield* forkDatabaseWork(
      log.insert(projectId ? { ...source, projectId } : source, result).pipe(Effect.ignore),
    ).pipe(Effect.orElseSucceed(() => undefined));
    if (!insert) return { ...failOpen(), latencyMs: result.latencyMs };
    inserts.set(decisionId, insert);
    insert.addObserver(() => inserts.delete(decisionId));
    return result;
  });

  const recordFeedback = Effect.fn("DecisionEngineService.recordFeedback")(function* (
    input: DecisionRouteFeedbackInput,
  ) {
    const pending = inserts.get(input.decisionId);
    if (pending) yield* Fiber.await(pending);
    return yield* log.feedback(input);
  });
  const listRecentLogs = Effect.fn("DecisionEngineService.listRecentLogs")(function* (
    limit?: number,
  ) {
    return yield* log.recent(limit ?? 20);
  });
  const getStatus = Effect.fn("DecisionEngineService.getStatus")(function* () {
    const { decisionEngine: config } = yield* readSettings;
    const now = yield* Clock.currentTimeMillis;
    const until = yield* Ref.get(cooldowns);
    return {
      mode: config.mode,
      tiers: config.cascadeOrder.map((tier) => ({
        tier,
        configured: Drivers.configured(tier, config),
        cooldownRemainingMs: Math.max(0, (until[tier] ?? 0) - now),
      })),
      stats: yield* log.stats(),
    };
  });
  const testConnection = Effect.fn("DecisionEngineService.testConnection")(function* ({
    tier,
  }: DecisionEngineTestInput) {
    const settings = yield* readSettings;
    const config = settings.decisionEngine;
    const start = yield* Clock.currentTimeMillis;
    if (!Drivers.configured(tier, config))
      return { tier, ok: false, message: "Tier is not configured.", latencyMs: 0 };
    // Use synthetic data only, even on the free tier.
    const ok =
      tier === "deterministic" ||
      (yield* predict(tier, settings, {
        prompt: "Write a unit test.",
        candidateThreads: [],
        candidateTemplates: [{ templateId: "coder", name: "Coder" }],
      }).pipe(Effect.timeout(Duration.millis(config.timeoutMs)), Effect.isSuccess));
    if (ok) yield* Ref.update(cooldowns, (current) => ({ ...current, [tier]: 0 }));
    else yield* cool(tier, config.cooldownSeconds);
    return {
      tier,
      ok,
      message: ok ? "Connection succeeded." : "Connection failed.",
      latencyMs: (yield* Clock.currentTimeMillis) - start,
    };
  });
  return { evaluateRoute, recordFeedback, listRecentLogs, getStatus, testConnection };
});

export class DecisionEngineService extends Context.Service<
  DecisionEngineService,
  Effect.Success<typeof make>
>()("deva/decision/DecisionEngineService") {}
export const layer = Layer.effect(DecisionEngineService, make).pipe(
  Layer.provide(DecisionLogStore.layer),
);

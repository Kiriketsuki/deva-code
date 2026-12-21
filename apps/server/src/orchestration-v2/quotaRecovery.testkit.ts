import {
  ProviderInstanceId,
  ProviderDriverKind,
  ThreadId,
  RunId,
  TurnItemId,
  type ServerProvider,
  type ProviderFallbackMode,
  type ThreadPriority,
} from "@deva/contracts";
import { makeProviderFailure } from "@deva/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import {
  makeThread,
  makeRun,
  threadCreatedEvent,
  runEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as PriorityQuotaService from "./PriorityQuotaService.ts";
import * as QuotaRerouteService from "./QuotaRerouteService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";

const makeWorkerLayer = (health: typeof QuotaHealthService.layer) =>
  UsageLimitRecoveryWorker.layer.pipe(
    Layer.provideMerge(QuotaRerouteService.layer),
    Layer.provideMerge(Layer.merge(CoordinatorQueueService.layer, PriorityQuotaService.layer)),
    Layer.provideMerge(health),
  );
export const workerLayer = makeWorkerLayer(QuotaHealthService.layer);

export const source = ProviderInstanceId.make("codex");
export const target = ProviderInstanceId.make("fallback");
const blocked = ProviderInstanceId.make("blocked");
const driver = ProviderDriverKind.make("codex");
const checkedAt = "2026-10-19T12:00:00.000Z";
export const provider = (instanceId: ProviderInstanceId, usedPercent: number): ServerProvider => ({
  driver,
  instanceId,
  enabled: true,
  installed: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated" },
  checkedAt,
  models: [
    {
      slug: instanceId === target ? "other-model" : "gpt-5.4",
      name: "GPT",
      isCustom: false,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt,
    windows: [{ id: "primary", label: "session", kind: "session", usedPercent }],
  },
});

export function quotaTest(
  mode: ProviderFallbackMode = "auto",
  noTarget = false,
  failSwitch = false,
) {
  const providers: ServerProvider[] = [
    provider(source, 90),
    provider(blocked, 100),
    provider(target, noTarget ? 100 : 10),
    {
      ...provider(ProviderInstanceId.make("antigravity"), 100),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt,
        windows: [
          { id: "gemini-primary", label: "Gemini", kind: "session", usedPercent: 80 },
          { id: "3p-primary", label: "3p", kind: "session", usedPercent: 100 },
        ],
      },
    },
  ];
  const sweeps = new Map<string, Effect.Effect<void>>();
  const adapters = ProviderAdapterRegistry.layerFromAdapters(
    providers.map(({ instanceId }) =>
      McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId,
        driver,
        model: instanceId === target ? "other-model" : "gpt-5.4",
        cwd: process.cwd(),
        capabilities: CodexProviderCapabilities,
        turns: [],
      }),
    ),
  );
  const changed = Deferred.makeUnsafe<void>();
  const consumed = Deferred.makeUnsafe<void>();
  const recorded = Deferred.makeUnsafe<void>();
  const registry = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.gen(function* () {
      const real = yield* ProviderRegistry.ProviderRegistry;
      return ProviderRegistry.ProviderRegistry.of({
        ...real,
        streamChanges: Stream.fromEffect(Deferred.await(changed).pipe(Effect.as(providers))),
      });
    }),
  ).pipe(Layer.provide(ProviderRegistryMock.layer(providers)));
  const observedHealth = Layer.effect(
    QuotaHealthService.QuotaHealthService,
    Effect.gen(function* () {
      const real = yield* QuotaHealthService.QuotaHealthService;
      return QuotaHealthService.QuotaHealthService.of({
        ...real,
        recordFailureSignal: (...args) =>
          real
            .recordFailureSignal(...args)
            .pipe(Effect.tap(() => Deferred.succeed(recorded, undefined))),
        streamChanges: real.streamChanges.pipe(
          Stream.flatMap(() =>
            Stream.concat(
              Stream.make(undefined),
              Stream.drain(Stream.fromEffect(Deferred.succeed(consumed, undefined))),
            ),
          ),
        ),
      });
    }),
  ).pipe(Layer.provide(QuotaHealthService.layer));
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    name: "quota-scheduler",
    providerRegistry: registry,
    adapterRegistry: failSwitch
      ? Layer.effect(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          Effect.gen(function* () {
            const real = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
            let reject = true;
            return ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
              ...real,
              get: (instanceId) => {
                if (reject && instanceId === target) {
                  reject = false;
                  return Effect.fail(
                    new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                  );
                }
                return real.get(instanceId);
              },
            });
          }),
        ).pipe(Layer.provide(adapters))
      : adapters,
    settings: {
      autoResumeLimitedThreads: true,
      threadGroupsEnabled: true,
      providerInstances: {
        [target]: { driver, enabled: true },
        [blocked]: { driver, enabled: true },
      },
      providerFallbackChains: [
        {
          id: "default",
          label: "Default",
          mode,
          maxWaitMinutes: 30,
          hops: [
            { providerInstanceId: source },
            { providerInstanceId: blocked },
            { providerInstanceId: target },
          ],
        },
        {
          id: "role",
          label: "Role",
          role: "review",
          mode: "suggest",
          maxWaitMinutes: 30,
          hops: [{ providerInstanceId: target }],
        },
        {
          id: "template",
          label: "Template",
          templateId: "coder",
          mode: "auto",
          maxWaitMinutes: 30,
          hops: [{ providerInstanceId: target }],
        },
      ],
    },
  });
  const layer = OrchestratorMcpService.layer.pipe(
    Layer.provideMerge(makeWorkerLayer(observedHealth)),
    Layer.provide(
      Layer.succeed(Scheduler.Scheduler, {
        register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
          Effect.gen(function* () {
            const context = yield* Effect.context<R>();
            sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
          }),
      }),
    ),
    Layer.provideMerge(base),
  );
  const publishHealth = Deferred.succeed(changed, undefined).pipe(
    Effect.andThen(Deferred.await(consumed)),
  );
  return {
    layer,
    providers,
    publishHealth,
    signalRecorded: Deferred.await(recorded),
    sweep: Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
  };
}

export const seedFailure = Effect.fn("test.seedFailure")(function* (
  name: string,
  priority: ThreadPriority | null,
  failure: "credits" | "long" | "due" | "unknown" | "pool",
  ageMinutes = 5,
  overrides: Parameters<typeof makeThread>[2] = {},
) {
  const sink = yield* EventSink.EventSinkV2;
  const threadId = ThreadId.make(name);
  const runId = RunId.make("run-" + name);
  const now = yield* DateTime.now;
  const failed = DateTime.subtract(now, { minutes: ageMinutes });
  const resetAt =
    failure === "due"
      ? DateTime.formatIso(now)
      : failure === "long"
        ? DateTime.formatIso(DateTime.add(now, { hours: 1 }))
        : undefined;
  const thread = makeThread(threadId, failed, {
    ...overrides,
    priority,
    ...(failure === "due" && resetAt
      ? { limitRecovery: { runId, resetAt, autoResume: true } }
      : {}),
  });
  const run = makeRun(threadId, runId, failed, {
    status: "failed",
    completedAt: failed,
    modelSelection: thread.modelSelection,
  });
  yield* sink.write({
    events: [
      threadCreatedEvent(name + "-thread", thread),
      runEvent(name + "-run", "run.created", run),
      {
        ...(failure === "pool" ? { providerInstanceId: source } : {}),
        ...turnItemUpdatedEvent(name + "-failure", {
          id: TurnItemId.make("error-" + name),
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "failed",
          title: null,
          startedAt: failed,
          completedAt: failed,
          updatedAt: failed,
          type: "error",
          failure:
            failure === "pool"
              ? makeProviderFailure({
                  class: "usage_limit",
                  message:
                    "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down",
                })
              : {
                  class: "usage_limit",
                  message: "Usage limit",
                  code: null,
                  retryable: null,
                  quotaKind: failure === "credits" ? "credits_exhausted" : "quota_window_exhausted",
                  ...(resetAt ? { resetAt } : {}),
                },
        }),
      },
    ],
  });
  return threadId;
});

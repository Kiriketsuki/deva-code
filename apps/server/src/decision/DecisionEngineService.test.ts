import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_SERVER_SETTINGS,
  DecisionEngineSettings,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type DecisionEngineSettingsPatch,
} from "@deva/contracts";
import * as Operations from "@deva/provider-core/server/textGenerationOperations";
import * as SecretResolver from "@deva/secret-provider-core/server/SecretResolver";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as RoutingHandlers from "../mcp/toolkits/routing/handlers.ts";
import { RoutingToolkit } from "../mcp/toolkits/routing/tools.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  SECRET_REDACTED,
  mapSettingsSecrets,
  withoutRedirectedSecrets,
} from "../settingsSecrets.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as RouteRepository from "./RouteRepository.ts";
import * as Engine from "./DecisionEngineService.ts";

const decodeSettings = Schema.decodeSync(DecisionEngineSettings);
const threadId = ThreadId.make("thread-one");
const input = {
  prompt: "fix login",
  candidateThreads: [{ threadId, title: "Login" }],
  projectId: ProjectId.make("project"),
} as const;
const rules = [
  {
    id: "fix",
    matchType: "prefix",
    pattern: "fix",
    targetRole: "implementation",
    targetTemplateId: "coder",
  },
] as const;
const selection = {
  fits_existing_thread: true,
  target_thread: "0",
  target_role: "implementation",
  target_template: "2",
};
const native = (noul = 0.97, template = "2") =>
  Response.json({
    answers: {
      fits_existing_thread: { noul },
      target_thread: { choice: "0", probabilities: { "0": 0.94 } },
      target_role: { choice: "implementation", confidence: 0.95 },
      target_template: { choice: template, confidence: 0.96 },
    },
  });
const slow = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.sleep("5 seconds").pipe(Effect.andThen(effect), Effect.uninterruptible);
const makeLayer = (
  patch: DecisionEngineSettingsPatch = {},
  stall?: "settings" | "candidates" | "provider" | Deferred.Deferred<void>,
  generated = selection,
) =>
  Engine.layer.pipe(
    Layer.updateService(ServerSettings.ServerSettingsService, (service) => ({
      ...service,
      getSettings: stall === "settings" ? slow(service.getSettings) : service.getSettings,
    })),
    Layer.updateService(ProjectionStore.ProjectionStoreV2, (service) => ({
      ...service,
      listRouteCandidates: (...args) =>
        stall === "candidates"
          ? slow(service.listRouteCandidates(...args))
          : service.listRouteCandidates(...args),
    })),
    Layer.updateService(Digest.Digest, (service) => ({
      ...service,
      digestHex: (...args) =>
        typeof stall === "object"
          ? Deferred.await(stall).pipe(
              Effect.uninterruptible,
              Effect.andThen(service.digestHex(...args)),
            )
          : service.digestHex(...args),
    })),
    Layer.provideMerge(
      Layer.mergeAll(
        ServerSettings.layerTest({
          environmentTemplates: {
            other: {
              ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
              id: "other",
              name: "Custom",
              builtIn: false,
            },
          },
          decisionEngine: decodeSettings({
            mode: "auto",
            dekideApiKey: "test-native",
            localModel: "small",
            localApiKey: "test-local",
            deterministicRules: rules,
            ...patch,
          }),
        }),
        ProjectionStore.layer,
        Layer.effectDiscard(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`INSERT INTO orchestration_v2_projection_threads
            (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
            VALUES (${threadId},'project','Login','codex','full-access','default','2025-01-01','2025-01-01','{}')`;
          }),
        ),
        Layer.succeed(RouteRepository.RouteRepository, {
          get: (id) =>
            Effect.succeed(
              id === "unknown"
                ? undefined
                : {
                    nameWithOwner: id === "acme" ? "acme/app" : "other/repo",
                    visibility: id === "private" ? ("private" as const) : ("public" as const),
                  },
            ),
        }),
        Layer.succeed(
          TextGeneration.TextGeneration,
          Operations.fromRunner("test", (request) =>
            stall === "provider"
              ? Effect.never.pipe(Effect.ensuring(slow(Effect.void)))
              : Operations.decodeJsonReply(request, "test", JSON.stringify(generated)),
          ),
        ),
        SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
        FetchHttpClient.layer,
      ),
    ),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );
const run = (patch: DecisionEngineSettingsPatch, upstream: typeof fetch) =>
  Engine.DecisionEngineService.pipe(
    Effect.flatMap((engine) => engine.evaluateRoute(input)),
    Effect.provide(makeLayer(patch)),
    Effect.provideService(FetchHttpClient.Fetch, upstream),
  );

it("decodes defaults and retains both secret slots across sparse settings patches", () => {
  const defaults = decodeSettings({});
  expect(defaults.mode).toBe("off");
  expect(defaults.cascadeOrder).toEqual(["dekide", "localLlm", "textGeneration", "deterministic"]);
  const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    decisionEngine: { localApiKey: "a", dekideApiKey: "b" },
  });
  const wire = mapSettingsSecrets(saved, (secret) => ({ ...secret, redacted: true }));
  const masked = { localApiKey: SECRET_REDACTED, dekideApiKey: SECRET_REDACTED };
  expect(wire.decisionEngine).toMatchObject(masked);
  const next = applyServerSettingsPatch(wire, { decisionEngine: { mode: "auto" } });
  expect(withoutRedirectedSecrets(saved, next).decisionEngine).toMatchObject({
    ...masked,
    mode: "auto",
  });
  expect(
    withoutRedirectedSecrets(
      saved,
      applyServerSettingsPatch(next, {
        decisionEngine: { dekideProvider: "typesafe", localEndpointUrl: "https://other.test" },
      }),
    ).decisionEngine,
  ).toMatchObject({ localApiKey: "", dekideApiKey: "" });
});

it.effect("batches Gemini choices, gates automatic routing and falls back on weak scope", () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(native())
    .mockResolvedValueOnce(native(0.11))
    .mockResolvedValueOnce(native(0.61))
    .mockResolvedValueOnce(native())
    .mockResolvedValueOnce(native());
  return Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    expect(yield* engine.evaluateRoute(input)).toMatchObject({
      tier: "dekide",
      calibration: "native",
      action: "route_existing",
      targetThreadId: threadId,
      autoRouteEligible: true,
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toContain("generativelanguage.googleapis.com/v1beta/decisions");
    expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("test-native");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "gemini-decision-1",
      questions: {
        fits_existing_thread: { type: "noul" },
        target_thread: { type: "choice" },
        target_role: { type: "choice" },
        target_template: { type: "choice" },
      },
    });
    for (const fitsExistingThread of [false, true]) {
      expect(yield* engine.evaluateRoute(input)).toMatchObject({
        fitsExistingThread,
        action: "new_thread",
        targetThreadId: null,
        targetRole: "implementation",
        targetTemplateId: "coder",
      });
    }
    expect(
      (yield* engine.evaluateRoute({ ...input, allowAutoRoute: false })).autoRouteEligible,
    ).toBe(false);
    expect((yield* engine.evaluateRoute({ ...input, candidateThreads: [] })).action).toBe(
      "new_thread",
    );
  }).pipe(Effect.provide(makeLayer()), Effect.provideService(FetchHttpClient.Fetch, fetch));
});

it.effect(
  "skips free Gemini for private or unknown projects and permits paid Gemini and TypeSafe",
  () =>
    Effect.gen(function* () {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => native());
      const spoofed = { ...input, repoVisibility: "public", repo: "forged/repository" };
      const evaluate = (
        patch: DecisionEngineSettingsPatch,
        repoVisibility: "private" | "unknown",
      ) =>
        Engine.DecisionEngineService.pipe(
          Effect.flatMap((engine) =>
            engine.evaluateRoute({
              ...spoofed,
              projectId: ProjectId.make(repoVisibility),
            }),
          ),
          Effect.provide(makeLayer({ cascadeOrder: ["dekide", "textGeneration"], ...patch })),
          Effect.provideService(FetchHttpClient.Fetch, fetch),
        );
      for (const visibility of ["private", "unknown"] as const) {
        expect(yield* evaluate({}, visibility)).toMatchObject({
          tier: "textGeneration",
          privacyDowngraded: true,
          calibration: "uncalibrated",
          autoRouteEligible: false,
        });
      }
      expect(yield* evaluate({ dekideApiKey: "" }, "private")).toMatchObject({
        tier: "textGeneration",
        privacyDowngraded: false,
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(yield* evaluate({ dekidePaidTier: true }, "private")).toMatchObject({
        provider: "gemini",
        privacyDowngraded: false,
      });
      expect(yield* evaluate({ dekideProvider: "typesafe" }, "unknown")).toMatchObject({
        provider: "typesafe",
        calibration: "native",
      });
      const [url, init] = fetch.mock.calls[1]!;
      expect(String(url)).toBe("https://api.typesafe.ai/v1/systemone");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-native");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        model: "jev-latest",
        state: expect.any(String),
      });
    }),
);

it.effect.each(["dekide", "localLlm", "textGeneration"] as const)(
  "distinguishes a custom template named other from rejection on %s",
  (tier) =>
    Effect.gen(function* () {
      for (const choice of ["other", "0"]) {
        const reply = { ...selection, fits_existing_thread: false, target_template: choice };
        const fetch = vi.fn<typeof globalThis.fetch>(async () =>
          tier === "dekide"
            ? native(0.01, choice)
            : Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
        );
        const result = yield* Engine.DecisionEngineService.pipe(
          Effect.flatMap((engine) =>
            engine.evaluateRoute({
              ...input,
              candidateTemplates: [{ templateId: "other", name: "Custom" }],
            }),
          ),
          Effect.provide(makeLayer({ cascadeOrder: [tier] }, undefined, reply)),
          Effect.provideService(FetchHttpClient.Fetch, fetch),
        );
        expect(result.tier).toBe(tier);
        expect(result.targetTemplateId).toBe(choice === "other" ? null : "other");
        if (choice === "other") expect(result.autoRouteEligible).toBe(false);
        if (tier === "dekide") {
          expect(
            JSON.parse(String(fetch.mock.calls[0]![1]?.body)).questions.target_template.criteria,
          ).toEqual({ "0": expect.stringContaining("Custom"), other: "No suitable match" });
        } else if (tier === "localLlm") {
          expect(
            JSON.parse(String(fetch.mock.calls[0]![1]?.body)).response_format.json_schema.schema
              .properties.target_template.enum,
          ).toEqual(["0", "other"]);
        }
      }
    }),
);

it.effect("requires a validated template for an automatic new thread", () =>
  Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    expect(yield* engine.evaluateRoute({ ...input, candidateTemplates: [] })).toMatchObject({
      action: "new_thread",
      targetRole: "implementation",
      targetTemplateId: null,
      autoRouteEligible: false,
    });
  }).pipe(
    Effect.provide(makeLayer()),
    Effect.provideService(FetchHttpClient.Fetch, async () => native(0.1)),
  ),
);

it.effect.each(["dekide", "localLlm"] as const)(
  "requires the negative scope threshold before automatically creating a thread with %s",
  (tier) =>
    Effect.gen(function* () {
      const content = JSON.stringify({ ...selection, fits_existing_thread: false });
      const tokens = content.split(/(false|implementation|2)/).map((token) => ({
        token,
        logprob: Math.log(token === "false" ? 0.85 : 0.98),
      }));
      const upstream = async () =>
        tier === "dekide"
          ? native(0.15)
          : Response.json({ choices: [{ message: { content }, logprobs: { content: tokens } }] });
      for (const scopeThreshold of [0.95, 0.85]) {
        const answer = yield* run(
          { cascadeOrder: [tier], scopeThreshold, confidenceThreshold: 0.8 },
          upstream,
        );
        expect(answer.confidence).toBeCloseTo(0.85);
        expect(answer).toMatchObject({
          action: "new_thread",
          calibration: tier === "dekide" ? "native" : "logprobs",
          targetTemplateId: "coder",
          autoRouteEligible: scopeThreshold === 0.85,
        });
      }
    }),
);

it.effect("uses logprobs only for corresponding JSON values", () =>
  Effect.gen(function* () {
    const content = JSON.stringify(selection);
    const tokens = content
      .split(/(true|0)/)
      .map((token) => ({ token, logprob: Math.log(token === "0" ? 0.91 : 0.98) }));
    for (const calibrated of [true, false]) {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({
          choices: [{ message: { content }, logprobs: calibrated ? { content: tokens } : null }],
        }),
      );
      const answer = yield* run({ cascadeOrder: ["localLlm"] }, fetch);
      expect(answer).toMatchObject({
        tier: "localLlm",
        calibration: calibrated ? "logprobs" : "uncalibrated",
        autoRouteEligible: calibrated,
      });
      if (calibrated) expect(answer.confidence).toBeCloseTo(0.91);
      expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toMatchObject({
        response_format: { json_schema: { strict: true } },
        logprobs: true,
        top_logprobs: 5,
      });
    }
  }),
);

it.effect("keeps suggestions manual, checks a saved connection, and skips disabled routing", () =>
  Effect.gen(function* () {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => native());
    expect(yield* run({ mode: "off" }, fetch)).toMatchObject({
      action: "none",
      autoRouteEligible: false,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(yield* run({ mode: "suggest" }, fetch)).toMatchObject({
      action: "route_existing",
      autoRouteEligible: false,
    });
    expect(
      yield* Engine.DecisionEngineService.pipe(
        Effect.flatMap((engine) => engine.testConnection({ tier: "dekide" })),
        Effect.provide(makeLayer()),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      ),
    ).toMatchObject({ ok: true, tier: "dekide" });
  }),
);

it.effect("matches tag, keyword and repository rules, otherwise returns none", () =>
  Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    for (const extra of [
      { prompt: "please #review" },
      { prompt: "write tests" },
      { projectId: ProjectId.make("acme") },
    ]) {
      expect(yield* engine.evaluateRoute({ ...input, ...extra })).toMatchObject({
        tier: "deterministic",
        targetRole: "review",
        autoRouteEligible: false,
      });
    }
    expect(yield* engine.evaluateRoute(input)).toMatchObject({ action: "none", tier: "fail_open" });
  }).pipe(
    Effect.provide(
      makeLayer({
        cascadeOrder: ["deterministic"],
        deterministicRules: [
          { id: "1", matchType: "tag", pattern: "review", targetRole: "review" },
          { id: "2", matchType: "keyword", pattern: "tests", targetRole: "review" },
          { id: "3", matchType: "repo", pattern: "acme/app", targetRole: "review" },
        ],
      }),
    ),
  ),
);

it.effect("opens a circuit after a 429 and retries at expiry", () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(native());
  return Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    expect(yield* engine.evaluateRoute(input)).toMatchObject({
      tier: "deterministic",
      autoRouteEligible: false,
      targetRole: "implementation",
    });
    expect((yield* engine.getStatus()).tiers[0]?.cooldownRemainingMs).toBe(60000);
    expect(yield* engine.evaluateRoute(input)).toMatchObject({
      tier: "deterministic",
      latencyMs: 0,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    yield* TestClock.adjust("61 seconds");
    expect((yield* engine.evaluateRoute(input)).tier).toBe("dekide");
    expect(fetch).toHaveBeenCalledTimes(2);
  }).pipe(
    Effect.provide(makeLayer({ cascadeOrder: ["dekide", "deterministic"] })),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
  );
});

it.effect("loads only the 20 newest active project threads and keeps empty overrides", () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => native());
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<24)
    INSERT INTO orchestration_v2_projection_threads
    (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, archived_at, deleted_at, payload_json)
    SELECT 't'||i, CASE WHEN i=24 THEN 'other' ELSE 'project' END, 'Thread '||i,
       'codex','full-access','default','2026-01-01',printf('2026-01-%02d',i),
       CASE WHEN i=23 THEN '2026-01-24' END, CASE WHEN i=22 THEN '2026-01-24' END, '{}'
    FROM n`;
    const engine = yield* Engine.DecisionEngineService;
    const request = {
      projectId: ProjectId.make("project"),
      prompt: "test",
    } as const;
    expect(yield* engine.evaluateRoute(request)).toMatchObject({ targetThreadId: "t21" });
    const questions = JSON.parse(String(fetch.mock.calls[0]![1]?.body)).questions;
    expect(Object.keys(questions.target_thread.criteria)).toHaveLength(21);
    expect(questions.target_thread.criteria).toMatchObject({
      "0": "Thread 21",
      "19": "Thread 2",
      other: "No suitable match",
    });
    expect(questions.target_template.criteria).toMatchObject({
      "2": expect.stringContaining("Coder"),
      other: "No suitable match",
    });
    expect(yield* engine.evaluateRoute({ ...request, candidateThreads: [] })).toMatchObject({
      action: "new_thread",
      targetThreadId: null,
    });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).questions).not.toHaveProperty(
      "target_thread",
    );
    const supplied = {
      ...request,
      sourceThreadId: ThreadId.make("t21"),
      candidateThreads: ["t24", "t23", "t22", "t21", "t1"].map((id) => ({
        threadId: ThreadId.make(id),
        title: "spoof",
      })),
      candidateTemplates: [{ templateId: "fake", name: "fake" }],
    };
    expect(yield* engine.evaluateRoute(supplied)).toMatchObject({
      targetThreadId: "t1",
      targetTemplateId: null,
    });
    const filtered = JSON.parse(String(fetch.mock.calls[2]![1]?.body)).questions;
    expect(filtered.target_thread.criteria).toEqual({
      "0": "Thread 1",
      other: "No suitable match",
    });
    expect(filtered).not.toHaveProperty("target_template");
    expect(
      yield* engine.evaluateRoute({ prompt: "test", candidateThreads: supplied.candidateThreads }),
    ).toMatchObject({ targetThreadId: null });
  }).pipe(
    Effect.provide(makeLayer({ dekidePaidTier: true })),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
  );
});

it.effect("falls through an unavailable local endpoint and skips it during cooldown", () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("offline"));
  return Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    for (let i = 0; i < 2; i++)
      expect(
        yield* engine.evaluateRoute({ ...input, projectId: ProjectId.make("private") }),
      ).toMatchObject({
        tier: "textGeneration",
        privacyDowngraded: true,
        autoRouteEligible: false,
      });
    expect(fetch).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(makeLayer()), Effect.provideService(FetchHttpClient.Fetch, fetch));
});

it.effect.each(["settings", "candidates"] as const)(
  "returns by the deadline during an uninterruptible %s operation",
  (stall) =>
    Effect.gen(function* () {
      const engine = yield* Engine.DecisionEngineService;
      const fiber = yield* engine.evaluateRoute(input).pipe(Effect.forkChild);
      yield* TestClock.adjust("1200 millis");
      const atDeadline = fiber.pollUnsafe();
      yield* TestClock.adjust("5 seconds");
      expect(atDeadline).toBeDefined();
      expect(yield* Fiber.join(fiber)).toMatchObject({ timedOut: true, latencyMs: 1200 });
    }).pipe(Effect.provide(makeLayer({ cascadeOrder: ["deterministic"] }, stall))),
);

it.effect("returns a prediction by the deadline and keeps feedback before a slow insert", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const engine = yield* Engine.DecisionEngineService;
      const route = yield* engine
        .evaluateRoute({ ...input, candidateThreads: [] })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("1200 millis");
      const atDeadline = route.pollUnsafe();
      const feedback = yield* Fiber.join(route).pipe(
        Effect.flatMap(({ decisionId }) =>
          engine.recordFeedback({ decisionId, outcome: "accepted" }),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 millis");
      yield* Deferred.succeed(gate, undefined);
      expect(atDeadline).toBeDefined();
      expect(yield* Fiber.join(route)).toMatchObject({ timedOut: false, tier: "deterministic" });
      expect(yield* Fiber.join(feedback)).toEqual({ recorded: true });
      expect(yield* engine.listRecentLogs()).toMatchObject([{ outcome: "accepted" }]);
    }).pipe(Effect.provide(makeLayer({ cascadeOrder: ["deterministic"] }, gate)));
  }),
);

it.effect("counts timed out settings reads until the database releases them", () =>
  Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    const routes = yield* Effect.forEach(Array.from({ length: 8 }), () =>
      engine.evaluateRoute(input).pipe(Effect.forkChild),
    );
    yield* TestClock.adjust("1200 millis");
    for (const route of routes) expect((yield* Fiber.join(route)).timedOut).toBe(true);
    const extra = yield* engine.evaluateRoute(input).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(extra)).toMatchObject({ tier: "fail_open", timedOut: false });
  }).pipe(Effect.provide(makeLayer({}, "settings"))),
);

it.effect("fails open when eight inserts are pending and resumes after they finish", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const engine = yield* Engine.DecisionEngineService;
      const request = { ...input, candidateThreads: [] };
      const answers = yield* Effect.forEach(Array.from({ length: 9 }), () =>
        engine.evaluateRoute(request),
      );
      yield* Deferred.succeed(gate, undefined);
      expect(answers.slice(0, 8).every((a) => a.tier === "deterministic")).toBe(true);
      expect(answers[8]).toMatchObject({ tier: "fail_open", timedOut: false });
      yield* engine.recordFeedback({ decisionId: answers[0]!.decisionId, outcome: "accepted" });
      expect((yield* engine.evaluateRoute(request)).tier).toBe("deterministic");
    }).pipe(Effect.provide(makeLayer({ cascadeOrder: ["deterministic"] }, gate)));
  }),
);

it.effect("reads status and logs without waiting for an unrelated insert", () =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const engine = yield* Engine.DecisionEngineService;
      yield* engine.evaluateRoute({ ...input, candidateThreads: [] });
      const status = yield* engine.getStatus().pipe(Effect.forkChild);
      const logs = yield* engine.listRecentLogs().pipe(Effect.forkChild);
      yield* TestClock.adjust("100 millis");
      const ready = [status.pollUnsafe(), logs.pollUnsafe()];
      yield* Deferred.succeed(gate, undefined);
      expect(ready.every(Boolean)).toBe(true);
      expect((yield* Fiber.join(status)).stats.total).toBe(0);
      expect(yield* Fiber.join(logs)).toEqual([]);
    }).pipe(Effect.provide(makeLayer({ cascadeOrder: ["deterministic"] }, gate)));
  }),
);

it.effect("returns at the deadline while a provider runs a slow finalizer", () =>
  Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    const route = yield* engine
      .evaluateRoute({ ...input, candidateThreads: [] })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("1200 millis");
    const atDeadline = route.pollUnsafe();
    yield* TestClock.adjust("5 seconds");
    expect(atDeadline).toBeDefined();
    expect(yield* Fiber.join(route)).toMatchObject({ timedOut: true, latencyMs: 1200 });
    expect((yield* engine.getStatus()).tiers[0]?.cooldownRemainingMs).toBe(55000);
  }).pipe(Effect.provide(makeLayer({ cascadeOrder: ["textGeneration"] }, "provider"))),
);

it.effect("does not cool the active provider when a caller cancels", () => {
  const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => {}));
  return Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    const fiber = yield* engine
      .evaluateRoute({ ...input, candidateThreads: [] })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("100 millis");
    expect(fetch).toHaveBeenCalledOnce();
    yield* Fiber.interrupt(fiber);
    yield* TestClock.adjust("1 millis");
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect((yield* engine.getStatus()).tiers[0]?.cooldownRemainingMs).toBe(0);
  }).pipe(Effect.provide(makeLayer()), Effect.provideService(FetchHttpClient.Fetch, fetch));
});

it.effect("fails open at the hard deadline", () =>
  Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    const fiber = yield* engine
      .evaluateRoute({ ...input, candidateThreads: [] })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("1200 millis");
    expect(yield* Fiber.join(fiber)).toMatchObject({
      timedOut: true,
      action: "none",
      tier: "fail_open",
      provider: "fail-open",
      autoRouteEligible: false,
      latencyMs: 1200,
    });
    expect((yield* engine.getStatus()).tiers[0]?.cooldownRemainingMs).toBe(60000);
  }).pipe(
    Effect.provide(makeLayer()),
    Effect.provideService(FetchHttpClient.Fetch, () => new Promise<Response>(() => {})),
  ),
);

it.effect("migrates an in-memory database and stores digests, outcomes and local calibration", () =>
  Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    for (const outcome of ["accepted", "overridden", "dismissed", "undone"] as const) {
      const { decisionId } = yield* engine.evaluateRoute(input);
      expect(
        yield* engine.recordFeedback({ decisionId, outcome, autoRouted: outcome === "undone" }),
      ).toEqual({ recorded: true });
    }
    const logs = yield* engine.listRecentLogs();
    expect(logs).toHaveLength(4);
    expect(logs[0]).toMatchObject({
      prompt_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      outcome: "undone",
      auto_routed: 1,
    });
    expect(JSON.stringify(logs)).not.toContain(input.prompt);
    expect((yield* engine.getStatus()).stats).toEqual({
      total: 4,
      accepted: 1,
      overridden: 1,
      dismissed: 1,
      undone: 1,
      acceptRate: 0.25,
    });
  }).pipe(Effect.provide(makeLayer({ cascadeOrder: ["deterministic"] }))),
);

it.effect("blocks free Gemini when the evaluate RPC supplies a different public project", () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => native());
  return Effect.gen(function* () {
    const engine = yield* Engine.DecisionEngineService;
    const answer = yield* engine.evaluateRoute({
      ...input,
      sourceThreadId: threadId,
      projectId: ProjectId.make("acme"),
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(answer.privacyReason).toContain("unknown");
    expect(answer.action).toBe("none");
  }).pipe(
    Effect.provide(
      makeLayer({
        cascadeOrder: ["dekide", "deterministic"],
        deterministicRules: [
          { id: "1", matchType: "repo", pattern: "acme/app", targetRole: "review" },
        ],
      }),
    ),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
  );
});

it.effect(
  "blocks a public project override from a private deva_route thread and serves status",
  () =>
    Effect.gen(function* () {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => native());
      const built = yield* Layer.build(
        McpToolAccess.HandlersLayer.layer(RoutingHandlers.layer).pipe(
          Layer.provideMerge(liveThreadsLayer),
          Layer.provideMerge(makeLayer({ cascadeOrder: ["dekide", "deterministic"] })),
          Layer.provideMerge(Layer.succeed(FetchHttpClient.Fetch, fetch)),
        ),
      );
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provideContext(built));
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id='private' WHERE thread_id=${threadId}`;
      const toolkit = yield* RoutingToolkit.pipe(Effect.provideContext(built));
      const spoofed = { prompt: input.prompt, projectId: ProjectId.make("p") };
      const call = (action: "evaluate" | "status") =>
        toolkit.handle("deva_route", { action, ...spoofed }).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideContext(built),
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make("env"),
            requestNamespace: "thread:test",
            thread: {
              threadId,
              providerInstanceId: ProviderInstanceId.make("codex"),
              providerSessionId: "session",
            },
            client: undefined,
            issuedAt: 0,
            capabilities: new Set(["orchestration" as const]),
          }),
        );
      const evaluation = yield* call("evaluate");
      expect(fetch).not.toHaveBeenCalled();
      expect(evaluation[0]).toMatchObject({
        isFailure: false,
        result: { tier: "deterministic", action: "new_thread" },
      });
      expect((yield* call("status"))[0]).toMatchObject({
        isFailure: false,
        result: { mode: "auto", stats: { total: 1 } },
      });
    }),
);

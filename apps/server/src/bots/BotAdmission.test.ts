import {
  AuthSessionId,
  BotAudienceId,
  BotDefinition,
  BotId,
  BotInvocationId,
  BotLinkId,
  BotPrincipalId,
  CommandId,
  ProviderInstanceId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  WS_METHODS,
  type BotConversation,
  type ProviderQuotaStatus,
} from "@deva/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as MoneyManagerTestkit from "../../testkit/MoneyManagerTestkit.ts";
import * as PriorityQuotaService from "../orchestration-v2/PriorityQuotaService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";
import * as BotAdmission from "./BotAdmission.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotPolicy from "./BotPolicy.ts";
import * as BotRunAuthority from "./BotRunAuthority.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const decodeDefinition = Schema.decodeEffect(BotDefinition);
const home = EnvironmentId.make("home");
const botId = BotId.make("office");
const projectId = ProjectId.make("app");
const ref = { homeEnvironmentId: home, botId };
const sessionId = AuthSessionId.make("interactive:operator");
const session = {
  sessionId,
  issuance: "interactive",
  subject: "sample",
  method: "bearer-access-token",
  scopes: ["orchestration:read", "orchestration:operate", "settings:write"],
} as const;
const send = (key: string, conversation: BotConversation | "new" = "new", text = "Plan") => ({
  source: "web" as const,
  input: { botId, commandId: CommandId.make(key), conversation, text },
});
const idOf = (receipt: { invocationId?: BotInvocationId }) =>
  BotInvocationId.make(receipt.invocationId ?? "");
const seed = Effect.fn("seed")(function* (startsPerDay = 30, queuedPerBot = 50) {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...session,
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 2 }),
    client: {
      label: null,
      deviceType: "desktop",
      ipAddress: null,
      userAgent: null,
      os: null,
      browser: null,
    },
  });
  const store = yield* BotStore.BotStore;
  const draft = yield* decodeDefinition({
    ref,
    revision: 1,
    state: "draft",
    name: "Office",
    purpose: "Check progress",
    instructions: "Ask for updates.",
    allowedProjects: [projectId],
    defaultProjectId: projectId,
    role: { kind: "bot", rights: ["direct"] },
    route: { primary: { instanceId: "sample", model: "sample" }, mode: "off", candidates: [] },
    limits: {
      queuedPerConversation: 8,
      queuedPerBot,
      activePerBot: 1,
      startsPerDay,
      activeMinutes: 10,
    },
    resources: {
      memory: { storeId: "store", generation: 1, revision: 1 },
      computer: { kind: "host", environmentId: home },
    },
    triggers: [],
    delivery: "deva_only",
  });
  const key = {
    principalId: BotPrincipalId.make(sessionId),
    method: WS_METHODS.botsCreate,
    commandId: CommandId.make("setup"),
  };
  yield* store.save(key, draft, null, 0);
  yield* store.save(
    { ...key, commandId: CommandId.make("activate") },
    { ...draft, state: "active", revision: 2 },
    2,
    0,
  );
  return yield* BotAdmission.BotAdmission;
});

function fixture() {
  const state = {
    status: "healthy" as ProviderQuotaStatus,
    spend: false,
    operator: true,
    policy: "initial",
    crunch: false,
    wake: [] as BotInvocationId[],
    checks: [] as unknown[],
    sweep: Effect.void,
  };
  const resolve: Parameters<typeof BotAdmission.layer>[0]["resolve"] = (_principal, method) =>
    Effect.succeed({
      ref,
      methods: [method],
      operator: state.operator,
      manager: true,
      audienceAllowed: true,
      resourcesAllowed: true,
      targetAllowed: true,
      visible: true,
      requiredScopes: [],
      decision: { kind: "runtime", originalRights: true },
    });
  const admission = BotAdmission.layer({
    resolve,
    binding: ({ source }) =>
      Effect.succeed({
        audienceId: BotAudienceId.make("private"),
        target: { environmentId: home, projectId, strategy: "local" },
        policyDigest: state.policy,
        ...(source === "directive" ? { ownerThreadId: ThreadId.make("owner") } : {}),
      }),
    wake: (id) =>
      Effect.sync(() => {
        state.wake.push(id);
      }),
  });
  const checkedAt = "2026-01-01T00:00:00.000Z";
  const registry = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.gen(function* () {
      const empty = yield* ProviderRegistry.ProviderRegistry;
      return ProviderRegistry.ProviderRegistry.of({
        ...empty,
        getProviders: Effect.sync(() => [
          {
            instanceId: ProviderInstanceId.make("sample"),
            driver: ProviderDriverKind.make("sample"),
            enabled: true,
            installed: true,
            status: "ready" as const,
            version: null,
            auth: { status: "authenticated" as const },
            models: [],
            skills: [],
            slashCommands: [],
            checkedAt,
            ...(state.status === "unknown"
              ? {}
              : {
                  usageLimits: {
                    checkedAt,
                    windows: [
                      {
                        id: "primary",
                        label: "session",
                        kind: "session" as const,
                        usedPercent: state.status === "exhausted" ? 100 : state.crunch ? 95 : 20,
                      },
                    ],
                  },
                }),
          },
        ]),
      });
    }),
  ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
  const layer = Layer.mergeAll(
    admission,
    BotService.layer({
      resolve,
      readiness: () =>
        Effect.succeed({ policyDigest: "initial", resourceDigest: "initial", reasons: [] }),
      activity: () => Effect.succeed({ openWork: false, queued: 0, pendingDecisions: 0 }),
    }),
    ProjectionStore.layer,
    PriorityQuotaService.layer.pipe(Layer.provideMerge(QuotaHealthService.layer)),
    MoneyManagerTestkit.layer((...args) =>
      Effect.sync(() => {
        state.checks.push(args);
        return state.spend ? MoneyManagerTestkit.exhausted : undefined;
      }),
    ),
    Layer.succeed(Scheduler.Scheduler, {
      register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
        Effect.gen(function* () {
          expect(name).toBe("bot-admission");
          const context = yield* Effect.context<R>();
          state.sweep = work.pipe(Effect.provideContext(context), Effect.orDie);
        }),
    }),
  ).pipe(
    Layer.provide(BotMemory.layer(Effect.fail({ _tag: "BotError", reason: "memory_unavailable" }))),
    Layer.provide(Layer.mergeAll(registry, ServerSettings.layerTest(), NodeCrypto.layerDigest)),
    Layer.provideMerge(Layer.merge(AuthSessions.layer, BotStore.layer(home))),
    Layer.provideMerge(Sqlite.layerMemory),
  );
  return { state, layer, resolve };
}

it.effect(
  "commits one receipt and charge per source and serializes competing conversations",
  () => {
    const { layer, state } = fixture();
    return Effect.gen(function* () {
      const service = yield* seed();
      const sql = yield* SqlClient.SqlClient;
      const receipts = yield* Effect.forEach(
        [1, 2, 3, 4],
        () => service.admit(session, send("first")),
        { concurrency: "unbounded" },
      );
      expect(new Set(receipts.map(idOf)).size).toBe(1);
      const id = idOf(receipts[0]!);
      const first = yield* service.read(id);
      const chat = { conversationId: first.conversationId, generation: first.generation };
      expect(
        (yield* Effect.flip(service.admit(session, send("first", "new", "different")))).reason,
      ).toBe("command_conflict");
      const [second, other] = yield* Effect.all(
        [service.admit(session, send("second", chat)), service.admit(session, send("other"))],
        { concurrency: 2 },
      );
      expect(state.wake).toHaveLength(3);
      expect(
        yield* sql`SELECT sequence FROM bot_invocations WHERE conversation_id=${chat.conversationId} ORDER BY ordinal`,
      ).toEqual([{ sequence: 1 }, { sequence: 2 }]);
      expect(yield* sql`SELECT COUNT(*) AS n FROM bot_usage`).toEqual([{ n: 3 }]);
      expect(yield* sql`SELECT COUNT(*) AS n FROM bot_audit WHERE method='bots.send'`).toEqual([
        { n: 3 },
      ]);
      expect((yield* Effect.flip(service.claim(idOf(second), "worker"))).reason).toBe(
        "rate_limited",
      );
      const claims = yield* Effect.forEach(
        [id, idOf(other)],
        (key) => Effect.result(service.claim(key, "worker")),
        { concurrency: 2 },
      );
      expect(claims.map((r) => r._tag).sort()).toEqual(["Failure", "Success"]);
      const winner = claims.find((r) => r._tag === "Success")!.success;
      expect(
        yield* service.withClaim(winner.context, (grant, text) =>
          Effect.gen(function* () {
            expect(text).toBe("Plan");
            const policy = yield* BotPolicy.BotExecutionPolicy;
            return yield* policy.permits(grant.context, grant.threadId);
          }),
        ),
      ).toBe(true);
      yield* service.stop(winner.context);
      expect((yield* service.read(winner.context.invocationId)).status).toBe("stopping");
      yield* service.reconcile(winner.context, { outcome: "not_started" });
      expect((yield* service.read(winner.context.invocationId)).status).toBe("cancelled");
    }).pipe(Effect.provide(layer));
  },
);

it.effect("fences a lost start, refuses uncertain refunds and recovers the exact v2 run", () => {
  const { layer, state } = fixture();
  return Effect.gen(function* () {
    const service = yield* seed(1);
    const sql = yield* SqlClient.SqlClient;
    yield* service.register();
    const id = idOf(yield* service.admit(session, send("lost")));
    const old = yield* service.claim(id, "original");
    yield* TestClock.adjust("61 seconds");
    yield* state.sweep;
    expect(yield* service.read(id)).toMatchObject({
      status: "uncertain",
      reason: "execution_uncertain",
    });
    expect(yield* sql`SELECT state FROM bot_usage`).toEqual([{ state: "reserved" }]);
    expect((yield* Effect.flip(service.claim(id, "replacement"))).reason).toBe("revision_conflict");
    expect((yield* Effect.flip(service.withClaim(old.context, () => Effect.void))).reason).toBe(
      "source_denied",
    );
    yield* service.reconcile(old.context, { outcome: "not_started", retry: true });
    const next = yield* service.claim(id, "replacement");
    expect(next.context.fence).toBe(old.context.fence + 1);
    expect(next.commandId).toBe(old.commandId);
    expect(
      (yield* Effect.flip(service.reconcile(old.context, { outcome: "not_started" }))).reason,
    ).toBe("revision_conflict");
    yield* sql`INSERT INTO orchestration_command_receipts
      (command_id,aggregate_kind,aggregate_id,accepted_at,result_sequence,status,command_type)
      VALUES (${next.commandId},'thread',${next.threadId},'2026-01-01',1,'accepted','thread.create')`;
    expect(
      (yield* Effect.flip(service.reconcile(next.context, { outcome: "not_started", retry: true })))
        .reason,
    ).toBe("execution_uncertain");
    const runId = RunId.make("run");
    yield* sql`INSERT INTO bot_run_origins VALUES(${runId},${next.threadId},${next.commandId},${next.messageId},'attempt',0)`;
    yield* sql`INSERT INTO bot_run_grants SELECT ${runId},home_id,invocation_id,grant_json FROM bot_invocations`;
    yield* TestClock.adjust("61 seconds");
    yield* state.sweep;
    expect(yield* service.read(id)).toMatchObject({ status: "submitted", runId, input: null });
    expect(
      (yield* Effect.flip(service.reconcile(next.context, { outcome: "not_started" }))).reason,
    ).toBe("execution_uncertain");
    yield* service.reconcile(next.context, { outcome: "waiting_for_human", runId });
    expect(yield* sql`SELECT state FROM bot_usage`).toEqual([{ state: "used" }]);
    yield* TestClock.adjust("10 minutes");
    yield* state.sweep;
    expect((yield* service.read(id)).status).toBe("stopping");
    yield* service.reconcile(next.context, { outcome: "interrupted", runId });
    expect((yield* Effect.flip(service.admit(session, send("again")))).reason).toBe("rate_limited");
  }).pipe(Effect.provide(layer));
});

it.effect("revokes live execution rights after v2 takes the input", () => {
  const { layer, state } = fixture();
  return Effect.gen(function* () {
    const service = yield* seed();
    const sql = yield* SqlClient.SqlClient;
    const id = idOf(yield* service.admit(session, send("live")));
    const grant = yield* service.claim(id, "worker");
    const runId = RunId.make("live");
    yield* sql`INSERT INTO bot_run_origins VALUES(${runId},${grant.threadId},${grant.commandId},${grant.messageId},'attempt',0)`;
    yield* sql`INSERT INTO bot_run_grants SELECT ${runId},home_id,invocation_id,grant_json FROM bot_invocations WHERE invocation_id=${id}`;
    yield* service.reconcile(grant.context, { outcome: "running", runId });
    expect((yield* service.read(id)).input).toBeNull();
    const policy = yield* BotPolicy.BotExecutionPolicy;
    const permitted = BotRunAuthority.withAdmission(
      grant,
      policy.permits(grant.context, grant.threadId),
    );
    expect(yield* permitted).toBe(true);
    state.operator = false;
    expect(yield* permitted).toBe(false);
  }).pipe(Effect.provide(layer));
});

it.effect("releases the slot and refunds a proven non-start when retry rights lapse", () => {
  const { layer, state } = fixture();
  return Effect.gen(function* () {
    const service = yield* seed(1);
    const sql = yield* SqlClient.SqlClient;
    const id = idOf(yield* service.admit(session, send("revoked")));
    const grant = yield* service.claim(id, "worker");
    state.operator = false;
    yield* service.reconcile(grant.context, { outcome: "not_started", retry: true });
    expect(yield* service.read(id)).toMatchObject({
      status: "cancelled",
      reason: "source_denied",
      leaseOwner: null,
      leaseUntil: null,
      input: null,
    });
    expect(yield* sql`SELECT state FROM bot_usage WHERE invocation_id=${id}`).toEqual([
      { state: "refunded" },
    ]);
    state.operator = true;
    const next = idOf(yield* service.admit(session, send("fresh")));
    expect((yield* service.claim(next, "worker")).context.invocationId).toBe(next);
  }).pipe(Effect.provide(layer));
});

it.effect("holds unknown or exhausted routes, enforces spend and rejects a changed binding", () => {
  const { layer, state } = fixture();
  return Effect.gen(function* () {
    const service = yield* seed();
    const id = idOf(yield* service.admit(session, send("health")));
    for (const [status, reason] of [
      ["unknown", "quota_held"],
      ["exhausted", "rate_limited"],
    ] as const) {
      state.status = status;
      expect((yield* Effect.flip(service.claim(id, "worker"))).reason).toBe(reason);
      expect(yield* service.read(id)).toMatchObject({ status: "held", reason });
      yield* TestClock.adjust("1 minute");
    }
    state.status = "healthy";
    state.crunch = true;
    expect((yield* Effect.flip(service.claim(id, "worker"))).reason).toBe("quota_held");
    expect(state.checks).toEqual([]);
    yield* TestClock.adjust("1 minute");
    state.crunch = false;
    state.spend = true;
    expect((yield* Effect.flip(service.claim(id, "worker"))).reason).toBe("quota_held");
    expect(state.checks).toEqual([
      [
        (yield* service.read(id)).threadId,
        "sample",
        "sample",
        "message.dispatch",
        false,
        { project: projectId },
      ],
    ]);
    yield* TestClock.adjust("1 minute");
    state.spend = false;
    const grant = yield* service.claim(id, "worker");
    state.operator = false;
    expect((yield* Effect.flip(service.withClaim(grant.context, () => Effect.void))).reason).toBe(
      "source_denied",
    );
    state.operator = true;
    state.policy = "revoked";
    expect((yield* Effect.flip(service.withClaim(grant.context, () => Effect.void))).reason).toBe(
      "source_denied",
    );
    yield* service.reconcile(grant.context, { outcome: "not_started" });
    const sql = yield* SqlClient.SqlClient;
    expect(yield* sql`SELECT state FROM bot_usage`).toEqual([{ state: "refunded" }]);
    const stale = idOf(yield* service.admit(session, send("stale")));
    yield* sql`UPDATE bots SET epoch=epoch+1`;
    expect((yield* Effect.flip(service.claim(stale, "worker"))).reason).toBe("revision_conflict");
  }).pipe(Effect.provide(layer));
});

it.effect(
  "reserves planning, Owner and memory work separately and leaves controls outside capacity",
  () => {
    const { layer, state } = fixture();
    return Effect.gen(function* () {
      const service = yield* seed(5, 2);
      const sql = yield* SqlClient.SqlClient;
      expect(
        (yield* Effect.flip(service.admit(session, send("oversize", "new", "界".repeat(5500)))))
          .reason,
      ).toBe("invalid_input");
      yield* sql`CREATE TRIGGER refuse_audit BEFORE INSERT ON bot_audit BEGIN SELECT RAISE(ABORT,'audit'); END`;
      expect((yield* Effect.flip(service.admit(session, send("rollback")))).reason).toBe(
        "unavailable",
      );
      expect(yield* sql`SELECT * FROM bot_receipts`).toEqual([]);
      expect(yield* sql`SELECT * FROM bot_conversations`).toEqual([]);
      expect(yield* sql`SELECT * FROM bot_usage`).toEqual([]);
      expect(state.wake).toEqual([]);
      yield* sql`DROP TRIGGER refuse_audit`;
      const id = idOf(yield* service.admit(session, send("planning", "new", "x".repeat(16384))));
      const plan = yield* service.claim(id, "worker");
      const owner = idOf(
        yield* service.admit(session, {
          source: "directive",
          input: {
            botId,
            commandId: CommandId.make("owner"),
            linkId: BotLinkId.make("link"),
            linkRevision: 1,
            brief: "Report progress",
          },
        }),
      );
      const memory = idOf(
        yield* service.admit(session, { source: "memory", input: send("maintenance").input }),
      );
      expect(yield* sql`SELECT COUNT(*) AS n FROM bot_usage WHERE state='reserved'`).toEqual([
        { n: 3 },
      ]);
      yield* TestClock.adjust("11 seconds");
      expect((yield* Effect.flip(service.admit(session, send("full")))).reason).toBe(
        "rate_limited",
      );
      expect((yield* Effect.flip(service.claim(owner, "worker"))).reason).toBe("rate_limited");
      expect((yield* Effect.flip(service.claim(memory, "worker"))).reason).toBe("rate_limited");
      yield* service.stop({ invocationId: memory, fence: 0 });
      yield* service.stop(plan.context);
      expect((yield* service.read(memory)).status).toBe("cancelled");
      expect((yield* service.read(id)).status).toBe("stopping");
      yield* service.register();
      yield* TestClock.adjust("16 minutes");
      yield* state.sweep;
      expect((yield* service.read(owner)).status).toBe("expired");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "keeps pause and decisions available when a conversation fills and a claim is live",
  () => {
    const { layer, resolve } = fixture();
    return Effect.gen(function* () {
      const service = yield* seed();
      const profiles = yield* BotService.BotService;
      const sql = yield* SqlClient.SqlClient;
      const first = idOf(yield* service.admit(session, send("one")));
      const grant = yield* service.claim(first, "worker");
      const { conversationId, generation } = grant.context;
      for (let n = 0; n < 8; n++) {
        yield* TestClock.adjust("11 seconds");
        yield* service.admit(session, send("queued-" + n, { conversationId, generation }));
      }
      yield* TestClock.adjust("11 seconds");
      expect(
        (yield* Effect.flip(service.admit(session, send("excess", { conversationId, generation }))))
          .reason,
      ).toBe("rate_limited");
      const policy = yield* BotPolicy.make({ resolve });
      expect(
        yield* policy.commit(
          session,
          {
            method: WS_METHODS.botsDecide,
            input: {
              decisionId: "choice",
              commandId: "choice",
              expectedRevision: 1,
              digest: "display",
              optionId: "once",
            },
          },
          () => Effect.succeed(true),
        ),
      ).toBe(true);
      expect((yield* profiles.list(session, {})).items[0]?.queued).toBe(8);
      yield* profiles.pauseAll(session, { commandId: CommandId.make("pause") });
      expect((yield* profiles.list(session, {})).items[0]).toMatchObject({
        queued: 0,
        health: "stopping",
      });
      expect(
        (yield* Effect.flip(
          profiles.setState(session, {
            botId,
            state: "archived",
            expectedRevision: 3,
            commandId: CommandId.make("archive"),
          }),
        )).reason,
      ).toBe("execution_uncertain");
      expect((yield* service.read(first)).status).toBe("stopping");
      expect(
        yield* sql`SELECT state,COUNT(*) AS n FROM bot_usage GROUP BY state ORDER BY state`,
      ).toEqual([
        { state: "refunded", n: 8 },
        { state: "reserved", n: 1 },
      ]);
      expect(
        (yield* profiles.audit(session, { botId })).items.filter(
          (item) => item.outcome === "accepted",
        ),
      ).toHaveLength(9);
      expect((yield* Effect.flip(service.withClaim(grant.context, () => Effect.void))).reason).toBe(
        "source_denied",
      );
      expect((yield* Effect.flip(service.admit(session, send("paused")))).reason).toBe(
        "source_denied",
      );
    }).pipe(Effect.provide(layer));
  },
);

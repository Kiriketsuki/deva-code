import {
  AuthSessionId,
  BotCreateInput,
  BotId,
  CommandId,
  EnvironmentId,
  WS_METHODS,
  type BotReason,
} from "@deva/contracts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthSessions from "../persistence/AuthSessions.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

const home = EnvironmentId.make("home");
const command = (id: string) => CommandId.make(id);
const create = Schema.decodeSync(BotCreateInput)({
  commandId: "create",
  settings: {
    name: "Office",
    purpose: "Collect updates",
    instructions: "Ask each Owner for a summary.",
    allowedProjects: ["one", "two"],
    defaultProjectId: "one",
    role: { kind: "bot", rights: ["status", "direct"] },
    route: { primary: { instanceId: "replay", model: "sample" }, mode: "off", candidates: [] },
    limits: {
      queuedPerConversation: 8,
      queuedPerBot: 50,
      activePerBot: 1,
      startsPerDay: 30,
      activeMinutes: 10,
    },
    computer: { kind: "host", environmentId: home },
    triggers: [],
    delivery: "deva_only",
  },
});

const seed = Effect.fn("seed")(function* (name = "manager") {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  const session = {
    issuance: "interactive",
    scopes: ["orchestration:read", "orchestration:operate", "settings:write"],
    subject: "one-time-token",
    method: "bearer-access-token",
    sessionId: AuthSessionId.make("interactive:" + name),
  } as const;
  yield* sessions.create({
    ...session,
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 1 }),
    client: {
      label: "desktop",
      deviceType: "desktop",
      ipAddress: null,
      userAgent: null,
      os: null,
      browser: null,
    },
  });
  return session;
});

function fixture() {
  const facts = {
    manager: true,
    hidden: "",
    denied: "",
    policyDigest: "one",
    resourceDigest: "one",
    reasons: [] as BotReason[],
    openWork: false,
    pendingDecisions: 0,
    queued: 0,
  };
  const layer = BotService.layer({
    resolve: (_principal, method, _input, target) =>
      Effect.succeed({
        ref: target ?? null,
        methods: [method],
        visible: target?.botId !== facts.hidden,
        manager: facts.manager && facts.denied !== target?.botId,
        operator: true,
        audienceAllowed: true,
        resourcesAllowed: true,
        requiredScopes: [],
      }),
    readiness: () =>
      Effect.succeed({
        policyDigest: facts.policyDigest,
        resourceDigest: facts.resourceDigest,
        reasons: facts.reasons,
      }),
    activity: () =>
      Effect.succeed({
        openWork: facts.openWork,
        pendingDecisions: facts.pendingDecisions,
        queued: facts.queued,
      }),
  }).pipe(Layer.provideMerge(Layer.merge(AuthSessions.layer, BotStore.layer(home))));
  return { facts, layer };
}

const activate = Effect.fn("activate")(function* (
  session: Effect.Success<ReturnType<typeof seed>>,
  botId: BotId,
  revision = 1,
) {
  const service = yield* BotService.BotService;
  const edit = { botId, expectedRevision: revision };
  const { previewDigest } = yield* service.preview(session, edit);
  return yield* service.setState(session, {
    ...edit,
    state: "active",
    commandId: command("start-" + botId + revision),
    previewDigest,
  });
});

it.effect(
  "reopens the home database with immutable revisions, an epoch, the original receipts and audit",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), "home.sqlite");
      const open = () =>
        fixture().layer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename })));
      const { session, original, paused, botId } = yield* Effect.gen(function* () {
        yield* runMigrations();
        const session = yield* seed();
        const service = yield* BotService.BotService;
        const original = yield* service.create(session, create);
        const botId = BotId.make(String(original.operationId));
        yield* activate(session, botId);
        const pause = {
          botId,
          commandId: command("pause"),
          expectedRevision: 2,
          state: "paused",
        } as const;
        const paused = yield* service.setState(session, pause);
        expect(yield* service.setState(session, pause)).toEqual(paused);
        expect(
          (yield* service.setState(session, {
            ...pause,
            expectedRevision: 3,
            commandId: command("again"),
          })).resultingRevision,
        ).toBe(3);
        yield* service.setState(session, {
          botId,
          expectedRevision: 3,
          commandId: command("archive"),
          state: "archived",
        });
        yield* service.setState(session, {
          ...pause,
          expectedRevision: 4,
          commandId: command("restore"),
        });
        return { session, original, paused, botId };
      }).pipe(Effect.provide(open()));
      yield* Effect.gen(function* () {
        const service = yield* BotService.BotService;
        const store = yield* BotStore.BotStore;
        expect(yield* service.create(session, create)).toEqual(original);
        expect(
          (yield* Effect.flip(
            service.create(session, { ...create, settings: { ...create.settings, name: "Other" } }),
          )).reason,
        ).toBe("command_conflict");
        expect(yield* store.heads(false)).toMatchObject([
          { botId, revision: 5, state: "paused", epoch: 1, activeRevision: null },
        ]);
        expect((yield* store.get(botId, 2)).definition.state).toBe("active");
        expect((yield* store.get(botId, 4)).definition.state).toBe("archived");
        expect(
          (yield* service.audit(session, { botId })).items.map((item) => item.commandId),
        ).toEqual(["create", "start-" + botId + "1", "pause", "archive", "restore"]);
        const lookup = { method: WS_METHODS.botsSetState, commandId: paused.commandId };
        expect(yield* service.receipt(session, lookup)).toEqual(paused);
        expect((yield* Effect.flip(service.receipt(yield* seed("other"), lookup))).reason).toBe(
          "source_denied",
        );
        yield* activate(session, botId, 5);
        expect(yield* store.get(botId)).toMatchObject({
          state: "active",
          activeRevision: 6,
          epoch: 1,
        });
      }).pipe(Effect.provide(open()));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "serializes competing edits, keeps the active definition separate and fences restrictions",
  () => {
    const { layer } = fixture();
    return Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const store = yield* BotStore.BotStore;
      const session = yield* seed();
      const botId = BotId.make(String((yield* service.create(session, create)).operationId));
      yield* activate(session, botId);
      const results = yield* Effect.forEach(
        ["First", "Second"],
        (name) =>
          service
            .update(session, {
              botId,
              expectedRevision: 2,
              commandId: command(name),
              patch: { name },
            })
            .pipe(
              Effect.match({ onSuccess: (r) => r.resultingRevision, onFailure: (e) => e.reason }),
            ),
        { concurrency: 2 },
      );
      expect(results).toEqual(expect.arrayContaining([3, "revision_conflict"]));
      expect(yield* store.get(botId)).toMatchObject({ revision: 3, activeRevision: 2, epoch: 0 });
      expect((yield* service.list(session, {})).items[0]?.name).toBe("Office");
      yield* activate(session, botId, 3);
      yield* service.update(session, {
        botId,
        expectedRevision: 4,
        commandId: command("restrict"),
        patch: { allowedProjects: [] },
      });
      expect(yield* store.get(botId)).toMatchObject({
        state: "paused",
        revision: 5,
        epoch: 1,
        activeRevision: null,
      });
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))));
  },
);

it.effect("previews with read-only SQLite and rejects stale or blocked activation", () => {
  const { facts, layer } = fixture();
  return Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const store = yield* BotStore.BotStore;
    const sql = yield* SqlClient.SqlClient;
    const session = yield* seed();
    yield* sql`PRAGMA query_only = ON`;
    const first = yield* service.preview(session, { settings: create.settings });
    expect(first.health).toBe("ready");
    expect(yield* store.heads(false)).toEqual([]);
    yield* sql`PRAGMA query_only = OFF`;
    const botId = BotId.make(String((yield* service.create(session, create)).operationId));
    const edit = { botId, expectedRevision: 1 };
    yield* sql`PRAGMA query_only = ON`;
    const { previewDigest } = yield* service.preview(session, edit);
    yield* sql`PRAGMA query_only = OFF`;
    expect(
      (yield* service.preview(session, { ...edit, patch: { name: "Other" } })).previewDigest,
    ).not.toBe(previewDigest);
    const start = { ...edit, state: "active", commandId: command("start"), previewDigest } as const;
    facts.policyDigest = "two";
    expect((yield* Effect.flip(service.setState(session, start))).reason).toBe("policy_changed");
    facts.policyDigest = "one";
    facts.resourceDigest = "two";
    expect((yield* Effect.flip(service.setState(session, start))).reason).toBe("policy_changed");
    facts.reasons = ["memory_unavailable"];
    expect((yield* Effect.flip(activate(session, botId))).reason).toBe("memory_unavailable");
    expect(yield* store.get(botId)).toMatchObject({ revision: 1, state: "draft" });
  }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))));
});

it.effect("checks every pause target atomically and refuses archive until the Bot is quiet", () => {
  const { facts, layer } = fixture();
  return Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const session = yield* seed();
    const store = yield* BotStore.BotStore;
    for (const id of ["one", "two"]) {
      const result = yield* service.create(session, { ...create, commandId: command(id) });
      yield* activate(session, BotId.make(String(result.operationId)));
    }
    const heads = yield* store.heads(false);
    const botId = heads[1]!.botId;
    facts.denied = botId;
    const all = { commandId: command("all") };
    expect((yield* Effect.flip(service.pauseAll(session, all))).reason).toBe("source_denied");
    expect(yield* store.heads(false)).toEqual(heads);
    facts.denied = "";
    const paused = yield* service.pauseAll(session, all);
    expect((yield* store.heads(false)).map((row) => [row.state, row.epoch])).toEqual([
      ["paused", 1],
      ["paused", 1],
    ]);
    const archive = {
      commandId: command("archive"),
      botId,
      expectedRevision: 3,
      state: "archived",
    } as const;
    facts.openWork = true;
    expect((yield* Effect.flip(service.setState(session, archive))).reason).toBe(
      "execution_uncertain",
    );
    facts.openWork = false;
    facts.pendingDecisions = 1;
    expect((yield* service.list(session, {})).items[0]?.health).toBe("stopping");
    expect((yield* Effect.flip(service.setState(session, archive))).reason).toBe(
      "execution_uncertain",
    );
    facts.pendingDecisions = 0;
    yield* activate(session, botId, 3);
    expect(yield* service.pauseAll(session, all)).toEqual(paused);
    expect((yield* store.get(botId)).state).toBe("active");
  }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))));
});

it.effect(
  "filters visibility before paging and checks current grants on reads, action hints and retries",
  () => {
    const { facts, layer } = fixture();
    return Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const session = yield* seed();
      const botId = BotId.make(String((yield* service.create(session, create)).operationId));
      const get = { botId };
      expect((yield* service.get(session, get)).allowedActions).toContain("bots.preview");
      facts.manager = false;
      expect((yield* service.get(session, get)).allowedActions).toEqual(["bots.audit"]);
      expect((yield* Effect.flip(service.create(session, create))).reason).toBe("source_denied");
      expect(
        (yield* Effect.flip(service.preview(session, { ...get, expectedRevision: 1 }))).reason,
      ).toBe("source_denied");
      facts.hidden = botId;
      expect(yield* service.list(session, {})).toEqual({ items: [], sequence: 0 });
      expect((yield* Effect.flip(service.get(session, get))).reason).toBe("source_denied");
      expect((yield* Effect.flip(service.audit(session, get))).reason).toBe("source_denied");
      expect(
        (yield* Effect.flip(
          service.receipt(session, { commandId: create.commandId, method: WS_METHODS.botsCreate }),
        )).reason,
      ).toBe("source_denied");
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))));
  },
);

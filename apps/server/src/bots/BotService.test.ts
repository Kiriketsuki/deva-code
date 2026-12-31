// oxlint-disable effecttsgo/node-builtin-import -- Inspect temporary native stores, junctions and hard links.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  AuthSessionId,
  BotCreateInput,
  BotId,
  CommandId,
  EnvironmentId,
  WS_METHODS,
  type BotReason,
} from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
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

import { botMemoryBase, kiokuRepoDirRefusal } from "../memory/kiokuRepoDir.ts";
import { bindKiokuStorage } from "../memory/kiokuStorage.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotMemory from "./BotMemory.ts";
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

function fixture(directory?: string, enabled = false) {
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
  const locations = { runtime: "runtime", workspaces: [] as string[], guestDisks: [] as string[] };
  const resources = Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = directory ?? (yield* fs.realPath(yield* fs.makeTempDirectoryScoped()));
      locations.runtime = path.join(root, "runtime");
      return BotMemory.layer(Effect.succeed(locations)).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            BotStore.layer(home),
            ServerSettings.layerTest({
              kiokuMemoryEnabled: enabled,
              kiokuRepoDir: path.join(root, "personal"),
            }),
            Layer.succeed(HostProcess.HomeDirectory, root),
          ),
        ),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));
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
  }).pipe(Layer.provideMerge(Layer.merge(AuthSessions.layer, resources)));
  return { facts, layer, locations };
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
      const filename = path.join(
        yield* fs.realPath(yield* fs.makeTempDirectoryScoped()),
        "home.sqlite",
      );
      const open = () =>
        fixture(path.dirname(filename)).layer.pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename })),
        );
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

const memoryFixture = Effect.fn("memoryFixture")(function* () {
  const session = yield* seed();
  const service = yield* BotService.BotService;
  const memory = yield* BotMemory.BotMemory;
  const directory = yield* HostProcess.HomeDirectory;
  const base = botMemoryBase(directory);
  const roots = () => NodeFS.readdirSync(base).map((name) => NodePath.join(base, name));
  const draft = Effect.fn("draft")(function* (key: string) {
    const result = yield* service.create(session, { ...create, commandId: command(key) });
    return BotId.make(String(result.operationId));
  });
  return { memory, directory, base, roots, draft };
});

it.effect.each([true, false])(
  "creates separate empty stores with personal memory enabled = %s",
  (enabled) =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const before = yield* settings.getSettings;
      const { memory, roots, draft, directory } = yield* memoryFixture();
      const first = yield* memory.openExisting(yield* draft("one"));
      const second = yield* memory.openExisting(yield* draft("two"));
      expect(first.storeId).not.toBe(second.storeId);
      expect(first.generation).toBe(1);
      expect(roots()).toHaveLength(2);
      for (const root of roots()) {
        const state = yield* bindKiokuStorage(root, true).load();
        expect(state.facts.size + state.attempts.size + state.problems.size).toBe(0);
        expect(kiokuRepoDirRefusal(root, directory, yield* HostProcess.Platform)).toBeTruthy();
      }
      const event = first.nextEvent();
      expect(event.host).not.toBe(second.nextEvent().host);
      expect(event.actor).toBe("bot@" + event.host);
      expect(event.eid.startsWith(event.host + ".E-")).toBe(true);
      expect(Object.keys(first).sort()).toEqual(["generation", "nextEvent", "storeId"]);
      expect(yield* settings.getSettings).toEqual(before);
      expect(NodeFS.existsSync(NodePath.join(directory, "personal"))).toBe(false);
    }).pipe(
      Effect.provide(
        fixture(undefined, enabled).layer.pipe(Layer.provideMerge(Sqlite.layerMemory)),
      ),
    ),
);

it.effect(
  "recovers the original reservation once after a failed publication and refuses foreign content",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { memory, roots, draft } = yield* memoryFixture();
      yield* sql`CREATE TRIGGER stop_publish BEFORE INSERT ON bot_memory_assignments
      BEGIN SELECT RAISE(ABORT, 'interrupted'); END`;
      expect((yield* Effect.flip(draft("one"))).reason).toBe("memory_unavailable");
      const operation = yield* sql`SELECT * FROM bot_memory_provisions`;
      expect(operation).toHaveLength(1);
      expect(yield* sql`SELECT * FROM bot_memory_assignments`).toEqual([]);
      yield* sql`DROP TRIGGER stop_publish`;
      const root = roots()[0]!;
      const marker = NodePath.join(root, ".bot-store");
      const original = NodeFS.readFileSync(marker);
      NodeFS.writeFileSync(marker, "foreign");
      expect((yield* Effect.flip(draft("one"))).reason).toBe("memory_unavailable");
      NodeFS.writeFileSync(marker, original);
      const extra = NodePath.join(root, "events.jsonl");
      NodeFS.writeFileSync(extra, "unexpected");
      expect((yield* Effect.flip(draft("one"))).reason).toBe("memory_unavailable");
      NodeFS.unlinkSync(extra);
      const db = new NodeSqlite.DatabaseSync(NodePath.join(root, "kioku.db"));
      try {
        db.exec("INSERT INTO st_seen VALUES ('foreign')");
        expect((yield* Effect.flip(draft("one"))).reason).toBe("memory_unavailable");
        db.exec("DELETE FROM st_seen");
      } finally {
        db.close();
      }
      expect(yield* sql`SELECT * FROM bot_memory_assignments`).toEqual([]);
      const id = yield* draft("one");
      expect(yield* draft("one")).toBe(id);
      yield* memory.openExisting(id);
      expect(yield* sql`SELECT * FROM bot_memory_provisions`).toEqual(operation);
      expect(yield* sql`SELECT * FROM bot_memory_assignments`).toHaveLength(1);
      expect(roots()).toEqual([root]);
    }).pipe(Effect.provide(fixture().layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);

it.effect("blocks overlap in either direction, aliases, linked data and replacement roots", () => {
  const { layer, locations } = fixture();
  return Effect.gen(function* () {
    const { memory, directory, base, roots, draft } = yield* memoryFixture();
    locations.workspaces.push(directory);
    expect((yield* Effect.flip(draft("one"))).reason).toBe("memory_unavailable");
    locations.workspaces.pop();
    locations.guestDisks.push(NodePath.join(base, "disk"));
    expect((yield* Effect.flip(draft("one"))).reason).toBe("memory_unavailable");
    expect(NodeFS.existsSync(base)).toBe(false);
    locations.guestDisks.pop();
    const id = yield* draft("one");
    const root = roots()[0]!;
    const refused = Effect.fn("refused")(function* () {
      expect((yield* Effect.flip(memory.openExisting(id))).reason).toBe("memory_unavailable");
    });
    const settings = yield* ServerSettings.ServerSettingsService;
    const before = yield* settings.getSettings;
    for (const path of [directory, NodePath.join(root, "personal"), root.toUpperCase()]) {
      yield* settings.updateSettings({ kiokuRepoDir: path });
      yield* refused();
    }
    yield* settings.updateSettings({ kiokuRepoDir: before.kiokuRepoDir });
    const alias = NodePath.join(directory, "alias");
    NodeFS.linkSync(NodePath.join(root, ".bot-store"), alias);
    yield* refused();
    NodeFS.unlinkSync(alias);
    NodeFS.renameSync(root, alias);
    NodeFS.symlinkSync(alias, root, "junction");
    yield* refused();
    NodeFS.unlinkSync(root);
    NodeFS.renameSync(alias, root);
    yield* memory.openExisting(id);
    if ((yield* HostProcess.Platform) !== "win32") {
      NodeFS.chmodSync(root, 0o755);
      yield* refused();
      NodeFS.chmodSync(root, 0o700);
    }
    NodeFS.renameSync(root, alias);
    NodeFS.cpSync(alias, root, { recursive: true });
    yield* refused();
  }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(Sqlite.layerMemory))));
});

it.effect("never repairs a missing published store, index or lock on open or create replay", () =>
  Effect.gen(function* () {
    const { memory, roots, draft, directory } = yield* memoryFixture();
    const id = yield* draft("one");
    const root = roots()[0]!;
    const native = bindKiokuStorage(root, true);
    for (const name of ["kioku.db", "kioku.db-lock", ".kioku.lock", ".bot-store"]) {
      const file = NodePath.join(root, name);
      const saved = NodePath.join(directory, name);
      NodeFS.renameSync(file, saved);
      expect((yield* Effect.flip(memory.openExisting(id))).reason).toBe("memory_unavailable");
      if (name === ".kioku.lock")
        expect(yield* Effect.isFailure(native.withLogLock("open", Effect.void))).toBe(true);
      if (name === "kioku.db") expect(yield* Effect.isFailure(native.load())).toBe(true);
      expect(NodeFS.existsSync(file)).toBe(false);
      NodeFS.renameSync(saved, file);
    }
    NodeFS.renameSync(root, NodePath.join(directory, "removed"));
    expect((yield* Effect.flip(memory.openExisting(id))).reason).toBe("memory_unavailable");
    expect((yield* Effect.flip(draft("one"))).reason).toBe("memory_unavailable");
    expect(yield* Effect.isFailure(native.load())).toBe(true);
    expect(yield* Effect.isFailure(native.withLogLock("open", Effect.void))).toBe(true);
    expect(NodeFS.existsSync(root)).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(directory, "personal"))).toBe(false);
  }).pipe(
    Effect.provide(fixture(undefined, true).layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
  ),
);

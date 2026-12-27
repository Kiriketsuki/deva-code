// oxlint-disable effecttsgo/node-builtin-import -- the tests count and fail the file calls of the pass.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import {
  makePersistenceLayers,
  makeProviderThread,
  makeThread,
  providerThreadUpdatedEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import { readAntigravityChildWork } from "../provider/acp/AntigravityChildWork.ts";
import { CHILD, LAUNCH, makeProfile, ROOT } from "../provider/acp/AntigravityChildWork.testkit.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as AntigravitySessionCleanup from "./AntigravitySessionCleanup.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const NOW = DateTime.makeUnsafe("2026-10-20T12:00:00.000Z");
const daysAgo = (days: number) => DateTime.subtract(NOW, { days });
const INSTANCE = ProviderInstanceId.make("antigravity");
const DRIVER = ProviderDriverKind.make("antigravity");
const LARGE = 1024 * 1024 + 1;
const id = (last: number) => `047c62f6-607b-44db-bfbe-${String(last).padStart(12, "0")}`;

type ThreadState = Parameters<typeof makeThread>[2];
const settled = (days: number): ThreadState => ({
  settledOverride: "settled",
  settledAt: daysAgo(days),
});
const archived = (days: number): ThreadState => ({ archivedAt: daysAgo(days) });
const deleted: ThreadState = { deletedAt: NOW };
const open: ThreadState = {};

const layerTest = Layer.mergeAll(
  makePersistenceLayers().layerAll,
  NodeCrypto.layerDigest,
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-agy-cleanup-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

const provideServices = (services: {
  readonly isLive: (sessionId: ProviderSessionId) => Effect.Effect<boolean>;
  readonly saveDatabases?: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>>;
}) => {
  const { isLive, saveDatabases = (paths) => Effect.succeed(new Set(paths)) } = services;
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
        isLive,
      } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Effect.provideService(AntigravityUsage.AntigravityUsage, {
        saveDatabases,
      } as unknown as AntigravityUsage.AntigravityUsage["Service"]),
    );
};

const setup = Effect.fn("setup")(function* () {
  yield* TestClock.setTime(DateTime.toEpochMillis(NOW));
  const fs = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const eventSink = yield* EventSink.EventSinkV2;
  const { profile } = yield* resolveAntigravityInstanceDirectories(stateDir, INSTANCE);
  const acp = NodePath.join(profile, "antigravity-acp");
  const brain = (sessionId: string, ...rest: ReadonlyArray<string>) =>
    NodePath.join(acp, "brain", sessionId, ...rest);
  const conversation = (sessionId: string, suffix = ".db") =>
    NodePath.join(acp, "conversations", `${sessionId}${suffix}`);
  const annotation = (sessionId: string) => NodePath.join(acp, "annotations", `${sessionId}.pbtxt`);
  const write = (path: string, size = 10) =>
    fs
      .makeDirectory(NodePath.dirname(path), { recursive: true })
      .pipe(Effect.andThen(fs.writeFile(path, new Uint8Array(size))));

  // 10 bytes in each of the 12 small files, and one large file.
  const writeSession = Effect.fnUntraced(function* (sessionId: string) {
    yield* write(conversation(sessionId));
    yield* write(conversation(sessionId, ".db-wal"));
    yield* write(annotation(sessionId));
    yield* write(brain(sessionId, ".system_generated", "logs", "transcript.jsonl"));
    for (const folder of ["later", "messages", "steps", "subagents", "tasks"]) {
      yield* write(brain(sessionId, ".system_generated", folder, "record.json"));
    }
    yield* write(brain(sessionId, ".tempmediaStorage", "picture.png"));
    yield* write(brain(sessionId, "scratch", "brief.md"));
    yield* write(brain(sessionId, "scratch", "deep", "note.md"));
    yield* write(brain(sessionId, "scratch", "deep", "download.bin"), LARGE);
  });

  let events = 0;
  const saveThread = Effect.fnUntraced(function* (
    name: string,
    state: ThreadState,
    sessionId: string,
  ) {
    const threadId = ThreadId.make(`thread:${name}`);
    const created = daysAgo(20);
    yield* eventSink.write({
      events: [
        threadCreatedEvent(`event:${events++}`, makeThread(threadId, created, state)),
        providerThreadUpdatedEvent(
          `event:${events++}`,
          makeProviderThread(threadId, ProviderThreadId.make(`provider-thread:${name}`), created, {
            driver: DRIVER,
            providerInstanceId: INSTANCE,
            providerSessionId: ProviderSessionId.make(`provider-session:${name}`),
            nativeThreadRef: { driver: DRIVER, nativeId: sessionId, strength: "strong" },
          }),
        ),
      ],
    });
  });

  const live = new Set<string>();
  const logs: Array<unknown> = [];
  /** The session ids of each call that saves usage. A test can refuse one by its call number. */
  const saves: Array<ReadonlyArray<string>> = [];
  let unsaved = (_sessionId: string, _call: number): boolean => false;
  const refuseSave = (refuse: typeof unsaved) => void (unsaved = refuse);
  const { run } = yield* AntigravitySessionCleanup.make.pipe(
    provideServices({
      isLive: (sessionId) => Effect.sync(() => live.has(sessionId)),
      saveDatabases: (paths) =>
        Effect.sync(() => {
          saves.push(paths.map((path) => NodePath.basename(path, ".db")));
          return new Set(
            paths.filter((path) => !unsaved(NodePath.basename(path, ".db"), saves.length)),
          );
        }),
    }),
  );
  const pass = run.pipe(
    Effect.provide(
      Logger.layer([Logger.make(({ message }) => void logs.push(message))], {
        mergeWithExisting: false,
      }),
    ),
  );
  /** Every file and link below the session folders, as `<folder>/<path>`. */
  const files = (sessionId: string) =>
    (NodeFS.readdirSync(acp, { recursive: true, withFileTypes: true }) as Array<NodeFS.Dirent>)
      .filter((entry) => !entry.isDirectory())
      .map((entry) => NodePath.join(entry.parentPath, entry.name))
      .filter((path) => path.includes(sessionId))
      .map((path) => NodePath.relative(acp, path).replaceAll("\\", "/").replaceAll(sessionId, "ID"))
      .toSorted();
  return {
    fs,
    profile,
    brain,
    conversation,
    write,
    writeSession,
    saveThread,
    live,
    logs,
    saves,
    refuseSave,
    pass,
    files,
  };
});

const ALL = [
  "annotations/ID.pbtxt",
  "brain/ID/.system_generated/later/record.json",
  "brain/ID/.system_generated/logs/transcript.jsonl",
  "brain/ID/.system_generated/messages/record.json",
  "brain/ID/.system_generated/steps/record.json",
  "brain/ID/.system_generated/subagents/record.json",
  "brain/ID/.system_generated/tasks/record.json",
  "brain/ID/.tempmediaStorage/picture.png",
  "brain/ID/scratch/brief.md",
  "brain/ID/scratch/deep/download.bin",
  "brain/ID/scratch/deep/note.md",
  "conversations/ID.db",
  "conversations/ID.db-wal",
];
// The runtime files that stay prove the subagents, or belong to a folder that nobody knows yet.
const SMALL = [
  "brain/ID/.system_generated/later/record.json",
  "brain/ID/.system_generated/subagents/record.json",
  "brain/ID/scratch/brief.md",
  "brain/ID/scratch/deep/note.md",
];

/** Replaces calls of node:fs/promises for the scope. `before` sees each call and can fail it. */
const watchFileCalls = (before: (name: string, path: string) => Promise<void> | void) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const spies = (["lstat", "realpath", "readdir", "unlink", "rmdir"] as const).map((name) => {
        const original = NodeFS.promises[name] as (...args: Array<unknown>) => Promise<unknown>;
        return vi.spyOn(NodeFS.promises, name).mockImplementation((async (
          ...args: Array<unknown>
        ) => {
          await before(name, String(args[0]));
          return original(...args);
        }) as never);
      });
      NodeModule.syncBuiltinESMExports();
      return spies;
    }),
    (spies) =>
      Effect.sync(() => {
        for (const spy of spies) spy.mockRestore();
        NodeModule.syncBuiltinESMExports();
      }),
  );

it.effect.each([
  { label: "deleted", state: deleted, left: [] },
  { label: "settled 3 days ago", state: settled(3), left: SMALL },
  { label: "archived 4 days ago", state: archived(4), left: SMALL },
  { label: "settled 2 days ago", state: settled(2), left: ALL },
  { label: "archived 2 days ago", state: archived(2), left: ALL },
  { label: "open", state: open, left: ALL },
])("keeps the right files of a thread that is $label", ({ state, left }) =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.writeSession(id(1));
    yield* t.saveThread("one", state, id(1));
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), left);
    assert.equal(yield* t.fs.exists(t.brain(id(1))), left.length > 0);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps a session while any thread that names it is not finished", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.writeSession(id(1));
    yield* t.saveThread("deleted", deleted, id(1));
    yield* t.saveThread("fork", open, id(1));
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), ALL);

    // A settled thread still names the small files.
    yield* t.saveThread("fork", settled(5), id(1));
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), SMALL);

    yield* t.saveThread("fork", deleted, id(1));
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("counts the three days again after a person opened the thread", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.writeSession(id(1));
    yield* t.saveThread("one", settled(9), id(1));
    yield* t.saveThread("one", { settledOverride: "active", unsettledAt: daysAgo(2) }, id(1));
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), ALL);
    yield* t.saveThread("one", settled(1), id(1));
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), ALL);
    yield* TestClock.adjust("2 days");
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), SMALL);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("waits for the live process of a deleted thread", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.writeSession(id(1));
    yield* t.saveThread("one", deleted, id(1));
    t.live.add("provider-session:one");
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), ALL);
    t.live.clear();
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("counts a session without a thread and never follows an id that is no UUID", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.writeSession(id(1));
    yield* t.writeSession(id(2));
    yield* t.writeSession("no-uuid");
    yield* t.saveThread("one", deleted, id(1));
    yield* t.saveThread("name", deleted, "no-uuid");
    yield* t.saveThread("parent", deleted, "..");
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), []);
    assert.deepEqual(t.files(id(2)), ALL);
    assert.deepEqual(t.files("no-uuid"), ALL);
    assert.deepEqual(t.logs, [
      [
        "Cleaned up the session files of finished Antigravity threads",
        {
          removedSessions: 1,
          removedBytes: 120 + LARGE,
          sessionsWithoutThread: 1,
          sessionsWithoutThreadBytes: 120 + LARGE,
        },
      ],
    ]);

    // A thread names the counted session now, so the next line does not count it again.
    t.logs.length = 0;
    yield* t.saveThread("two", settled(3), id(2));
    yield* t.pass;
    assert.deepInclude((t.logs[0] as ReadonlyArray<unknown>)[1], {
      removedSessions: 1,
      sessionsWithoutThread: 0,
      sessionsWithoutThreadBytes: 0,
    });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.each([
  { label: "deleted", state: deleted },
  { label: "settled", state: settled(3) },
])("never touches the target of a link in a $label session", ({ state }) =>
  Effect.gen(function* () {
    const t = yield* setup();
    const outside = yield* t.fs.makeTempDirectoryScoped({ prefix: "t3-agy-outside-" });
    const target = NodePath.join(outside, "keep.bin");
    yield* t.write(target, LARGE);
    yield* t.writeSession(id(1));
    // A junction needs no special right on Windows. Other systems make a normal link.
    NodeFS.symlinkSync(outside, t.brain(id(1), "scratch", "junction"), "junction");
    NodeFS.symlinkSync(
      outside,
      t.brain(id(1), ".system_generated", "logs", "junction"),
      "junction",
    );
    if ((yield* HostProcess.Platform) !== "win32") {
      NodeFS.symlinkSync(target, t.brain(id(1), "scratch", "link.bin"));
    }
    // The folder of a whole session can be a link too.
    yield* t.write(t.conversation(id(2)));
    NodeFS.symlinkSync(outside, t.brain(id(2)), "junction");
    yield* t.saveThread("one", state, id(1));
    yield* t.saveThread("two", state, id(2));
    yield* t.pass;
    assert.equal(NodeFS.statSync(target).size, LARGE);
    assert.isFalse(yield* t.fs.exists(t.conversation(id(1))));
    assert.isFalse(yield* t.fs.exists(t.brain(id(1), ".system_generated", "logs")));
    assert.isFalse(yield* t.fs.exists(t.conversation(id(2))));
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("still shows the work of a subagent after the pass cleaned its settled parent", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* makeProfile({ profile: t.profile, steps: () => [] });
    const writeRecord = (path: string, record: unknown) =>
      t.write(path).pipe(Effect.andThen(t.fs.writeFileString(path, JSON.stringify(record))));
    yield* writeRecord(t.brain(ROOT, ".system_generated", "subagents", `${CHILD}.json`), {
      conversationId: CHILD,
      subagentDescriptor: { role: LAUNCH.role },
      state: "SUBAGENT_STATE_ALIVE",
    });
    yield* writeRecord(t.brain(CHILD, ".system_generated", "messages", "launch.json"), {
      sender: ROOT,
      content: LAUNCH.prompt,
      sourceMetadata: {
        tool: {
          conversationId: ROOT,
          toolCall: {
            id: "call_child",
            name: "invoke_subagent",
            argumentsJson: JSON.stringify({ Role: LAUNCH.role, Prompt: LAUNCH.prompt }),
          },
        },
      },
    });
    yield* t.saveThread("parent", settled(3), ROOT);
    const readWork = readAntigravityChildWork({
      profileDirectory: t.profile,
      rootSessionId: ROOT,
      nativeTaskId: "call_child",
      launch: { title: LAUNCH.role, prompt: LAUNCH.prompt },
      siblings: [],
    });
    const before = yield* readWork;
    assert.equal(before[0]?.conversationId, CHILD);
    assert.isAbove(before[0]?.steps?.length ?? 0, 0);
    yield* t.pass;
    assert.isFalse(yield* t.fs.exists(t.conversation(ROOT)));
    assert.deepEqual(yield* readWork, before);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps the hourly pass after a defect and past a damaged thread row", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    yield* t.writeSession(id(1));
    yield* t.writeSession(id(2));
    yield* t.saveThread("one", settled(3), id(1));
    yield* t.saveThread("damaged", settled(3), id(2));
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET payload_json = '{'
      WHERE thread_id = 'thread:damaged'
    `;
    const failed = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    let checks = 0;
    const logger = Logger.make(({ message }) => {
      const text = String(Array.isArray(message) ? message[0] : message);
      if (text.startsWith("Failed")) Deferred.doneUnsafe(failed, Effect.void);
      if (text.startsWith("Cleaned")) Deferred.doneUnsafe(cleaned, Effect.void);
    });
    yield* Layer.build(AntigravitySessionCleanup.layerWorker).pipe(
      provideServices({
        isLive: () =>
          Effect.suspend(() => (checks++ === 0 ? Effect.die("defect") : Effect.succeed(false))),
      }),
      Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
    );
    // The first pass waits until the clients of a new server are back.
    yield* TestClock.adjust("4 minutes");
    assert.equal(checks, 0);
    yield* TestClock.adjust("1 minute");
    yield* Deferred.await(failed);
    assert.deepEqual(t.files(id(1)), ALL);
    yield* TestClock.adjust("1 hour");
    yield* Deferred.await(cleaned);
    assert.deepEqual(t.files(id(1)), SMALL);
    assert.deepEqual(t.files(id(2)), ALL);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps a session until the usage of its present database is saved", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    for (const n of [1, 2, 3, 4]) yield* t.writeSession(id(n));
    yield* t.saveThread("one", settled(3), id(1));
    yield* t.saveThread("two", deleted, id(2));
    yield* t.saveThread("three", deleted, id(3));
    yield* t.saveThread("four", deleted, id(4));
    t.live.add("provider-session:four");
    // The first save refuses session 2. Session 3 changes after it, so its second save refuses.
    t.refuseSave((sessionId, call) => sessionId === id(2) || (sessionId === id(3) && call > 1));
    yield* t.pass;
    assert.deepEqual(t.saves, [[id(1), id(2), id(3)], [id(1)], [id(3)]]);
    assert.deepEqual(t.files(id(1)), SMALL);
    assert.deepEqual(t.files(id(2)), ALL);
    assert.deepEqual(t.files(id(3)), ALL);
    assert.deepEqual(t.files(id(4)), ALL);

    t.refuseSave(() => false);
    t.live.clear();
    yield* t.pass;
    for (const n of [2, 3, 4]) assert.deepEqual(t.files(id(n)), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps each database that the pass could not list", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.writeSession(id(1));
    yield* t.writeSession(id(2));
    yield* t.saveThread("one", settled(3), id(1));
    yield* t.saveThread("two", deleted, id(2));
    let unreadable = true;
    yield* watchFileCalls((name, path) => {
      if (unreadable && name === "readdir" && path.endsWith("conversations")) {
        throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
      }
    });
    yield* t.pass;
    assert.deepEqual(t.saves, []);
    assert.deepEqual(t.files(id(1)), ALL);
    assert.deepEqual(t.files(id(2)), ALL);
    unreadable = false;
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), SMALL);
    assert.deepEqual(t.files(id(2)), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("leaves a file in use for the next pass", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.writeSession(id(1));
    yield* t.writeSession(id(2));
    yield* t.saveThread("one", settled(3), id(1));
    yield* t.saveThread("two", settled(3), id(2));
    yield* t.write(t.conversation(id(3)));
    yield* t.write(t.conversation(id(3), ".db-wal"));
    yield* t.write(t.conversation(id(3), ".meta"));
    yield* t.saveThread("three", settled(3), id(3));
    const inUse = new Set([
      t.conversation(id(1)),
      t.brain(id(2), "scratch", "deep", "download.bin"),
      t.conversation(id(3), ".db-wal"),
    ]);
    yield* watchFileCalls((name, path) => {
      if (name === "unlink" && [...inUse].some((file) => path.endsWith(file.slice(-60)))) {
        throw Object.assign(new Error("in use"), { code: "EBUSY" });
      }
    });
    yield* t.pass;
    // A held database means that a process still runs, so nothing of that session goes.
    assert.deepEqual(t.files(id(1)), ALL);
    assert.deepEqual(t.files(id(2)), [...SMALL, "brain/ID/scratch/deep/download.bin"].toSorted());
    // A `.meta` file without its database would let the adapter try a resume.
    assert.deepEqual(t.files(id(3)), ["conversations/ID.db-wal"]);
    inUse.clear();
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), SMALL);
    assert.deepEqual(t.files(id(2)), SMALL);
    assert.deepEqual(t.files(id(3)), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("goes on after a stop in the middle, then finds nothing with almost no work", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    for (const n of [1, 2, 3]) {
      yield* t.writeSession(id(n));
      yield* t.saveThread(`thread-${n}`, settled(3), id(n));
    }
    yield* t.fs.makeDirectory(t.brain(id(4)), { recursive: true });
    yield* t.saveThread("empty", settled(3), id(4));

    const reached = yield* Deferred.make<void>();
    const release = Promise.withResolvers<void>();
    const calls: Array<string> = [];
    let stopped = false;
    yield* watchFileCalls((name, path) => {
      calls.push(name);
      if (stopped || name !== "unlink" || !path.endsWith("transcript.jsonl")) return;
      stopped = true;
      Deferred.doneUnsafe(reached, Effect.void);
      return release.promise;
    });
    const first = yield* t.pass.pipe(Effect.forkChild);
    yield* Deferred.await(reached);
    yield* Fiber.interrupt(first);
    release.resolve();
    // The stop came inside the first session, so the other two are still complete.
    assert.lengthOf(
      [1, 2, 3].filter((n) => t.files(id(n)).length === ALL.length),
      2,
    );

    yield* t.pass;
    for (const n of [1, 2, 3]) assert.deepEqual(t.files(id(n)), SMALL);
    assert.isTrue(yield* t.fs.exists(t.brain(id(4))));

    calls.length = 0;
    t.logs.length = 0;
    t.saves.length = 0;
    let statements = 0;
    yield* t.pass.pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        statements += 1;
        return Effect.succeed(statement);
      }),
    );
    assert.equal(statements, 1);
    // One look at the profile and at its two folders. No session costs a call.
    assert.isAtMost(calls.length, 9);
    assert.deepEqual(t.logs, []);
    assert.deepEqual(t.saves, []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

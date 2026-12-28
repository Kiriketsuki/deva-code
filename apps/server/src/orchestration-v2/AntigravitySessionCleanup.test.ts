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
import { LAUNCH, ROOT, transcriptLines } from "../provider/acp/AntigravityChildWork.testkit.ts";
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
  readonly isLiveOrOpening: (sessionId: ProviderSessionId) => Effect.Effect<boolean>;
  readonly saveDatabases?: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>>;
}) => {
  const { isLiveOrOpening, saveDatabases = (paths) => Effect.succeed(new Set(paths)) } = services;
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
        isLiveOrOpening,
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
      isLiveOrOpening: (sessionId) => Effect.sync(() => live.has(sessionId)),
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
      .map((entry) => NodePath.relative(acp, NodePath.join(entry.parentPath, entry.name)))
      .map((path) => path.replaceAll("\\", "/"))
      // The second part names the session. The list of a parent also holds ids of others.
      .filter((path) => path.split("/")[1]?.split(".")[0] === sessionId)
      .map((path) => path.replace(sessionId, "ID"))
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
          unreadSubagentLists: 0,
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

it.effect("still names a subagent after the pass cleaned its transcript", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    const subagent = id(2);
    yield* t.writeSession(ROOT);
    yield* t.writeSession(subagent);
    // Only a real inbox counts, so the placeholder of the other tests goes.
    yield* t.fs.remove(t.brain(subagent, ".system_generated", "messages", "record.json"));
    yield* t.fs.writeFileString(
      t.brain(subagent, ".system_generated", "logs", "transcript.jsonl"),
      transcriptLines.map((line) => JSON.stringify(line)).join("\n"),
    );
    const writeRecord = (path: string, record: unknown) =>
      t.write(path).pipe(Effect.andThen(t.fs.writeFileString(path, JSON.stringify(record))));
    yield* writeRecord(t.brain(ROOT, ".system_generated", "subagents", `${subagent}.json`), {
      conversationId: subagent,
      subagentDescriptor: { role: LAUNCH.role },
      state: "SUBAGENT_STATE_ALIVE",
    });
    yield* writeRecord(t.brain(subagent, ".system_generated", "messages", "launch.json"), {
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
    assert.equal(before[0]?.conversationId, subagent);
    assert.isAbove(before[0]?.steps?.length ?? 0, 0);
    yield* t.pass;
    assert.isFalse(yield* t.fs.exists(t.conversation(ROOT)));
    assert.isFalse(yield* t.fs.exists(t.conversation(subagent)));
    assert.deepEqual(yield* readWork, [{ ...before[0]!, steps: null }]);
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
        isLiveOrOpening: () =>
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

/** Writes `<parent>` with a list that names each subagent, as the runtime does. */
const listSubagents = (
  t: Effect.Success<ReturnType<typeof setup>>,
  parent: string,
  ...subagents: ReadonlyArray<string>
) =>
  Effect.forEach(subagents, (subagent) =>
    t.write(t.brain(parent, ".system_generated", "subagents", `${subagent}.json`)),
  );
const MESSAGES = "brain/ID/.system_generated/messages/record.json";
const lists = (...subagents: ReadonlyArray<string>) =>
  subagents.map((subagent) => `brain/ID/.system_generated/subagents/${subagent}.json`);

it.effect("cleans the subagents of a settled thread and keeps their inbox", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    for (const n of [1, 2, 3]) yield* t.writeSession(id(n));
    // Thread, subagent, and a subagent of the subagent.
    yield* t.saveThread("top", settled(2), id(1));
    yield* listSubagents(t, id(1), id(2));
    yield* listSubagents(t, id(2), id(3));
    yield* t.pass;
    assert.deepEqual(t.files(id(3)), ALL);

    yield* TestClock.adjust("1 day");
    t.live.add("provider-session:top");
    yield* t.pass;
    assert.deepEqual(t.files(id(3)), ALL);
    assert.deepEqual(t.logs, []);

    t.live.clear();
    yield* t.pass;
    assert.deepEqual(t.saves[0], [id(3), id(2), id(1)]);
    assert.sameMembers([...t.files(id(1))], [...SMALL, ...lists(id(2))]);
    assert.sameMembers([...t.files(id(3))], [...SMALL, MESSAGES]);
    t.saves.length = 0;
    yield* t.pass;
    assert.deepEqual(t.saves, []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("removes the subagents of a deleted thread before their proof", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    for (const n of [1, 2, 3]) yield* t.writeSession(id(n));
    yield* t.saveThread("top", deleted, id(1));
    yield* listSubagents(t, id(1), id(2));
    yield* listSubagents(t, id(2), id(3));
    // The usage of the last one is not saved, so both sessions above it wait with their lists.
    t.refuseSave((sessionId) => sessionId === id(3));
    yield* t.pass;
    assert.deepEqual(t.files(id(3)), ALL);
    assert.include(t.files(id(2)), lists(id(3))[0]);
    assert.include(t.files(id(1)), lists(id(2))[0]);
    t.refuseSave(() => false);
    yield* t.pass;
    for (const n of [1, 2, 3]) assert.deepEqual(t.files(id(n)), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps a subagent without a sure proof of a finished owner", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    for (const n of [1, 2, 3, 4, 5, 6]) yield* t.writeSession(id(n));
    yield* t.saveThread("deleted", deleted, id(1));
    yield* t.saveThread("open", open, id(2));
    // Two threads name session 3, and one of them is open. Sessions 4 and 5 name only each other.
    yield* listSubagents(t, id(1), id(3), id(6));
    yield* listSubagents(t, id(2), id(3));
    yield* listSubagents(t, id(4), id(5));
    yield* listSubagents(t, id(5), id(4));
    // The list of the open thread cannot be read, so it could also name session 6.
    let unreadable = "";
    yield* watchFileCalls((name, path) => {
      if (unreadable !== "" && name === "readdir" && path.includes(unreadable)) {
        if (path.endsWith("subagents")) throw Object.assign(new Error("denied"), { code: "EIO" });
      }
    });
    unreadable = id(2);
    yield* t.pass;
    for (const n of [3, 4, 5, 6]) assert.includeMembers(t.files(id(n)), ALL);
    assert.include(t.files(id(1)), lists(id(6))[0]);

    // Without the list of the deleted thread itself, nobody knows what the removal would lose.
    unreadable = id(1);
    yield* t.pass;
    assert.include(t.files(id(1)), lists(id(6))[0]);
    assert.deepInclude((t.logs.at(-1) as ReadonlyArray<unknown>)[1], { unreadSubagentLists: 1 });

    unreadable = "";
    yield* t.pass;
    assert.deepEqual(t.files(id(1)), []);
    assert.deepEqual(t.files(id(6)), []);
    for (const n of [2, 3, 4, 5]) assert.includeMembers(t.files(id(n)), ALL);
    assert.deepInclude((t.logs.at(-1) as ReadonlyArray<unknown>)[1], { sessionsWithoutThread: 2 });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("removes a deep tree, and keeps the proof of a subagent with two deleted parents", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    const deep = [1, 2, 3, 4, 5, 6, 7].map(id);
    for (const sessionId of [...deep, id(8)]) yield* t.writeSession(sessionId);
    yield* t.saveThread("top", deleted, id(1));
    for (const [index, sessionId] of deep.slice(1).entries()) {
      yield* listSubagents(t, deep[index]!, sessionId);
    }
    yield* t.saveThread("second", deleted, id(8));
    yield* listSubagents(t, id(8), id(7));
    t.refuseSave((sessionId) => sessionId === id(7));
    yield* t.pass;
    // Both lists that name the last session wait for it.
    assert.include(t.files(id(6)), lists(id(7))[0]);
    assert.include(t.files(id(8)), lists(id(7))[0]);
    t.refuseSave(() => false);
    yield* t.pass;
    for (const sessionId of [...deep, id(8)]) assert.deepEqual(t.files(sessionId), []);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("removes nothing while a damaged provider row can hide an open thread", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    const sql = yield* SqlClient.SqlClient;
    for (const n of [1, 2, 3]) yield* t.writeSession(id(n));
    // Two threads name session 1. A finished parent lists session 3 of an open thread.
    yield* t.saveThread("deleted", deleted, id(1));
    yield* t.saveThread("open-1", open, id(1));
    yield* t.saveThread("parent", deleted, id(2));
    yield* listSubagents(t, id(2), id(3));
    yield* t.saveThread("open-3", open, id(3));
    const rows = yield* sql<{ readonly id: string; readonly payload: string }>`
      SELECT provider_thread_id AS "id", payload_json AS "payload"
      FROM orchestration_v2_projection_provider_threads
      WHERE thread_id IN ('thread:open-1', 'thread:open-3')
    `;
    const setPayload = (rowId: string, payload: string) => sql`
      UPDATE orchestration_v2_projection_provider_threads SET payload_json = ${payload}
      WHERE provider_thread_id = ${rowId}
    `;
    assert.lengthOf(rows, 2);
    for (const { id: rowId, payload } of rows) {
      yield* setPayload(rowId, "{");
      yield* t.pass;
      for (const n of [1, 2, 3]) assert.includeMembers(t.files(id(n)), ALL);
      assert.lengthOf(t.logs, 1);
      assert.include(String((t.logs[0] as ReadonlyArray<unknown>)[0]), "damaged");
      t.logs.length = 0;
      yield* setPayload(rowId, payload);
    }
    yield* t.pass;
    assert.includeMembers(t.files(id(1)), ALL);
    assert.deepEqual(t.files(id(2)), []);
    assert.includeMembers(t.files(id(3)), ALL);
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

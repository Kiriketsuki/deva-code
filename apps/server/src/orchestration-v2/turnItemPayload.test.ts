import { assert, it } from "@effect/vitest";
import {
  type OrchestrationV2TurnItem,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";

import {
  makeDynamicToolItem,
  makePersistenceLayers,
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { encodeThreadHistoryCursor } from "./threadHistoryPaging.ts";

const { layerAll } = makePersistenceLayers();

const source = ThreadId.make("thread:compress-source");
const fork = ThreadId.make("thread:compress-fork");
const runId = RunId.make("run:compress");
const itemId = (key: string) => TurnItemId.make(`turn-item:compress:${key}`);
const attachmentId = (key: string) =>
  `thread-compress-source-00000000-0000-4000-8000-${key.padStart(12, "0")}`;

// Quotes, a line break, an escape and wide characters: each changes its length in JSON or UTF-8.
const longText = (key: string) =>
  Array.from({ length: 300 }, (_, line) => `${key} ${line} "größe" \u001b[0m 語 🚀\n`).join("");

type ItemOf<T extends OrchestrationV2TurnItem["type"]> = Extract<
  OrchestrationV2TurnItem,
  { readonly type: T }
>;

const makeItems = (now: DateTime.Utc) => {
  // The store numbers the items of run 1 from here.
  let ordinal = 1_000_000;
  const base = (key: string) => ({
    ...makeDynamicToolItem(source, itemId(key), now),
    runId,
    ordinal: ++ordinal,
  });
  const command = (key: string, fields: Partial<ItemOf<"command_execution">>) => {
    const { toolName: _toolName, input: _input, output: _output, ...rest } = base(key);
    return { ...rest, type: "command_execution" as const, input: key, ...fields };
  };
  const text = (key: string) => {
    const { toolName: _toolName, input: _input, output: _output, ...rest } = base(key);
    return rest;
  };
  /** Items that the pass must compress, then items that must keep their complete text. */
  const compressed: ReadonlyArray<OrchestrationV2TurnItem> = [
    command("command", { input: `build ${"x".repeat(200)} --all`, output: longText("command") }),
    command("failed-command", { status: "failed", exitCode: 1, output: longText("failed") }),
    { ...base("tool-object"), output: { content: [{ type: "text", text: longText("object") }] } },
    { ...base("tool-text"), output: longText("text") },
    { ...base("tool-no-name"), toolName: null, output: longText("no name") },
    { ...text("reasoning"), type: "reasoning", text: longText("reasoning"), streaming: false },
    {
      ...text("file-change"),
      type: "file_change",
      fileName: "src/app.ts",
      diffStr: longText("diff"),
    },
  ];
  const complete: ReadonlyArray<OrchestrationV2TurnItem> = [
    { ...base("tool-small"), output: "small" },
    { ...base("tool-running"), status: "running", output: longText("running") },
    command("workspace", { input: "Preparing workspace", output: longText("workspace") }),
    {
      ...base("tool-render"),
      toolName: "mcp__deva-code__html_render",
      input: { html: longText("render") },
      output: { htmlRender: { attachmentId: attachmentId("1"), title: "Page", height: 300 } },
    },
    {
      ...base("tool-sent-message"),
      toolName: "mcp__deva-code__send_to_user",
      output: { sentMessage: longText("sent") },
    },
    {
      ...base("tool-recording"),
      toolName: "mcp__deva-code__preview_recording_stop",
      output: longText("recording"),
    },
    {
      ...text("answer"),
      type: "assistant_message",
      messageId: MessageId.make("message:compress:answer"),
      text: longText("needle answer"),
      streaming: false,
    },
    // For a run with an empty reply, the search also reads the tool items.
    {
      ...text("empty-answer"),
      type: "assistant_message",
      messageId: MessageId.make("message:compress:empty-answer"),
      text: "",
      streaming: false,
    },
    // An old notice holds a cut command. Its reader finds the whole one in the run's commands.
    {
      ...text("notice"),
      type: "notification",
      source: { kind: "command" },
      outcome: "completed",
      summary: `Command "build ${"x".repeat(100)}…" finished`,
    },
  ];
  return { compressed, complete };
};

const seed = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const items = makeItems(now);
  const sql = yield* SqlClient.SqlClient;
  // The thread search needs the project of its thread.
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES
      (${`project:${source}`}, 'App', '/work/app', '[]', '1970-01-01', '1970-01-01'),
      (${`project:${fork}`}, 'App', '/work/app', '[]', '1970-01-01', '1970-01-01')
  `;
  yield* sink.write({ events: [threadCreatedEvent("event:source", makeThread(source, now))] });
  yield* sink.write({
    events: [runEvent("event:run", "run.created", makeRun(source, runId, now))],
  });
  for (const item of [...items.compressed, ...items.complete]) {
    yield* sink.write({ events: [turnItemUpdatedEvent(`event:${item.id}`, item)] });
  }
  yield* sink.write({
    events: [
      threadCreatedEvent(
        "event:fork",
        makeThread(fork, now, {
          lineage: { rootThreadId: source, parentThreadId: source, relationshipToParent: "fork" },
          forkedFrom: { type: "run", threadId: source, runId },
        }),
      ),
    ],
  });
  return items;
});

const compress = Effect.flatMap(ProjectionMaintenance.ProjectionMaintenanceV2, (maintenance) =>
  maintenance.compressTurnItems(),
);

const compressedIds = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly id: string }>`
    SELECT turn_item_id AS id FROM orchestration_v2_projection_turn_items
    WHERE payload_zstd IS NOT NULL ORDER BY ordinal
  `,
).pipe(Effect.map((rows) => rows.map((row) => row.id)));

/** What every reader of a tool item's stored text returns. */
const readEverything = Effect.fnUntraced(function* (items: ReadonlyArray<OrchestrationV2TurnItem>) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const last = items.at(-1)!;
  const cursor = encodeThreadHistoryCursor({
    snapshotSequence: 0,
    sourceThreadId: source,
    sourceItemId: last.id,
    position: last.ordinal,
  });
  const types = [...new Set(items.map((item) => item.type))];
  const perThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    return {
      projection: yield* store.getThreadProjection(threadId),
      window: yield* store.getThreadSnapshotWindow(threadId, { rowLimit: 50 }),
      deferred: yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 50,
        userTurnLimit: 2,
        deferWork: "turn",
      }),
      timeline: yield* store.getTimelinePage(threadId, { view: "activity", limit: 50 }),
      search: yield* store.searchThread({ threadId, query: "needle" }),
    };
  });
  let cost = 0;
  yield* store.sumTurnStartHistory(source, (item) => (cost += JSON.stringify(item).length));
  return {
    source: yield* perThread(source),
    fork: yield* perThread(fork),
    history: yield* store.getThreadHistoryPage(source, cursor),
    work: yield* store.getThreadHistoryPage(source, cursor, items[0]!.id, undefined, "work"),
    turnStart: yield* store.getTurnStartContext(source, runId),
    turnStartHistory: yield* store.getTurnStartHistory(source),
    handoff: yield* store.getHandoffItems(source),
    providerSwitch: yield* store.getProviderSwitchHistory(source),
    cost,
    tail: yield* store.getTurnItemTail(source, { runIds: [runId], types, limit: 50 }),
    exportFloor: yield* store.getTranscriptByteFloor(source, 1_000),
    exportFits: yield* store.getTranscriptByteFloor(source, 100_000_000),
    items: yield* Effect.forEach(items, (item) =>
      store.getTurnItem({ threadId: source, itemId: item.id }),
    ),
    attachments: yield* store.getThreadAttachmentIds(source),
    unreadable: yield* store.getUnreadableThreadIds(),
  };
});

it.effect("every reader returns the same data before and after old tool items are compressed", () =>
  Effect.gen(function* () {
    const { compressed, complete } = yield* seed;
    const items = [...compressed, ...complete];
    const before = yield* readEverything(items);
    assert.deepEqual(before.items.slice(0, compressed.length), [...compressed]);
    assert.deepEqual(before.attachments, [attachmentId("1")]);
    assert.isAbove(before.exportFloor, 10_000);
    assert.deepEqual(before.unreadable, []);

    yield* TestClock.adjust("23 hours");
    assert.equal(yield* compress, 0);
    yield* TestClock.adjust("1 hour");
    assert.equal(yield* compress, compressed.length);

    assert.deepEqual(
      yield* compressedIds,
      compressed.map((item) => item.id),
    );
    assert.deepEqual(yield* readEverything(items), before);
    assert.equal(yield* compress, 0);
  }).pipe(Effect.provide(layerAll)),
);

it.effect("a new state of a compressed item replaces the compressed text", () =>
  Effect.gen(function* () {
    const { compressed } = yield* seed;
    const sink = yield* EventSink.EventSinkV2;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* TestClock.adjust("1 day");
    yield* compress;
    const expected = compressed[0]!;
    const updated = { ...expected, title: "Changed", updatedAt: yield* DateTime.now };

    // The comparison with the stored text also holds for a compressed item.
    const events = [turnItemUpdatedEvent("event:changed", updated)];
    const stale = yield* sink.writeIfTurnItemUnchanged({ expected: updated, events });
    assert.isFalse(stale.committed);
    const written = yield* sink.writeIfTurnItemUnchanged({ expected, events });
    assert.isTrue(written.committed);

    assert.notInclude(yield* compressedIds, expected.id);
    assert.deepEqual(yield* store.getTurnItem({ threadId: source, itemId: expected.id }), updated);
  }).pipe(Effect.provide(layerAll)),
);

it.effect("a pass that stops goes on later, past a recent item and a row it cannot read", () =>
  Effect.gen(function* () {
    const { compressed } = yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (
        'turn-item:compress:damaged', 'thread:other', 1, 'reasoning', 'completed',
        '1970-01-01T00:00:00.000Z', ${`{"text":"${"x".repeat(9_000)}`}
      )
    `;
    yield* TestClock.adjust("1 day");
    const recent = compressed[2]!;
    const updated = { ...recent, updatedAt: yield* DateTime.now };
    yield* sink.write({ events: [turnItemUpdatedEvent("event:recent", updated)] });

    const failSecond: Statement.Transformer = (statement) =>
      statement.compile()[1].includes(2) && statement.compile()[0].includes("SET payload_zstd")
        ? Effect.die("interrupted")
        : Effect.succeed(statement);
    const exit = yield* compress.pipe(
      Effect.provideService(Statement.CurrentTransformer, failSecond),
      Effect.exit,
    );
    assert.equal(exit._tag, "Failure");
    assert.deepEqual(yield* compressedIds, [], "a stopped page leaves no part of itself");

    assert.equal(yield* compress, compressed.length - 1);
    assert.notInclude(yield* compressedIds, recent.id);
    // The recent item is a day old now, and the saved position is still before it.
    yield* TestClock.adjust("1 day");
    assert.equal(yield* compress, 1);
    assert.lengthOf(yield* compressedIds, compressed.length);
  }).pipe(Effect.provide(layerAll)),
);

it.effect("an item that changes between the read and the write of a page keeps its new text", () =>
  Effect.gen(function* () {
    const { compressed } = yield* seed;
    const sink = yield* EventSink.EventSinkV2;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* TestClock.adjust("1 day");
    const changed = { ...compressed[0]!, title: "Changed", updatedAt: yield* DateTime.now };
    const writeChange = yield* Effect.cached(
      Effect.orDie(sink.write({ events: [turnItemUpdatedEvent("event:changed", changed)] })),
    );
    const changeFirst: Statement.Transformer = (statement) =>
      statement.compile()[0].includes("SET payload_zstd")
        ? Effect.as(writeChange, statement)
        : Effect.succeed(statement);
    const count = yield* compress.pipe(
      Effect.provideService(Statement.CurrentTransformer, changeFirst),
    );
    assert.equal(count, compressed.length - 1);
    assert.notInclude(yield* compressedIds, changed.id);
    assert.deepEqual(yield* store.getTurnItem({ threadId: source, itemId: changed.id }), changed);
  }).pipe(Effect.provide(layerAll)),
);

it.effect("the pass leaves out another item that takes over the rowid of a selected one", () =>
  Effect.gen(function* () {
    const { compressed } = yield* seed;
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.adjust("1 day");
    const takeOver = yield* Effect.cached(
      Effect.orDie(sql`
        UPDATE orchestration_v2_projection_turn_items SET turn_item_id = 'turn-item:compress:other'
        WHERE turn_item_id = ${compressed[0]!.id}
      `),
    );
    const replaceFirst: Statement.Transformer = (statement) =>
      statement.compile()[0].includes("zstd(CAST(item.payload_json")
        ? Effect.as(takeOver, statement)
        : Effect.succeed(statement);
    const count = yield* compress.pipe(
      Effect.provideService(Statement.CurrentTransformer, replaceFirst),
    );
    assert.equal(count, compressed.length - 1);
    assert.notInclude(yield* compressedIds, "turn-item:compress:other");
  }).pipe(Effect.provide(layerAll)),
);

it.effect("a damaged compressed text fails its own thread only", () =>
  Effect.gen(function* () {
    const { compressed } = yield* seed;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.adjust("1 day");
    yield* compress;
    yield* sql`
      UPDATE orchestration_v2_projection_turn_items SET payload_zstd = x'00010203'
      WHERE turn_item_id = ${compressed[0]!.id}
    `;
    assert.deepEqual(yield* store.getUnreadableThreadIds(), [fork, source]);
    const damaged = yield* Effect.exit(
      store.getTurnItem({ threadId: source, itemId: compressed[0]!.id }),
    );
    assert.equal(damaged._tag, "Failure");
    const other = yield* store.getTurnItem({ threadId: source, itemId: compressed[1]!.id });
    assert.deepEqual(other, compressed[1]);
  }).pipe(Effect.provide(layerAll)),
);

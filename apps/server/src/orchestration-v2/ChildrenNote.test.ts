import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  IsoDateTime,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ThreadPullRequestLink,
  TurnItemId,
} from "@deva/contracts";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import {
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { OrchestrationEffectWorkerV2 } from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const projectId = ProjectId.make("project:children-note");
const parentId = ThreadId.make("thread:children-note:parent");
const childId = ThreadId.make("thread:children-note:child");
const start = DateTime.makeUnsafe("2026-12-29T12:00:00.000Z");
const isoStart = IsoDateTime.make("2026-12-29T12:00:00.000Z");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const HEADER = "Server note. Your children that ended over an hour ago:";

const makeHarness = (captured: Ref.Ref<ReadonlyArray<CapturedTurn>>) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const worker = yield* OrchestrationEffectWorkerV2;
    const sql = yield* SqlClient.SqlClient;
    let sequence = 0;
    const nextId = (label: string) => `children-note:${label}:${(sequence += 1)}`;
    const thread = (threadId: ThreadId) =>
      orchestrator
        .getThreadProjection(threadId)
        .pipe(Effect.map((projection) => projection.thread));

    /** Writes a run that an agent asked for. It ended some hours ago, or it still works. */
    const run = Effect.fnUntraced(function* (
      threadId: ThreadId,
      ordinal: number,
      status: OrchestrationV2Run["status"] = "completed",
      hoursAgo = 2,
    ) {
      const at = DateTime.subtract(yield* DateTime.now, { hours: hoursAgo });
      const ended = status !== "running" && status !== "queued";
      const entry = makeRun(threadId, RunId.make(`${threadId}:run:${ordinal}`), at, {
        ordinal,
        status,
        startedAt: status === "queued" ? null : at,
        completedAt: ended ? at : null,
      });
      yield* sink.write({
        events: [
          messageUpdatedEvent(
            nextId("request"),
            makeMessage(threadId, entry.userMessageId!, at, {
              role: "user",
              runId: entry.id,
              createdBy: "agent",
              creationSource: "mcp",
            }),
          ),
          runEvent(nextId("run"), "run.created", entry),
        ],
      });
      return entry.id;
    });
    /** A child of the parent. Its only run ended two hours ago. */
    const child = Effect.fnUntraced(function* (
      threadId: ThreadId,
      overrides: Partial<OrchestrationV2AppThread> = {},
      status: OrchestrationV2Run["status"] = "completed",
      hoursAgo = 2,
    ) {
      const at = DateTime.subtract(yield* DateTime.now, { hours: 3 });
      yield* sink.write({
        events: [
          threadCreatedEvent(
            nextId("thread"),
            makeThread(threadId, at, {
              projectId,
              title: "Build: part",
              createdBy: "agent",
              creationSource: "mcp",
              hierarchyParentThreadId: parentId,
              ...overrides,
            }),
          ),
        ],
      });
      return yield* run(threadId, 1, status, hoursAgo);
    });
    const patch = Effect.fnUntraced(function* (
      threadId: ThreadId,
      values: Partial<OrchestrationV2AppThread>,
    ) {
      yield* sink.write({
        events: [
          {
            id: EventId.make(nextId("patch")),
            type: "thread.metadata-updated",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: { ...(yield* thread(threadId)), ...values },
          },
        ],
      });
    });
    /** The settle that the sweep of each minute sends after the quiet hour. */
    const settleByHour = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
      yield* orchestrator.dispatch({
        type: "thread.auto-settle",
        commandId: CommandId.make(`server:quiet-settle:${threadId}:${nextId("settle")}`),
        threadId,
        snapshotAt: yield* DateTime.now,
        expectedLatestRunId: runId,
      });
    });
    let turns = 0;
    /** Sends a message to the parent and waits for the end of its turn. Returns the prompt. */
    const send = Effect.fnUntraced(function* (text: string) {
      turns += 1;
      const ordinal = turns;
      yield* TestClock.adjust("1 second");
      const before = (yield* Ref.get(captured)).length;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(nextId("send")),
        messageId: MessageId.make(nextId("message")),
        threadId: parentId,
        text,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      yield* orchestrator.streamDomainEventsFrom(0).pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.threadId === parentId &&
            event.payload.ordinal === ordinal &&
            (event.payload.status === "completed" || event.payload.status === "failed"),
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      // The end of a turn schedules work that must end before the next turn.
      yield* worker.drain();
      return (yield* Ref.get(captured))
        .slice(before)
        .map((entry) => entry.text)
        .join("\n");
    });
    /** One turn of the parent that the provider accepts. */
    const turn = Effect.fnUntraced(function* () {
      const prompt = yield* send("Go on");
      assert.include(prompt, "Go on");
      return prompt;
    });
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(nextId("create")),
      threadId: parentId,
      projectId,
      title: "Owner: sample",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    return { orchestrator, sql, sink, nextId, run, child, patch, settleByHour, send, turn };
  });
type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

const withServer = <A, E, R>(
  body: (harness: Harness) => Effect.Effect<A, E, R>,
  change: (
    adapter: ProviderAdapter.ProviderAdapter["Service"],
  ) => ProviderAdapter.ProviderAdapter["Service"] = (adapter) => adapter,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(start));
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const adapter = change(makeCapturingCodexAdapter(captured, { modelSelection, response: "ok" }));
    const layer = Layer.mergeAll(
      SqlitePersistence.layerMemory,
      NodeServices.layer,
      NodeCrypto.layer,
      ProviderReplayHarness.layerWithRegistry(
        { name: "children-note" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
      ),
    );
    return yield* makeHarness(captured).pipe(Effect.flatMap(body), Effect.provide(layer));
  }).pipe(Effect.scoped);

/** The lines of the note in a prompt, without the header. */
const linesOf = (prompt: string) =>
  prompt.includes(HEADER)
    ? prompt
        .slice(prompt.indexOf(HEADER))
        .split("\n")
        .filter((line) => line.startsWith("- "))
    : [];

const link = (overrides: Partial<ThreadPullRequestLink>): ThreadPullRequestLink => ({
  host: "github.com",
  repository: "sample-org/app",
  number: PositiveInt.make(7),
  url: "https://github.com/sample-org/app/pull/7",
  source: "created",
  linkedAt: isoStart,
  snapshot: {
    state: "open",
    title: "Change the app",
    headBranch: "feature/7",
    baseBranch: "main",
    isDraft: false,
    updatedAt: isoStart,
    syncedAt: isoStart,
    headSha: "deadbeef1234",
    checksState: "passing",
  },
  stack: null,
  ...overrides,
});
const openCard = ({ sql }: Harness) => sql`
  INSERT INTO coordinator_needs_you_items
    (item_id, thread_id, title, summary, category, priority, options_json, status,
     created_at, updated_at)
  VALUES ('card:1', ${childId}, 'Pick', '', 'ui', 'normal', '[]', 'open',
    ${isoStart}, ${isoStart})
`;
const bindSchedule = ({ sql }: Harness) => sql`
  INSERT INTO scheduled_tasks
    (task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
     workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
     created_by, creation_source, created_at, updated_at, last_run_status, run_count)
  VALUES ('task:1', 'Check', 'Check', 1, '{}', ${projectId}, ${childId}, '{}', '{}',
    'full-access', 'default', 'agent', 'mcp', ${isoStart}, ${isoStart}, 'never', 0)
`;

describe("the note about finished children", () => {
  const holds: ReadonlyArray<{
    readonly name: string;
    readonly set: (
      harness: Harness,
    ) => Effect.Effect<
      unknown,
      SqlError.SqlError | Effect.Error<ReturnType<Harness["child"] | Harness["patch"]>>
    >;
    readonly line: string;
  }> = [
    { name: "a question card", set: openCard, line: "has an open question. Answer or dismiss it." },
    {
      name: "a link that waits for a person",
      set: ({ sink, nextId }) =>
        sink.write({
          events: [
            turnItemUpdatedEvent(nextId("link"), {
              id: TurnItemId.make("item:link"),
              type: "link_request",
              threadId: childId,
              runId: RunId.make(`${childId}:run:1`),
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "waiting",
              title: "Sign in",
              startedAt: start,
              completedAt: null,
              updatedAt: start,
              reason: "Sign in on the other machine",
              linkStatus: "pending",
            }),
          ],
        }),
      line: "has an open question. Answer or dismiss it.",
    },
    {
      name: "a schedule",
      set: bindSchedule,
      line: "has its own schedule. End it if the work is done.",
    },
    {
      name: "a wait",
      set: ({ sql }) => sql`
        INSERT INTO coordinator_wait_items
          (item_id, thread_id, label, kind, target_key, status, created_at, updated_at)
        VALUES ('wait:1', ${childId}, 'deploy', 'external', 'deploy', 'open',
          ${isoStart}, ${isoStart})
      `,
      line: "has an open wait. Resolve or cancel it.",
    },
    {
      name: "a queued message",
      set: ({ run }) => run(childId, 2, "queued"),
      line: "has queued messages. Send or cancel them.",
    },
    {
      name: "an open child that does not work",
      set: ({ child }) =>
        child(ThreadId.make("thread:grandchild"), { hierarchyParentThreadId: childId }),
      line: "has an open child. Settle that child first.",
    },
    {
      name: "an open pull request",
      set: ({ patch }) => patch(childId, { pullRequests: [link({})] }),
      line: "has an open pull request. Get it merged or closed.",
    },
    {
      name: "a pull request watch",
      set: ({ patch }) =>
        patch(childId, {
          pullRequests: [
            link({
              source: "agent",
              watch: {
                startedAt: isoStart,
                headSha: "deadbeef1234",
                failedChecks: [],
                passed: true,
                passedChecks: ["ci"],
                remarksThrough: isoStart,
                remarkIds: [],
                conflicting: false,
                wakes: 0,
              },
            }),
          ],
        }),
      line: "watches a pull request. End the watch if it is done.",
    },
    {
      name: "the policy of an Orch",
      set: ({ patch }) => patch(childId, { hierarchyRole: "orch" }),
      line: "is finished. Settle it or give it work.",
    },
  ];
  it.effect.each(holds)("names a child with $name in one turn only", ({ set, line }) =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.child(childId);
        yield* set(harness);
        assert.deepEqual(linesOf(yield* harness.turn()), [`- "Build: part" ${line}`]);
        assert.notInclude(yield* harness.turn(), "Server note");
      }),
    ),
  );

  it.effect("names the child again for another reason and for a new run", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.child(childId);
        yield* openCard(harness);
        assert.lengthOf(linesOf(yield* harness.turn()), 1);
        yield* bindSchedule(harness);
        assert.lengthOf(linesOf(yield* harness.turn()), 0);
        yield* harness.sql`UPDATE coordinator_needs_you_items SET status = 'dismissed'`;
        assert.include(linesOf(yield* harness.turn())[0], "has its own schedule.");
        yield* harness.run(childId, 2);
        assert.include(linesOf(yield* harness.turn())[0], "has its own schedule.");
        assert.lengthOf(linesOf(yield* harness.turn()), 0);
      }),
    ),
  );

  it.effect("names no child that works, is protected, is too young or belongs to a person", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const { child, patch, run } = harness;
        const id = (name: string) => ThreadId.make(`thread:${name}`);
        const holdBack = (threadId: ThreadId) => patch(threadId, { pullRequests: [link({})] });
        yield* child(id("no-hold"));
        yield* child(id("young"), {}, "completed", 0.5);
        yield* child(id("at-work"));
        yield* run(id("at-work"), 2, "running");
        yield* child(id("waits-for-its-child"));
        yield* child(id("busy"), { hierarchyParentThreadId: id("waits-for-its-child") }, "running");
        yield* child(id("pinned"), { pinnedAt: start });
        yield* child(id("made-active"), { settledOverride: "active" });
        yield* child(id("snoozed"), {
          snoozedAt: start,
          snoozedUntil: DateTime.add(start, { hours: 5 }),
        });
        yield* child(id("owner"), { hierarchyRole: "owner" });
        yield* child(id("resumes-by-itself"), {
          limitRecovery: {
            runId: RunId.make("run:limited"),
            resetAt: IsoDateTime.make("2026-12-30T12:00:00.000Z"),
            autoResume: true,
          },
        });
        yield* child(id("delegated"), {
          delegatedFrom: {
            environmentId: EnvironmentId.make("environment:other"),
            threadId: id("elsewhere"),
            title: "Elsewhere",
          },
        });
        yield* child(id("no-automatic-settle"), { autoSettleDisabledAt: start });
        yield* child(id("of-a-person"), { createdBy: "user", creationSource: "web" });
        yield* child(id("of-another-parent"), { hierarchyParentThreadId: id("elsewhere") });
        for (const name of [
          "young",
          "at-work",
          "pinned",
          "made-active",
          "snoozed",
          "owner",
          "resumes-by-itself",
          "delegated",
          "no-automatic-settle",
          "of-a-person",
          "of-another-parent",
        ]) {
          yield* holdBack(id(name));
        }
        yield* child(id("orch"), { hierarchyRole: "orch" });
        yield* child(id("held"), { hierarchyParentThreadId: id("orch") });
        yield* child(id("named"), { title: "Named" });
        yield* holdBack(id("named"));
        assert.deepEqual(linesOf(yield* harness.turn()), [
          '- "Named" has an open pull request. Get it merged or closed.',
        ]);
      }),
    ),
  );

  it.effect("names the children that the hour settled, only in the next turn", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const ids = ["completed", "failed", "interrupted"] as const;
        assert.notInclude(yield* harness.turn(), "Server note");
        for (const status of ids) {
          const threadId = ThreadId.make(`thread:${status}`);
          yield* harness.settleByHour(
            threadId,
            yield* harness.child(threadId, { title: status }, status),
          );
        }
        // The settle and the time after it start no turn of the parent.
        yield* TestClock.adjust("2 hours");
        const { runs } = yield* harness.orchestrator.getThreadProjection(parentId);
        assert.lengthOf(runs, 1);
        assert.sameMembers(linesOf(yield* harness.turn()), [
          '- "completed" is settled. Read its result if you need it.',
          '- "failed" failed and is settled. Read its error if needed.',
          '- "interrupted" was stopped and is settled. Read it if needed.',
        ]);
        assert.notInclude(yield* harness.turn(), "Server note");
      }),
    ),
  );

  it.effect(
    "does not name a settled child whose result reached the parent, or that others settled",
    () =>
      withServer((harness) =>
        Effect.gen(function* () {
          const noticed = ThreadId.make("thread:noticed");
          const reported = ThreadId.make("thread:reported");
          const settledByHand = ThreadId.make("thread:settled-by-hand");
          const noticedRun = yield* harness.child(noticed);
          const reportedRun = yield* harness.child(reported);
          yield* harness.child(settledByHand);
          yield* harness.sql`
          INSERT INTO orchestration_v2_event_deliveries
            (delivery_id, dedupe_key, subscriber_thread_id, source_thread_id, event_type,
             bus_event_id, payload_json, status, available_at, created_at)
          VALUES ('delivery:1', 'delivery:1', ${parentId}, ${noticed}, 'thread.run_completed',
            'event:1', ${JSON.stringify({ runId: noticedRun })}, 'dispatched',
            ${isoStart}, ${isoStart})
        `;
          yield* harness.sink.write({
            events: [
              messageUpdatedEvent(
                harness.nextId("report"),
                makeMessage(parentId, MessageId.make("message:report"), start, {
                  role: "user",
                  createdBy: "agent",
                  creationSource: "mcp",
                  senderThreadId: reported,
                }),
              ),
            ],
          });
          yield* harness.settleByHour(noticed, noticedRun);
          yield* harness.settleByHour(reported, reportedRun);
          yield* harness.orchestrator.dispatch({
            type: "thread.settle",
            commandId: CommandId.make("settle:by-hand"),
            threadId: settledByHand,
          });
          yield* harness.settleByHour(childId, yield* harness.child(childId, { title: "Unread" }));
          assert.deepEqual(linesOf(yield* harness.turn()), [
            '- "Unread" is settled. Read its result if you need it.',
          ]);
        }),
      ),
  );

  it.effect("names at most five children below 600 bytes, and the others in the next turn", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const title = "Überprüfung 確認する \n 🚀🚀🚀 der sehr langen Aufgabe mit vielen Wörtern";
        for (let index = 0; index < 8; index += 1) {
          yield* harness.child(
            ThreadId.make(`thread:${index}`),
            { title: `${index} ${title}`, pullRequests: [link({})] },
            "completed",
            2 + index,
          );
        }
        yield* harness.settleByHour(childId, yield* harness.child(childId));
        const first = yield* harness.turn();
        const note = first.slice(first.indexOf(HEADER)).split("\n").slice(0, 7);
        // The newest end comes first, and a settled child comes after the open ones.
        assert.deepEqual(
          note.slice(1, 6).map((line) => line.slice(0, 4)),
          ['- "0', '- "1', '- "2', '- "3', '- "4'],
        );
        assert.strictEqual(note.at(-1), "- and 4 more, see deva_thread_list.");
        assert.isBelow(Buffer.byteLength(note.join("\n")), 600);
        assert.notInclude(note.join("\n"), "\uFFFD");
        assert.lengthOf(linesOf(yield* harness.turn()), 3);
        assert.lengthOf(linesOf(yield* harness.turn()), 0);
      }),
    ),
  );

  it.effect("keeps the note for the next turn when the provider refuses the prompt", () => {
    const prompts: Array<string> = [];
    return withServer(
      (harness) =>
        Effect.gen(function* () {
          yield* harness.child(childId);
          yield* openCard(harness);
          for (let count = 0; count < 3; count += 1) yield* harness.send("Go on");
          assert.deepEqual(
            prompts.map((prompt) => linesOf(prompt).length),
            [1, 1, 0],
          );
        }),
      (base) => ({
        ...base,
        openSession: (input) =>
          base.openSession(input).pipe(
            Effect.map((session) => ({
              ...session,
              startTurn: (turn: ProviderAdapter.ProviderAdapterTurnInput) => {
                prompts.push(turn.message.text);
                return prompts.length === 1
                  ? Effect.fail(
                      new ProviderAdapter.ProviderAdapterTurnStartError({
                        driver,
                        threadId: turn.threadId,
                        providerThreadId: turn.providerThread.id,
                        runId: turn.runId,
                        cause: "Prompt refused",
                        refusedBeforePrompt: true,
                      }),
                    )
                  : session.startTurn(turn);
              },
            })),
          ),
      }),
    );
  });

  it.effect("keeps the note when the provider drops the prompt after it took it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.child(childId);
        yield* openCard(harness);
        assert.lengthOf(linesOf(yield* harness.turn()), 1);
        const { providerTurns } = yield* harness.orchestrator.getThreadProjection(parentId);
        yield* harness.sink.write({
          events: providerTurns.map((providerTurn) => ({
            id: EventId.make(harness.nextId("dropped")),
            type: "provider-turn.updated" as const,
            threadId: parentId,
            occurredAt: start,
            payload: { ...providerTurn, promptDropped: true },
          })),
        });
        assert.lengthOf(linesOf(yield* harness.turn()), 1);
        assert.lengthOf(linesOf(yield* harness.turn()), 0);
      }),
    ),
  );

  it.effect("names a child that the hour settled while the turn before was about to start", () => {
    let whileStarting: Effect.Effect<unknown> = Effect.void;
    return withServer(
      (harness) =>
        Effect.gen(function* () {
          const runId = yield* harness.child(childId);
          whileStarting = harness
            .settleByHour(childId, runId)
            .pipe(Effect.andThen(TestClock.adjust("1 second")), Effect.orDie);
          assert.lengthOf(linesOf(yield* harness.turn()), 0);
          assert.lengthOf(linesOf(yield* harness.turn()), 1);
          assert.lengthOf(linesOf(yield* harness.turn()), 0);
        }),
      (base) => ({
        ...base,
        // The provider opens its thread after the server read the note.
        openSession: (input) =>
          base.openSession(input).pipe(
            Effect.map((session) => ({
              ...session,
              ensureThread: (thread: Parameters<typeof session.ensureThread>[0]) =>
                Effect.suspend(() => whileStarting).pipe(
                  Effect.andThen(session.ensureThread(thread)),
                ),
            })),
          ),
      }),
    );
  });

  it.effect("reports the run that worked, not a queued one that somebody cancelled", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const runId = yield* harness.child(childId);
        const { runs } = yield* harness.orchestrator.getThreadProjection(childId);
        yield* harness.sink.write({
          events: [
            runEvent(harness.nextId("cancelled"), "run.created", {
              ...runs[0]!,
              id: RunId.make("run:cancelled"),
              ordinal: 2,
              status: "cancelled",
              startedAt: null,
            }),
          ],
        });
        assert.lengthOf(linesOf(yield* harness.turn()), 0);
        yield* harness.settleByHour(childId, RunId.make("run:cancelled"));
        assert.isDefined(runId);
        assert.deepEqual(linesOf(yield* harness.turn()), [
          '- "Build: part" is settled. Read its result if you need it.',
        ]);
      }),
    ),
  );

  it.effect("does not name a child that somebody opened and settled again after the hour", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const other = ThreadId.make("thread:settled-by-the-hour");
        yield* harness.settleByHour(childId, yield* harness.child(childId));
        yield* harness.settleByHour(other, yield* harness.child(other, { title: "Unread" }));
        yield* TestClock.adjust("1 minute");
        for (const type of ["thread.unsettle", "thread.settle"] as const) {
          yield* harness.orchestrator.dispatch({
            type,
            commandId: CommandId.make(harness.nextId(type)),
            threadId: childId,
            ...(type === "thread.unsettle" ? { reason: "user" } : {}),
          } as Parameters<typeof harness.orchestrator.dispatch>[0]);
        }
        assert.deepEqual(linesOf(yield* harness.turn()), [
          '- "Unread" is settled. Read its result if you need it.',
        ]);
      }),
    ),
  );

  it.effect("quotes a command in a title, so that no provider runs it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.child(childId, { title: "Build /compact regression" });
        yield* openCard(harness);
        const prompt = yield* harness.turn();
        assert.include(prompt, '- "Build /\u2060compact regression" has an open question.');
        assert.notInclude(prompt, "/compact");
      }),
    ),
  );

  it.effect("leaves the note out of a command and gives it to the turn after it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.turn();
        yield* harness.child(childId);
        yield* openCard(harness);
        assert.notInclude(yield* harness.send("/compact"), "Server note");
        assert.lengthOf(linesOf(yield* harness.turn()), 1);
      }),
    ),
  );
});

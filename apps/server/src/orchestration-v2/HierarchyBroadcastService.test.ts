import { ordinaryThreadAuthority } from "../../testkit/OrdinaryThreadAuthority.ts";
import {
  EventId,
  TurnItemId,
  NonNegativeInt,
  RuntimeRequestId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  formatTurnMessageWithEnvelope,
  resolveConstitutionAuthority,
  type GovernanceRoleId,
} from "@deva/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import {
  makePersistenceLayers,
  makeProviderSession,
  makeProviderThread,
  providerThreadUpdatedEvent,
  makeThread,
  makeMessage,
  makeRun,
  threadCreatedEvent,
  runEvent,
  messageUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { CommandReceiptStoreV2 } from "./CommandReceiptStore.ts";
import {
  OrchestratorDispatchError,
  OrchestratorSteerBlockedByQuestionError,
  OrchestratorCommandPreviouslyRejectedError,
} from "./Orchestrator.ts";
import * as Broadcast from "./HierarchyBroadcastService.ts";
import * as Policy from "./HierarchyPolicyService.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendInput,
} from "./ThreadManagementService.ts";
import { EventSinkV2 } from "./EventSink.ts";

const root = { kind: "thread", threadId: ThreadId.make("root") } as const;
const actor = { kind: "agent", threadId: root.threadId } as const;
const user = { kind: "user" } as const;
const request = {
  root,
  broadcastId: "example",
  text: "Run the checks",
  scope: "all_descendants",
  includeSettled: false,
  delivery: "steer_active_only",
} as const;
const now = DateTime.makeUnsafe("2026-12-19T12:00:00Z");
const fixture = <E = never>(
  role: GovernanceRoleId = "owner",
  beforeSend: (
    input: ThreadManagementSendInput,
  ) => Effect.Effect<void, E, SqlClient.SqlClient | CommandReceiptStoreV2> = () => Effect.void,
) => {
  const sends: ThreadManagementSendInput[] = [];
  const management = Layer.succeed(ThreadManagementService, {
    botAuthority: ordinaryThreadAuthority,
    sendToThread: (input: ThreadManagementSendInput) =>
      Effect.gen(function* () {
        sends.push(input);
        yield* beforeSend(input);
        return {
          message: { createdAt: now },
          run: { id: input.expectedSteerRunId ?? RunId.make("queued") },
          delivery: input.mode === "steer" ? "steered" : "queued",
        };
      }),
  } as unknown as ThreadManagementService["Service"]);
  const constitution = Layer.succeed(ThreadConstitutionService, {
    authorityFor: () => Effect.succeed(resolveConstitutionAuthority(role, undefined, null)),
  } as unknown as ThreadConstitutionService["Service"]);
  return {
    sends,
    layer: Layer.merge(Broadcast.layer, Policy.layer).pipe(
      Layer.provideMerge(
        Layer.mergeAll(management, constitution, makePersistenceLayers().layerAll),
      ),
    ),
  };
};

const seed = Effect.fnUntraced(function* (ids: readonly string[]) {
  const sink = yield* EventSinkV2;
  yield* sink.write({ events: [threadCreatedEvent("root", makeThread(root.threadId, now))] });
  for (const id of ids) {
    const threadId = ThreadId.make(id);
    yield* sink.write({
      events: [
        threadCreatedEvent(
          id,
          makeThread(threadId, now, { hierarchyParentThreadId: root.threadId }),
        ),
      ],
    });
    if (id === "idle") continue;
    const providerThreadId = ProviderThreadId.make(id);
    const providerSessionId = ProviderSessionId.make(id);
    const session = makeProviderSession(providerSessionId, now);
    const attempt = RunAttemptId.make(id);
    const run = makeRun(threadId, RunId.make(id), now, {
      status: "running",
      providerThreadId,
      activeAttemptId: attempt,
    });
    yield* sink.write({
      events: [
        {
          id: EventId.make("session-" + id),
          type: "provider-session.attached",
          threadId,
          occurredAt: now,
          payload: {
            ...session,
            capabilities: {
              ...session.capabilities,
              turns: {
                ...session.capabilities.turns,
                supportsActiveSteering: id !== "restart-only",
              },
            },
          },
        },
        providerThreadUpdatedEvent(
          "provider-" + id,
          makeProviderThread(threadId, providerThreadId, now, { providerSessionId }),
        ),
        runEvent("run-" + id, "run.created", run),
        messageUpdatedEvent(
          "message-" + id,
          makeMessage(threadId, run.userMessageId, now, {
            role: "user",
            createdBy: id === "human" ? "user" : "agent",
            creationSource: id === "human" ? "web" : "mcp",
            runId: run.id,
          }),
        ),
        {
          type: "provider-turn.updated",
          id: EventId.make("turn-" + id),
          threadId,
          occurredAt: now,
          payload: {
            id: ProviderTurnId.make(id),
            providerThreadId: ProviderThreadId.make(id),
            nodeId: NodeId.make(id),
            runAttemptId: attempt,
            nativeTurnRef: null,
            ordinal: 1,
            status: "running",
            startedAt: now,
            completedAt: null,
          },
        },
      ],
    });
  }
});

it.effect(
  "keeps sending after blocked, moved, rejected and failed recipients and replays the same counts",
  () => {
    const { layer, sends } = fixture("owner", ({ threadId, commandId }) =>
      Effect.gen(function* () {
        switch (String(threadId)) {
          case "blocked": {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.hierarchyParentThreadId','another') WHERE thread_id='moved'`;
            return yield* new OrchestratorSteerBlockedByQuestionError({
              commandId,
              threadId,
              requestIds: [RuntimeRequestId.make("q")],
            });
          }
          case "failure":
            return yield* new OrchestratorDispatchError({
              commandId,
              commandType: "message.dispatch",
              cause: "Do not expose this detail",
            });
          case "rejected":
            return yield* new OrchestratorCommandPreviouslyRejectedError({
              commandId,
              commandType: "message.dispatch",
              detail: "declined",
            });
        }
      }),
    );
    return Effect.gen(function* () {
      const broadcasts = yield* Broadcast.HierarchyBroadcastService;
      yield* seed(["blocked", "failure", "moved", "rejected", "success"]);
      const first = yield* broadcasts.send(request, actor);
      assert.deepStrictEqual(
        first.outcomes.map((row) => [row.outcome, row.reason]),
        [
          ["skipped", "blocked_by_question"],
          ["failed", "delivery_failed"],
          ["skipped", "moved"],
          ["skipped", "rejected"],
          ["steered", undefined],
        ],
      );
      assert.deepStrictEqual(first.counts, {
        steered: 1,
        queued: 0,
        started: 0,
        skipped: 3,
        failed: 1,
      });
      assert.deepStrictEqual(yield* broadcasts.send(request, actor), { ...first, replayed: true });
      assert.deepStrictEqual(
        sends.map((send) => String(send.threadId)),
        ["blocked", "failure", "rejected", "success"],
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect("resumes after a rejected receipt without dispatching the rejected command again", () => {
  const { layer, sends } = fixture("owner", ({ threadId, commandId }) =>
    Effect.gen(function* () {
      if (String(threadId) !== "rejected") return;
      const receipts = yield* CommandReceiptStoreV2;
      yield* receipts.upsert({
        threadId,
        commandId,
        commandType: "message.dispatch",
        status: "rejected",
        acceptedAt: now,
        error: "Rejected",
        resultSequence: NonNegativeInt.make(0),
      });
      return yield* Effect.interrupt;
    }),
  );
  return Effect.gen(function* () {
    const broadcasts = yield* Broadcast.HierarchyBroadcastService;
    yield* seed(["rejected", "success"]);
    const interrupted = yield* Effect.exit(broadcasts.send(request, actor));
    assert.strictEqual(interrupted._tag, "Failure");
    const retry = yield* broadcasts.send(request, actor);
    assert.isTrue(retry.replayed);
    assert.deepStrictEqual(
      retry.outcomes.map((row) => row.reason ?? row.outcome),
      ["rejected", "steered"],
    );
    assert.deepStrictEqual(
      sends.map((send) => String(send.threadId)),
      ["rejected", "success"],
    );
  }).pipe(Effect.provide(layer));
});

it.effect("rejects stale policy writes across clear and recreation", () =>
  Effect.gen(function* () {
    const service = yield* Policy.HierarchyPolicyService;
    const set = (expectedRevision: number, text: string) =>
      service.set({ target: root, expectedRevision, text }, user);
    const first = yield* set(0, "A");
    yield* service.clear({ target: root, expectedRevision: first.revision }, user);
    const cleared = yield* service.read(root);
    assert.deepStrictEqual(cleared, { policy: null, revision: 2 });
    assert.isNull(yield* service.get(root));
    assert.strictEqual(
      (yield* Effect.flip(set(0, "stale create")))._tag,
      "HierarchyPolicyRevisionConflict",
    );
    const current = yield* set(cleared.revision, "B");
    assert.strictEqual(current.revision, 3);
    assert.strictEqual(
      (yield* Effect.flip(set(first.revision, "C")))._tag,
      "HierarchyPolicyRevisionConflict",
    );
    assert.strictEqual(
      (yield* Effect.flip(service.clear({ target: root, expectedRevision: first.revision }, user)))
        ._tag,
      "HierarchyPolicyRevisionConflict",
    );
    assert.deepStrictEqual(yield* service.get(root), current);
  }).pipe(Effect.provide(fixture().layer)),
);

it.effect("steers only active agent runs, saves outcomes, and queues without steering", () => {
  const { layer, sends } = fixture();
  return Effect.gen(function* () {
    const bus = yield* Broadcast.HierarchyBroadcastService;
    const sql = yield* SqlClient.SqlClient;
    yield* seed(["agent", "human", "idle"]);
    assert.strictEqual((yield* bus.preview(request, actor)).recipientCount, 1);
    const first = yield* bus.send(request, actor);
    assert.deepStrictEqual(
      first.outcomes.map((row) => row.reason ?? row.outcome),
      ["steered", "human_turn", "idle"],
    );
    assert.deepStrictEqual(yield* bus.send(request, actor), { ...first, replayed: true });
    assert.strictEqual(
      (yield* Effect.flip(bus.send({ ...request, text: "Changed" }, actor)))._tag,
      "HierarchyBroadcastConflict",
    );
    assert.strictEqual(sends.length, 1);
    assert.strictEqual(sends[0]?.expectedSteerRunId, "agent");
    assert.deepStrictEqual(sends[0]?.envelope, {
      origin: "inter_thread",
      relation: "parent_broadcast",
      broadcastId: "example",
      senderThreadId: root.threadId,
    });
    assert.deepStrictEqual(
      yield* sql`SELECT run_id FROM orchestration_v2_hierarchy_broadcast_recipients WHERE outcome='steered'`,
      [{ run_id: "agent" }],
    );
    yield* bus.send({ ...request, broadcastId: "queued", delivery: "queue_next_turn" }, user);
    assert.deepStrictEqual(
      sends.map((send) => send.mode),
      ["steer", "queue", "queue", "queue"],
    );
  }).pipe(Effect.provide(layer));
});

it.effect("refuses another subtree and group targets for agents", () =>
  Effect.gen(function* () {
    const broadcasts = yield* Broadcast.HierarchyBroadcastService;
    const policies = yield* Policy.HierarchyPolicyService;
    for (const target of [
      { kind: "thread", threadId: ThreadId.make("other") },
      { kind: "group", groupId: "group" },
    ] as const) {
      assert.strictEqual(
        (yield* Effect.flip(broadcasts.send({ ...request, root: target }, actor)))._tag,
        "HierarchyCapabilityDenied",
      );
      assert.strictEqual(
        (yield* Effect.flip(policies.clear({ target, expectedRevision: 0 }, actor)))._tag,
        "HierarchyCapabilityDenied",
      );
    }
  }).pipe(Effect.provide(fixture().layer)),
);

it.effect.each(["reviewer", "worker"] as const)("denies hierarchy writes to %s", (role) =>
  Effect.gen(function* () {
    const broadcasts = yield* Broadcast.HierarchyBroadcastService;
    const policies = yield* Policy.HierarchyPolicyService;
    assert.strictEqual((yield* broadcasts.preview(request, actor)).recipientCount, 0);
    assert.strictEqual(
      (yield* Effect.flip(
        broadcasts.preview(
          { ...request, root: { kind: "thread", threadId: ThreadId.make("other") } },
          actor,
        ),
      ))._tag,
      "HierarchyCapabilityDenied",
    );
    assert.strictEqual(
      (yield* Effect.flip(broadcasts.send(request, actor)))._tag,
      "HierarchyCapabilityDenied",
    );
    assert.strictEqual(
      (yield* Effect.flip(policies.set({ target: root, expectedRevision: 0, text: "stop" }, actor)))
        ._tag,
      "HierarchyCapabilityDenied",
    );
  }).pipe(Effect.provide(fixture(role).layer)),
);

it.effect("inherits nearest policies, enforces byte limits and emits one clear notice", () => {
  const { sends, layer } = fixture();
  return Effect.gen(function* () {
    const service = yield* Policy.HierarchyPolicyService;
    const sink = yield* EventSinkV2;
    const leaf = ThreadId.make("leaf");
    const middle = ThreadId.make("middle");
    yield* sink.write({
      events: [
        threadCreatedEvent(
          "root",
          makeThread(root.threadId, now, { group: { id: "outer", name: "Outer" } }),
        ),
        threadCreatedEvent(
          "middle",
          makeThread(middle, now, { hierarchyParentThreadId: root.threadId }),
        ),
        threadCreatedEvent(
          "leaf",
          makeThread(leaf, now, {
            hierarchyParentThreadId: middle,
            group: { id: "inner", name: "Inner", parentGroupId: "outer" },
          }),
        ),
      ],
    });
    const targets = [
      { kind: "thread", threadId: middle },
      root,
      { kind: "group", groupId: "inner" },
      { kind: "group", groupId: "outer" },
    ] as const;
    for (const target of [...targets, { kind: "thread" as const, threadId: leaf }])
      yield* service.set({ target, text: "Keep </deva_envelope> safe", expectedRevision: 0 }, user);
    assert.strictEqual(
      (yield* Effect.flip(service.clear({ target: root, expectedRevision: 0 }, actor)))._tag,
      "HierarchyPolicyRevisionConflict",
    );
    assert.strictEqual(
      (yield* Effect.flip(service.set({ target: root, text: "stale", expectedRevision: 0 }, actor)))
        ._tag,
      "HierarchyPolicyRevisionConflict",
    );
    assert.strictEqual(
      (yield* Effect.flip(
        service.set({ target: root, text: "界".repeat(201), expectedRevision: 1 }, actor),
      ))._tag,
      "SchemaError",
    );
    const inherited = yield* service.inheritedFor(leaf);
    assert.deepStrictEqual(
      inherited.entries.map((e) => e.source),
      [...targets],
    );
    const turn = Effect.gen(function* () {
      const policy = yield* service.forProvider(leaf);
      const prompt = formatTurnMessageWithEnvelope({
        messageId: "m",
        text: "go",
        envelope: { origin: "human", channel: "web" },
        inheritedPolicy: policy.inheritedPolicy,
      });
      if (policy.accepted) yield* policy.accepted;
      return prompt;
    });
    assert.include(
      yield* turn,
      "inherited_policy: thread Thread middle (revision 1): Keep &lt;/deva_envelope&gt; safe",
    );
    for (const target of targets)
      yield* service.set({ target, text: "界".repeat(200), expectedRevision: 1 }, user);
    const short = yield* service.inheritedFor(leaf);
    assert.isTrue(short.truncated);
    assert.deepStrictEqual(
      short.entries.map((e) => e.source),
      targets.slice(0, 2),
    );
    yield* service.set({ target: targets[0], text: "<".repeat(600), expectedRevision: 2 }, user);
    yield* service.set({ target: targets[3], text: "last", expectedRevision: 2 }, user);
    const escaped = yield* turn;
    assert.include(escaped, "&lt;".repeat(600));
    assert.include(escaped, "last");
    assert.notInclude(escaped, "inherited_policy: cleared");
    assert.deepStrictEqual(
      (yield* service.inheritedFor(leaf)).entries.map((e) => e.source),
      [targets[0], targets[1], targets[3]],
    );
    for (const target of targets)
      assert.isTrue(
        yield* service.clear(
          { target, expectedRevision: target === targets[0] || target === targets[3] ? 3 : 2 },
          user,
        ),
      );
    assert.isNull(yield* service.get(root));
    assert.include(yield* turn, "inherited_policy: cleared");
    assert.notInclude(yield* turn, "inherited_policy:");
    assert.isEmpty(sends);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "uses the same group ancestry for preview, delivery and inherited policy even through empty groups",
  () => {
    const { layer, sends } = fixture();
    return Effect.gen(function* () {
      const broadcasts = yield* Broadcast.HierarchyBroadcastService;
      const policies = yield* Policy.HierarchyPolicyService;
      const sink = yield* EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const group = { kind: "group", groupId: "G" } as const;
      const input = { ...request, root: group, delivery: "queue_next_turn" } as const;
      const children = Array.from({ length: 5 }, (_, i) => ThreadId.make("member-" + i));
      yield* sink.write({
        events: children.map((id) =>
          threadCreatedEvent(
            id,
            makeThread(id, now, { group: { id: "H", name: "H", parentGroupId: "G" } }),
          ),
        ),
      });
      assert.strictEqual((yield* broadcasts.preview(input, user)).recipientCount, 5);
      assert.strictEqual((yield* broadcasts.send(input, user)).counts.queued, 5);
      // The deleted members carry the only surviving H -> G edge.
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at=${DateTime.formatIso(now)}`;
      const leaf = ThreadId.make("inner");
      yield* sink.write({
        events: [
          threadCreatedEvent(
            leaf,
            makeThread(leaf, now, { group: { id: "I", name: "I", parentGroupId: "H" } }),
          ),
        ],
      });
      yield* policies.set({ target: group, expectedRevision: 0, text: "outer policy" }, user);
      assert.strictEqual((yield* policies.inheritedFor(leaf)).entries[0]?.text, "outer policy");
      const preview = yield* broadcasts.preview(input, user);
      assert.strictEqual(preview.recipientCount, 1);
      assert.strictEqual(preview.skippedTotal, 0);
      assert.strictEqual(
        (yield* broadcasts.send({ ...input, broadcastId: "second" }, user)).counts.queued,
        1,
      );
      assert.deepStrictEqual(
        sends.map((s) => s.threadId),
        [...children, leaf],
      );
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "caps archived samples and replays all skip totals without reserving archived threads",
  () => {
    const { layer, sends } = fixture();
    return Effect.gen(function* () {
      const broadcasts = yield* Broadcast.HierarchyBroadcastService;
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* EventSinkV2;
      yield* sink.write({
        events: Array.from({ length: 400 }, (_, i) => {
          const id = ThreadId.make("archived-" + i);
          return threadCreatedEvent(
            id,
            makeThread(id, now, { hierarchyParentThreadId: root.threadId, archivedAt: now }),
          );
        }),
      });
      const preview = yield* broadcasts.preview(request, user);
      assert.lengthOf(preview.skipped, 50);
      assert.strictEqual(preview.skippedTotal, 400);
      assert.deepStrictEqual(preview.skippedCounts, { archived: 400 });
      const sent = yield* broadcasts.send(request, user);
      assert.strictEqual(sent.counts.skipped, 400);
      assert.deepStrictEqual(sent.skippedCounts, preview.skippedCounts);
      assert.isEmpty(sent.outcomes);
      assert.isEmpty(yield* sql`SELECT 1 FROM orchestration_v2_hierarchy_broadcast_recipients`);
      assert.deepStrictEqual(yield* broadcasts.send(request, user), { ...sent, replayed: true });
      assert.isEmpty(sends);
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each(["steer", "promoted_queued_to_steer"] as const)(
  "excludes restart-only sessions and corrects dropped %s broadcasts on replay",
  (inputIntent) => {
    const { layer, sends } = fixture();
    return Effect.gen(function* () {
      const broadcasts = yield* Broadcast.HierarchyBroadcastService;
      const sink = yield* EventSinkV2;
      yield* seed(["agent", "restart-only"]);
      const preview = yield* broadcasts.preview(request, user);
      assert.strictEqual(preview.recipientCount, 1);
      assert.deepStrictEqual(preview.skippedCounts, { idle: 1 });
      const sent = yield* broadcasts.send(request, user);
      assert.strictEqual(sent.counts.steered, 1);
      const input = sends[0]!;
      const threadId = input.threadId;
      const runId = RunId.make("agent");
      yield* sink.write({
        events: [
          {
            id: EventId.make("dropped"),
            type: "turn-item.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              type: "user_message",
              id: TurnItemId.make("dropped"),
              threadId,
              runId,
              ordinal: 1,
              status: "cancelled",
              createdBy: "user",
              creationSource: "server",
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              startedAt: now,
              updatedAt: now,
              completedAt: now,
              title: null,
              attachments: [],
              text: request.text,
              inputIntent,
              messageId: input.messageId!,
              envelope: input.envelope!,
            },
          },
        ],
      });
      const replay = yield* broadcasts.send(request, user);
      assert.strictEqual(replay.counts.steered, 0);
      assert.deepStrictEqual(replay.skippedCounts, { idle: 2 });
      assert.lengthOf(sends, 1);
    }).pipe(Effect.provide(layer));
  },
);

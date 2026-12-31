import { ordinaryThreadAuthority } from "../../testkit/OrdinaryThreadAuthority.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  RunId,
  ThreadId,
  type AwayAlertBatch,
  type AwayDigestGetResult,
  type OrchestrationV2StoredEvent,
  type SirkeRecord,
} from "@deva/contracts";
import { projectThreadAwarenessV2, type AgentAwarenessState } from "@deva/shared/agentAwareness";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Sirke from "../memory/SirkeEngineService.ts";
import * as Coordinator from "../orchestration-v2/CoordinatorQueueService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Presence from "../orchestration-v2/HumanPresenceService.ts";
import * as Projection from "../orchestration-v2/ProjectionStore.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Project from "../project/ProjectService.ts";
import * as Relay from "../relay/AgentAwarenessRelay.ts";
import * as Settings from "../serverSettings.ts";
import * as AlertEventIds from "./AlertEventIds.ts";
import * as Overlay from "./AwayAlertOverlay.ts";
import * as Alerts from "./AwayAlertService.ts";
import * as Digest from "./AwayDigestService.ts";

const threadId = ThreadId.make("owner");
const child = ThreadId.make("child");
const shell = {
  ...liveThreadShell(threadId),
  group: { id: "product", name: "Product" },
  constitutionSummary: { threadRole: "owner", revision: 1, promptRevision: 1, hasThreadDoc: false },
};
const base = Layer.mergeAll(
  NodeCrypto.layerSecureRandom,
  Sqlite.layerMemory,
  ServerConfig.layerTest(process.cwd(), { prefix: "deva-away-" }),
  Settings.layerTest(),
  Layer.succeed(Threads.ThreadManagementService, {
    botAuthority: ordinaryThreadAuthority,
    getThreadShell: () => Effect.succeed(shell),
  } as unknown as Threads.ThreadManagementService["Service"]),
  Layer.succeed(Projection.ProjectionStoreV2, {
    botAuthority: {
      ...ordinaryThreadAuthority,
      isRestricted: (id: ThreadId) => Effect.succeed(id === "private"),
      protectedRun: (id: RunId) => Effect.succeed(id === "directive"),
    },
    getThreadShell: (id: ThreadId) => Effect.succeed(id === threadId ? shell : liveThreadShell(id)),
    getShellSnapshot: () =>
      DateTime.now.pipe(
        Effect.map((updatedAt) => ({
          threads: [
            shell,
            {
              ...liveThreadShell(child),
              hierarchyParentThreadId: threadId,
              status: "failed",
              updatedAt,
            },
          ],
        })),
      ),
  } as unknown as Projection.ProjectionStoreV2["Service"]),
  Layer.succeed(Project.ProjectService, {
    listShells: () => Effect.succeed([{ id: shell.projectId, title: "Repository" }]),
  } as unknown as Project.ProjectService["Service"]),
).pipe(Layer.provideMerge(NodeServices.layer));
const harness = Layer.mergeAll(
  Coordinator.layer,
  Presence.layer,
  Overlay.layer,
  AlertEventIds.layer.pipe(Layer.provide(ServerSecretStore.layer), Layer.provide(NodeCrypto.layer)),
).pipe(Layer.provideMerge(base));
const card = (title: string) =>
  Effect.flatMap(Coordinator.CoordinatorQueueService, (queues) =>
    queues.addNeedsYou({
      threadId,
      title,
      summary: "Select a strategy",
      priority: "urgent",
      category: "architecture",
      options: [{ id: "one", label: "One" }],
    }),
  );
const makeSetup = Effect.fnUntraced(function* (failStreams = false) {
  const overlays = yield* Overlay.AwayAlertOverlay;
  const presence = yield* Presence.HumanPresence;
  yield* presence.start();
  const queues = yield* Coordinator.CoordinatorQueueService;
  const settings = yield* Settings.ServerSettingsService;
  const published: (AgentAwarenessState | null)[] = [];
  const recover = <A>(source: Stream.Stream<A>) => {
    let fail = failStreams;
    return () => {
      if (!fail) return source;
      fail = false;
      return Stream.fail("subscription failed");
    };
  };
  const batches: AwayAlertBatch[] = [];
  const events = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
  const escalations = yield* PubSub.unbounded<SirkeRecord>();
  let returnOnSnapshot = false;
  const alerts = Alerts.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Presence.HumanPresence, {
          ...presence,
          subscribeChanges: presence.subscribeChanges.pipe(
            Effect.map((changes) => Stream.suspend(recover(changes))),
          ) as Presence.HumanPresence["Service"]["subscribeChanges"],
          getSnapshot: Effect.gen(function* () {
            const snapshot = yield* presence.getSnapshot;
            if (returnOnSnapshot) {
              returnOnSnapshot = false;
              yield* presence.setPresence({ mode: "present" }).pipe(Effect.orDie);
            }
            return snapshot;
          }),
        }),
        Layer.succeed(Coordinator.CoordinatorQueueService, {
          ...queues,
          subscribeMutations: recover(queues.subscribeMutations()),
        } as unknown as Coordinator.CoordinatorQueueService["Service"]),
        Layer.succeed(EventSink.EventSinkV2, {
          latestSequence: () => Effect.succeed(0),
          stream: recover(Stream.fromPubSub(events)),
        } as unknown as EventSink.EventSinkV2["Service"]),
        Layer.succeed(Sirke.SirkeEngineService, {
          escalationEvents: Stream.suspend(recover(Stream.fromPubSub(escalations))),
        } as unknown as Sirke.SirkeEngineService["Service"]),
        Layer.succeed(Relay.AgentAwarenessRelay, {
          publishThread: (id: ThreadId) =>
            Effect.sync(() => {
              published.push(
                projectThreadAwarenessV2({
                  environmentId: EnvironmentId.make("test"),
                  thread: liveThreadShell(id),
                  project: { title: "Product" },
                  awayAlert: overlays.get(id),
                }),
              );
            }),
        } as unknown as Relay.AgentAwarenessRelay["Service"]),
      ),
    ),
  );
  const start = Effect.gen(function* () {
    const context = yield* Layer.build(alerts);
    const service = Context.get(context, Alerts.AwayAlertService);
    yield* service.subscribe().pipe(
      Stream.runForEach((batch) =>
        Effect.sync(() => {
          batches.push(batch);
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  });
  const fail = Effect.fnUntraced(function* (id: ThreadId, runId = `run-${id}`) {
    const now = yield* DateTime.now;
    yield* PubSub.publish(events, {
      event: {
        type: "run.updated",
        threadId: id,
        occurredAt: now,
        payload: { id: runId, status: "failed", completedAt: now },
      },
    } as OrchestrationV2StoredEvent);
  });
  const escalate = (id = threadId) =>
    PubSub.publish(escalations, {
      threadId: id,
      summary: "Review stalled",
      id: "record",
      sirkeId: "loop",
      kind: "escalation",
      parentRecordId: null,
      depth: 0,
      axis: "",
      status: "escalated",
      author: "owner",
      findings: [],
      evidence: [],
      assumption: null,
      scores: null,
      problemId: null,
      attemptId: null,
      legacyId: null,
      account: "test",
      repo: "acme/app",
      at: "1970-01-01T00:00:00.000Z",
      eid: "event",
    });
  return {
    returnDuringFlush: () => {
      returnOnSnapshot = true;
    },
    start,
    presence,
    queues,
    settings,
    batches,
    published,
    fail,
    escalate,
  };
});

const setup = makeSetup();

it.effect("keeps private chats and protected run failures out of alerts and relay previews", () =>
  Effect.gen(function* () {
    const { start, presence, escalate, fail, published, batches } = yield* setup;
    yield* presence.setPresence({ mode: "away" });
    yield* start;
    yield* escalate(ThreadId.make("private"));
    yield* fail(threadId, "directive");
    yield* TestClock.adjust("6 seconds");
    assert.deepStrictEqual(batches, []);
    assert.deepStrictEqual(published, []);
    yield* fail(threadId);
    yield* TestClock.adjust("6 seconds");
    assert.strictEqual(batches.length, 1);
  }).pipe(Effect.provide(harness)),
);

it.effect.each([
  {
    name: "a bold text at the cut",
    prompt: `${"word ".repeat(47)}**bold at the cut**`,
    body: `${"word ".repeat(47)}bold `,
  },
  {
    name: "an emoji at the cut",
    prompt: `${"a".repeat(239)}\u{1F600}`,
    body: "a".repeat(239),
  },
  {
    name: "a code, in one step only",
    prompt: "Rename `_cache_` or `&amp;`?",
    body: "Rename _cache_ or &amp;?",
  },
  {
    // The end of this bold text is past the part that the server parses.
    name: "a very long text, in its first 4000 characters",
    prompt: `**${"a".repeat(4000)}**`,
    body: `**${"a".repeat(238)}`,
  },
])("reads the Markdown of $name", ({ prompt, body }) =>
  Effect.gen(function* () {
    const { start, queues, batches } = yield* setup;
    yield* start;
    yield* queues.addNeedsYou({
      threadId,
      title: "Update `app`?",
      summary: "",
      priority: "urgent",
      category: "other",
      options: [],
      questions: [{ id: "q", prompt, options: [] }],
    });
    yield* TestClock.adjust(5000);
    const items = batches.flatMap((batch) => batch.items);
    assert.deepEqual(
      items.map((item) => ({ title: item.title, body: item.body })),
      [{ title: "Update app?", body }],
    );
  }).pipe(Effect.provide(harness)),
);

it.effect("still sends the next alert after a text with thousands of quote signs", () =>
  Effect.gen(function* () {
    const { start, batches } = yield* setup;
    yield* start;
    yield* card(`${"> ".repeat(1900)}a <b>`);
    yield* TestClock.adjust(5000);
    yield* card("Next");
    yield* TestClock.adjust(5000);
    assert.deepEqual(
      batches.map(({ items }) => items.map((item) => item.title.slice(0, 4))),
      [["> > "], ["Next"]],
    );
  }).pipe(Effect.provide(harness)),
);

it.effect("drops the overlay when presence changes during flush", () =>
  Effect.gen(function* () {
    const { start, returnDuringFlush, batches, published } = yield* setup;
    yield* start;
    yield* card("Choose");
    yield* TestClock.adjust(4999);
    returnDuringFlush();
    yield* TestClock.adjust(1);
    assert.lengthOf(batches, 0);
    assert.lengthOf(published, 0);
    assert.strictEqual((yield* Overlay.AwayAlertOverlay).size, 0);
  }).pipe(Effect.provide(harness)),
);

it.effect("alerts once and retains the full revised question card across an away window", () =>
  Effect.gen(function* () {
    const { start, queues, presence, batches } = yield* setup;
    yield* presence.setPresence({ mode: "present" });
    const request = {
      threadId,
      title: "Choose",
      summary: "Strategy",
      priority: "urgent",
      category: "architecture",
      dedupeKey: "strategy",
      questions: [{ id: "plan", prompt: "Which plan?", options: [] }],
    } as const;
    yield* queues.addNeedsYou(request);
    yield* TestClock.adjust(1000);
    yield* start;
    yield* Effect.gen(function* () {
      const { next } = yield* watch;
      yield* presence.setPresence({ mode: "away" });
      yield* TestClock.adjust(300000);
      const change = { ...request, title: "Updated plan" };
      const revised = yield* queues.addNeedsYou(change);
      yield* TestClock.adjust(6000);
      yield* queues.addNeedsYou(change);
      yield* TestClock.adjust(6000);
      yield* presence.setPresence({ mode: "present" });
      assert.deepStrictEqual(
        (yield* next).digest?.groups.flatMap((g) => g.needsYou),
        [revised],
      );
      assert.deepStrictEqual(
        batches.flatMap((b) => b.items.map((i) => [i.title, i.body])),
        [["Updated plan", "Which plan?"]],
      );
    }).pipe(Effect.provide(Digest.layer), Effect.scoped);
  }).pipe(Effect.provide(harness)),
);

it.effect("resumes presence, Sirke, card and run subscriptions after stream errors", () =>
  Effect.gen(function* () {
    const { start, fail, batches, escalate, presence } = yield* makeSetup(true);
    yield* start;
    yield* card("during backoff");
    yield* TestClock.adjust(1000);
    yield* fail(threadId);
    yield* escalate();
    yield* TestClock.adjust(5100);
    assert.sameMembers(
      batches.flatMap((batch) => batch.items.map((item) => item.kind)),
      ["failure", "needs-you", "sirke-escalation"],
    );
    yield* card("after recovery");
    yield* TestClock.adjust(5100);
    assert.strictEqual(batches[1]?.items[0]?.title, "after recovery");
    const overlays = yield* Overlay.AwayAlertOverlay;
    assert.isTrue(overlays.has(threadId));
    yield* presence.setPresence({ mode: "present" });
    yield* TestClock.adjust(1);
    assert.strictEqual(overlays.size, 0);
  }).pipe(Effect.provide(harness)),
);

it.effect(
  "redacts card details for away waits and restores running state on dismissal, resolution and return",
  () =>
    Effect.gen(function* () {
      const { start, published, queues, escalate, presence } = yield* setup;
      yield* start;
      const first = yield* card("Choose a plan");
      yield* TestClock.adjust(5000);
      assert.strictEqual(published[0]?.phase, "waiting_for_input");
      assert.strictEqual(published[0]?.detail, "Needs your input");
      yield* queues.dismissNeedsYou({ id: first.id });
      yield* TestClock.adjust(1);
      assert.strictEqual(published.at(-1)?.phase, "running");
      const second = yield* card("Check scope");
      yield* TestClock.adjust(5000);
      assert.strictEqual(published.at(-1)?.detail, "Needs your input");
      yield* queues.resolveNeedsYou({
        maker: { kind: "user" },
        id: second.id,
        chosenOptionId: "one",
        steerThread: false,
      });
      yield* TestClock.adjust(1);
      assert.strictEqual(published.at(-1)?.phase, "running");
      yield* escalate();
      yield* TestClock.adjust(5000);
      assert.strictEqual(published.at(-1)?.detail, "Sirke escalation");
      yield* presence.setPresence({ mode: "present" });
      yield* TestClock.adjust(1);
      assert.strictEqual(published.at(-1)?.phase, "running");
    }).pipe(Effect.provide(harness)),
);

it.effect("seeds open cards, batches five seconds of work and drops an interrupted window", () =>
  Effect.gen(function* () {
    const { start, batches, published, presence } = yield* setup;
    yield* card("existing");
    yield* start;
    yield* card("first");
    yield* TestClock.adjust(2000);
    yield* card("second");
    yield* card("third");
    yield* TestClock.adjust(2999);
    assert.lengthOf(batches, 0);
    yield* TestClock.adjust(1);
    assert.lengthOf(batches, 1);
    assert.sameMembers(
      batches[0]!.items.map((item) => item.title),
      ["first", "second", "third"],
    );
    assert.strictEqual(batches[0]!.items[0]?.urgency, "urgent");
    assert.deepStrictEqual(
      published.map((state) => state?.threadId),
      [threadId],
    );
    yield* card("next");
    yield* TestClock.adjust(5000);
    assert.lengthOf(batches, 2);
    yield* card("cancel");
    yield* TestClock.adjust(100);
    yield* presence.setPresence({ mode: "present" });
    yield* TestClock.adjust(100);
    yield* presence.setPresence({ mode: "away" });
    yield* TestClock.adjust(5000);
    assert.lengthOf(batches, 2);
  }).pipe(Effect.provide(harness)),
);

it.effect(
  "filters presence, settings, mute expiry, escalation and coordinator or waited failures",
  () =>
    Effect.gen(function* () {
      const { start, batches, presence, settings, fail, escalate, queues } = yield* setup;
      yield* start;
      yield* presence.setPresence({ mode: "present" });
      yield* card("present");
      yield* TestClock.adjust(5100);
      yield* presence.setPresence({ mode: "away" });
      yield* settings.updateSettings({ awayAlertsEnabled: false });
      yield* card("disabled");
      yield* TestClock.adjust(5100);
      yield* settings.updateSettings({
        awayAlertsEnabled: true,
        awayAlertsMutedUntil: "2099-01-01T00:00:00.000Z",
      });
      yield* card("muted");
      yield* TestClock.adjust(5100);
      yield* settings.updateSettings({
        awayAlertsMutedUntil: "1970-01-01T00:00:00.000Z",
        awayAlertNeedsYou: false,
        awayAlertFailures: false,
        awayAlertSirkeEscalation: false,
      });
      yield* card("off");
      yield* fail(threadId);
      yield* escalate();
      yield* TestClock.adjust(5100);
      assert.lengthOf(batches, 0);
      yield* settings.updateSettings({
        awayAlertNeedsYou: true,
        awayAlertFailures: true,
        awayAlertSirkeEscalation: true,
      });
      yield* fail(child);
      yield* TestClock.adjust(5100);
      assert.lengthOf(batches, 0);
      yield* queues.addWait({
        threadId,
        label: "Child build",
        kind: "thread",
        targetKey: child,
        targetThreadId: child,
      });
      yield* fail(threadId);
      yield* fail(child);
      yield* escalate();
      yield* card("active");
      yield* TestClock.adjust(5100);
      assert.lengthOf(batches, 1);
      assert.sameMembers(
        batches[0]!.items.map((item) => item.kind),
        ["needs-you", "failure", "failure", "sirke-escalation"],
      );
    }).pipe(Effect.provide(harness)),
);

it.effect("collects cards since the last interaction when auto mode becomes away", () =>
  Effect.gen(function* () {
    const { start, presence, batches } = yield* setup;
    const { autoAwayMinutes } = yield* presence.recordHumanInteraction();
    yield* start;
    yield* TestClock.adjust(1000);
    yield* card("read");
    yield* TestClock.adjust(1000);
    yield* presence.recordHumanInteraction();
    yield* TestClock.adjust(1000);
    yield* card("unseen");
    yield* TestClock.adjust(autoAwayMinutes * 60000 + 4000);
    assert.deepStrictEqual(
      batches.flatMap((batch) => batch.items.map((item) => item.title)),
      ["unseen"],
    );
  }).pipe(Effect.provide(harness)),
);

it.effect("alerts once per failed run across batches", () =>
  Effect.gen(function* () {
    const { start, batches, fail } = yield* setup;
    yield* start;
    yield* fail(threadId);
    yield* TestClock.adjust(5100);
    yield* fail(threadId);
    yield* TestClock.adjust(5100);
    assert.lengthOf(batches, 1);
    yield* fail(threadId, "next-run");
    yield* TestClock.adjust(5100);
    assert.lengthOf(batches, 2);
  }).pipe(Effect.provide(harness)),
);

it.effect("puts one event id on the live alert and the push of a request card", () =>
  Effect.gen(function* () {
    const { start, batches, published, fail, escalate, queues } = yield* setup;
    const ids = yield* AlertEventIds.AlertEventIds;
    yield* start;
    const first = yield* card("Choose a plan");
    yield* TestClock.adjust(5000);
    const id = batches[0]?.items[0]?.eventId;
    assert.isDefined(id);
    assert.strictEqual(id, yield* ids.forNeedsYou(first));
    assert.strictEqual(published.at(-1)?.eventId, id);

    // The push shows the last card of a batch, so it carries the id of that card.
    yield* card("Second");
    yield* card("Third");
    yield* TestClock.adjust(5000);
    const items = batches[1]!.items;
    assert.strictEqual(new Set([id, ...items.map((item) => item.eventId)]).size, 3);
    assert.strictEqual(published.at(-1)?.eventId, items.at(-1)?.eventId);
    for (const open of yield* queues.listNeedsYou({ status: "open" }))
      yield* queues.dismissNeedsYou({ id: open.id });

    yield* fail(threadId, "run-1");
    yield* TestClock.adjust(5000);
    yield* fail(threadId, "run-2");
    yield* TestClock.adjust(5000);
    const failures = batches.slice(2).map((batch) => batch.items[0]?.eventId);
    assert.deepStrictEqual(failures, [
      yield* ids.forFailedRun(RunId.make("run-1")),
      yield* ids.forFailedRun(RunId.make("run-2")),
    ]);
    assert.notStrictEqual(failures[0], failures[1]);

    yield* escalate();
    yield* TestClock.adjust(5000);
    assert.strictEqual(batches.at(-1)?.items[0]?.kind, "sirke-escalation");
    assert.isUndefined(batches.at(-1)?.items[0]?.eventId);
    assert.isUndefined(published.at(-1)?.eventId);
  }).pipe(Effect.provide(harness)),
);

it.effect("keeps the digest service available after a startup read error", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE away_digest_state RENAME TO unavailable`;
    const service = Context.get(yield* Layer.build(Digest.layer), Digest.AwayDigestService);
    yield* sql`ALTER TABLE unavailable RENAME TO away_digest_state`;
    assert.isNull((yield* service.get()).digest);
  }).pipe(Effect.provide(harness)),
);

it.effect("discards corrupt pending digests on startup, read and acknowledgement", () =>
  Effect.gen(function* () {
    const { presence } = yield* setup;
    yield* TestClock.adjust(300000);
    yield* presence.recordHumanInteraction();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO away_digest_state(scope_key, away_started_at, pending_json, updated_at)
      VALUES ('global', '1970-01-01T00:00:00.000Z', '{', '1970-01-01T00:00:00.000Z')`;
    const empty = sql`SELECT pending_json FROM away_digest_state WHERE scope_key = 'global'`;
    yield* Effect.gen(function* () {
      const service = yield* Digest.AwayDigestService;
      assert.isNull((yield* empty)[0]?.pending_json);
      yield* sql`UPDATE away_digest_state SET pending_json = '{}'`;
      assert.isNull((yield* service.get()).digest);
      assert.isNull((yield* empty)[0]?.pending_json);
      yield* sql`UPDATE away_digest_state SET pending_json = ''`;
      yield* service.ack({ digestId: "stale" });
      assert.isNull((yield* empty)[0]?.pending_json);
    }).pipe(
      Effect.provide(Digest.layer),
      Effect.provideService(Projection.ProjectionStoreV2, {
        botAuthority: ordinaryThreadAuthority,
        getShellSnapshot: () => Effect.succeed({ threads: [shell] }),
      } as unknown as Projection.ProjectionStoreV2["Service"]),
    );
  }).pipe(Effect.provide(harness)),
);

const watch = Effect.gen(function* () {
  const service = yield* Digest.AwayDigestService;
  const results = yield* Queue.unbounded<AwayDigestGetResult>();
  yield* service.subscribe().pipe(
    Stream.runForEach((value) => Queue.offer(results, value)),
    Effect.forkScoped({ startImmediately: true }),
  );
  const next = Queue.take(results);
  const initial = yield* next;
  return { service, initial, next };
});
it.effect(
  "uses the pre-away interaction, groups changes and persists an idempotent acknowledgement",
  () =>
    Effect.gen(function* () {
      const { presence, queues } = yield* setup;
      yield* presence.recordHumanInteraction();
      yield* card("at watermark");
      yield* Effect.gen(function* () {
        const { initial, service, next } = yield* watch;
        assert.isNull(initial.digest);
        yield* TestClock.adjust(1000);
        yield* card("before timeout");
        yield* TestClock.adjust(20 * 60000);
        const wait = yield* queues.addWait({
          threadId,
          label: "Review API",
          kind: "pr",
          targetKey: "sample-org/app#1",
          wakeOnResolve: false,
        });
        yield* queues.resolveWait({ id: wait.id, wakeOwner: false });
        yield* queues.recordDecision({
          threadId,
          title: "Database",
          chosenOption: "SQLite",
          rationale: "Embedded",
        });
        yield* TestClock.adjust(5 * 60000);
        yield* presence.recordHumanInteraction();
        const { digest } = yield* next;
        assert.isNotNull(digest);
        const product = digest!.groups.find((group) => group.name === "Product");
        assert.deepStrictEqual(
          product?.needsYou.map((item) => item.title),
          ["before timeout"],
        );
        assert.strictEqual(product?.needsYou[0]?.options[0]?.id, "one");
        assert.strictEqual(product?.readyForReview[0]?.reason, "resolved-pr");
        assert.strictEqual(product?.decisions[0]?.chosenOption, "SQLite");
        assert.strictEqual(
          digest!.groups.find((group) => group.name === "Repository")?.blockedOrFailed[0]?.threadId,
          child,
        );
        const input = { digestId: digest!.digestId };
        yield* service.ack(input);
        assert.isNull((yield* next).digest);
        yield* service.ack(input);
        assert.isNull((yield* service.get()).digest);
      }).pipe(Effect.provide(Digest.layer), Effect.scoped);
      assert.isNull((yield* watch.pipe(Effect.provide(Digest.layer))).initial.digest);
    }).pipe(Effect.provide(harness)),
);

it.effect("ignores a short manual absence and preserves a longer one across restarts", () =>
  Effect.gen(function* () {
    const { presence } = yield* setup;
    yield* presence.setPresence({ mode: "present" });
    yield* Effect.gen(function* () {
      const { next } = yield* watch;
      yield* presence.setPresence({ mode: "away" });
      yield* TestClock.adjust(60000);
      yield* card("short");
      yield* presence.setPresence({ mode: "present" });
      assert.isNull((yield* next).digest);
      yield* presence.setPresence({ mode: "away" });
      yield* TestClock.adjust(240000);
      yield* card("long");
    }).pipe(Effect.provide(Digest.layer), Effect.scoped);
    yield* Effect.gen(function* () {
      const restored = yield* Presence.HumanPresence;
      yield* restored.start();
      yield* Effect.gen(function* () {
        const { next } = yield* watch;
        yield* TestClock.adjust(60000);
        yield* restored.setPresence({ mode: "present" });
        const { digest } = yield* next;
        assert.deepStrictEqual(
          digest?.groups[0]?.needsYou.map((item) => item.title),
          ["long"],
        );
      }).pipe(Effect.provide(Digest.layer), Effect.scoped);
    }).pipe(Effect.provide(Presence.layer), Effect.scoped);
    assert.isNotNull((yield* watch.pipe(Effect.provide(Digest.layer))).initial.digest);
  }).pipe(Effect.provide(harness)),
);

it.effect.each([1, 5])("keeps unreviewed items after another %i minute absence", (minutes) =>
  Effect.gen(function* () {
    const { presence } = yield* setup;
    yield* presence.recordHumanInteraction();
    yield* presence.setPresence({ mode: "away" });
    yield* Effect.gen(function* () {
      const { next, service } = yield* watch;
      yield* TestClock.adjust(300000);
      yield* card("first");
      yield* presence.setPresence({ mode: "present" });
      const first = (yield* next).digest;
      assert.isNotNull(first);
      yield* TestClock.adjust(500);
      yield* card("present gap");
      yield* TestClock.adjust(500);
      yield* presence.recordHumanInteraction();
      yield* presence.setPresence({ mode: "away" });
      yield* TestClock.adjust(minutes * 60000);
      yield* card("second");
      yield* presence.setPresence({ mode: "present" });
      const second = (yield* next).digest;
      if (minutes === 1) {
        assert.deepStrictEqual(second, first);
      } else {
        assert.strictEqual(second?.windowStart, first!.windowStart);
        assert.sameMembers(
          second!.groups.flatMap((group) => group.needsYou.map((item) => item.title)),
          ["first", "second"],
        );
        yield* service.ack({ digestId: first!.digestId });
        assert.deepStrictEqual((yield* service.get()).digest, second);
      }
    }).pipe(Effect.provide(Digest.layer), Effect.scoped);
  }).pipe(Effect.provide(harness)),
);

it.effect("omits empty windows and limits each section across all groups", () =>
  Effect.gen(function* () {
    const { presence } = yield* setup;
    yield* presence.recordHumanInteraction();
    yield* presence.setPresence({ mode: "away" });
    yield* Effect.gen(function* () {
      const { next, service } = yield* watch;
      yield* TestClock.adjust(300000);
      yield* presence.setPresence({ mode: "present" });
      assert.isNull((yield* next).digest);
      yield* presence.setPresence({ mode: "away" });
      yield* TestClock.adjust(1000);
      for (let i = 0; i < 22; i++) yield* card(`Choice ${i}`);
      yield* TestClock.adjust(300000);
      yield* presence.setPresence({ mode: "present" });
      const { digest } = yield* next;
      assert.strictEqual(digest?.groups[0]?.needsYou.length, 20);
      assert.strictEqual(digest?.truncated.needsYou, 2);
      yield* service.ack({ digestId: "stale" });
      assert.isNotNull((yield* service.get()).digest);
      yield* service.ack({ digestId: digest!.digestId });
      assert.isNull((yield* next).digest);
      yield* presence.setPresence({ mode: "away" });
      yield* TestClock.adjust(300000);
      yield* presence.setPresence({ mode: "present" });
      assert.isNull((yield* next).digest);
    }).pipe(
      Effect.provide(Digest.layer),
      Effect.provideService(Projection.ProjectionStoreV2, {
        botAuthority: ordinaryThreadAuthority,
        getShellSnapshot: () => Effect.succeed({ threads: [shell] }),
      } as unknown as Projection.ProjectionStoreV2["Service"]),
    );
  }).pipe(Effect.provide(harness)),
);

it.effect(
  "merges touching and overlapping windows and retains the oldest card across the cap",
  () =>
    Effect.gen(function* () {
      const { presence } = yield* setup;
      yield* presence.recordHumanInteraction();
      yield* presence.setPresence({ mode: "away" });
      yield* Effect.gen(function* () {
        const { next } = yield* watch;
        yield* TestClock.adjust(1);
        yield* card("oldest");
        yield* TestClock.adjust(300000);
        yield* presence.setPresence({ mode: "present" });
        const first = (yield* next).digest!;
        const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
        const windows = Array.from({ length: 20 }, (_, i) => ({
          start: iso(i * 10),
          end: iso(i * 10 + 5),
        }));
        windows.push({ start: iso(195), end: iso(200) }, { start: iso(198), end: first.windowEnd });
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE away_digest_state SET pending_json = ${JSON.stringify({ ...first, windows })}`;
        yield* TestClock.adjust(1000);
        yield* presence.recordHumanInteraction();
        yield* presence.setPresence({ mode: "away" });
        yield* TestClock.adjust(300000);
        yield* presence.setPresence({ mode: "present" });
        const digest = (yield* next).digest!;
        assert.lengthOf(digest.windows!, 20);
        assert.deepStrictEqual(digest.windows![0], { start: iso(0), end: iso(15) });
        assert.deepStrictEqual(digest.windows![18], { start: iso(190), end: first.windowEnd });
        assert.strictEqual(digest.groups[0]?.needsYou[0]?.title, "oldest");
      }).pipe(Effect.provide(Digest.layer), Effect.scoped);
    }).pipe(Effect.provide(harness)),
);

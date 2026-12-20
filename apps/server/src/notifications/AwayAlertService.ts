import {
  ThreadId,
  type AwayAlertBatch,
  type AwayAlertItem,
  type ServerSettings,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SirkeEngineService from "../memory/SirkeEngineService.ts";
import * as CoordinatorQueueService from "../orchestration-v2/CoordinatorQueueService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as HumanPresenceService from "../orchestration-v2/HumanPresenceService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as Settings from "../serverSettings.ts";

export class AwayAlertService extends Context.Service<
  AwayAlertService,
  {
    readonly subscribe: () => Stream.Stream<AwayAlertBatch>;
  }
>()("deva/notifications/AwayAlertService") {}

function enabled(item: AwayAlertItem, settings: ServerSettings, now: number) {
  if (
    !settings.awayAlertsEnabled ||
    (settings.awayAlertsMutedUntil !== null && Date.parse(settings.awayAlertsMutedUntil) > now)
  )
    return false;
  switch (item.kind) {
    case "needs-you":
      return settings.awayAlertNeedsYou;
    case "sirke-escalation":
      return settings.awayAlertSirkeEscalation;
    case "failure":
      return settings.awayAlertFailures;
  }
}

const make = Effect.gen(function* () {
  const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
  const presence = yield* HumanPresenceService.HumanPresence;
  const settings = yield* Settings.ServerSettingsService;
  const events = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sirke = yield* Effect.serviceOption(SirkeEngineService.SirkeEngineService);
  const relay = yield* Effect.serviceOption(AgentAwarenessRelay.AgentAwarenessRelay);
  const scope = yield* Scope.Scope;
  const batches = yield* PubSub.sliding<AwayAlertBatch>(16);
  const warn = (cause: unknown) => Effect.logWarning("Away alert processing failed", { cause });
  let pending: AwayAlertItem[] | undefined;
  const flush = Effect.fn("AwayAlertService.flush")(function* (window: AwayAlertItem[]) {
    yield* Effect.sleep(5000);
    if (pending !== window) return;
    pending = undefined;
    const config = yield* settings.getSettings;
    if ((yield* presence.getSnapshot).status !== "away") return;
    const now = yield* DateTime.now;
    const items = window.filter((item) => enabled(item, config, DateTime.toEpochMillis(now)));
    if (!items.length) return;
    yield* PubSub.publish(batches, { items, emittedAt: DateTime.formatIso(now) });
    if (Option.isSome(relay)) {
      for (const threadId of new Set(items.map((item) => item.threadId)))
        yield* relay.value.publishThread(threadId);
    }
  });
  const enqueue = Effect.fn("AwayAlertService.enqueue")(function* (item: AwayAlertItem) {
    const snapshot = yield* presence.getSnapshot;
    if (
      snapshot.status !== "away" ||
      Date.parse(item.createdAt) < Date.parse(snapshot.statusChangedAt)
    )
      return;
    if (!enabled(item, yield* settings.getSettings, DateTime.toEpochMillis(yield* DateTime.now)))
      return;
    const short = { ...item, title: item.title.slice(0, 120), body: item.body.slice(0, 240) };
    if (pending) {
      pending.push(short);
      return;
    }
    pending = [short];
    yield* flush(pending).pipe(
      Effect.catch(warn),
      Effect.forkIn(scope, { startImmediately: true }),
    );
  });
  const changes = yield* presence.subscribeChanges;
  yield* changes.pipe(
    Stream.runForEach((snapshot) =>
      Effect.sync(() => {
        if (snapshot.status === "present") pending = undefined;
      }),
    ),
    Effect.forkScoped,
  );
  const afterSequence = yield* events.latestSequence();
  const open = () => queues.listNeedsYou({ status: "open" });
  let seen = new Set((yield* open()).map((card) => card.id));
  const scan = Effect.fn("AwayAlertService.scan")(function* () {
    const cards = yield* open();
    const previous = seen;
    seen = new Set(cards.map((card) => card.id));
    for (const card of cards) {
      if (previous.has(card.id)) continue;
      yield* enqueue({
        kind: "needs-you",
        threadId: card.threadId,
        title: card.title,
        body: card.summary,
        urgency: card.priority,
        deepLink: { threadId: card.threadId, needsYouId: card.id },
        createdAt: card.createdAt,
      });
    }
  });
  yield* queues.subscribeMutations().pipe(
    Stream.runForEach(() => scan().pipe(Effect.catch(warn))),
    Effect.forkScoped({ startImmediately: true }),
  );
  if (Option.isSome(sirke)) {
    yield* sirke.value.escalationEvents.pipe(
      Stream.runForEach((record) =>
        Effect.gen(function* () {
          if (!record.threadId?.trim()) return;
          const threadId = ThreadId.make(record.threadId.trim());
          yield* enqueue({
            kind: "sirke-escalation",
            threadId,
            title: "Sirke escalation",
            body: record.summary,
            urgency: "urgent",
            deepLink: { threadId },
            createdAt: DateTime.formatIso(yield* DateTime.now),
          });
        }).pipe(Effect.catch(warn)),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  }
  yield* events.stream({ afterSequence, eventType: "run.updated", bounded: false }).pipe(
    Stream.runForEach(({ event }) =>
      Effect.gen(function* () {
        if (
          event.type !== "run.updated" ||
          event.payload.status !== "failed" ||
          event.payload.completedAt === null
        )
          return;
        if ((yield* presence.getSnapshot).status !== "away") return;
        const threadId = event.threadId;
        const shell = yield* projections.getThreadShell(threadId);
        const role = shell?.constitutionSummary?.threadRole;
        if (
          role !== "owner" &&
          role !== "orch" &&
          !(yield* queues.listWaits({ status: "open" })).some(
            (wait) => wait.kind === "thread" && wait.targetThreadId === threadId,
          )
        )
          return;
        yield* enqueue({
          kind: "failure",
          threadId,
          title: "Run failed",
          body: shell?.title ?? "A thread needs attention.",
          urgency: "high",
          deepLink: { threadId },
          createdAt: DateTime.formatIso(event.occurredAt),
        });
      }).pipe(Effect.catch(warn)),
    ),
    Effect.catch(warn),
    Effect.forkScoped({ startImmediately: true }),
  );
  return AwayAlertService.of({ subscribe: () => Stream.fromPubSub(batches) });
});
export const layer = Layer.effect(AwayAlertService, make);

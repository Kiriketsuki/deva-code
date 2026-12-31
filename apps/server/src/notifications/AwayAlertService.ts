import {
  ThreadId,
  type AwayAlertBatch,
  type AwayAlertItem,
  type RunId,
  type ServerSettings,
} from "@deva/contracts";
import { agentPlainText } from "@deva/shared/agentMarkdown";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SirkeEngineService from "../memory/SirkeEngineService.ts";
import * as CoordinatorQueueService from "../orchestration-v2/CoordinatorQueueService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as HumanPresenceService from "../orchestration-v2/HumanPresenceService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as Settings from "../serverSettings.ts";
import { AlertEventIds } from "./AlertEventIds.ts";
import { AwayAlertOverlay } from "./AwayAlertOverlay.ts";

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

const MAX_PARSED_CHARS = 4000;
/**
 * The only step that removes the Markdown signs of an alert. No client repeats it. The signs go
 * before the cut, because a cut can leave half of a pair. A cut never leaves half of an emoji.
 */
const alertText = (text: string, length: number) =>
  agentPlainText(text.slice(0, MAX_PARSED_CHARS))
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/, "");

const backoff = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
);

const make = Effect.gen(function* () {
  const overlays = yield* AwayAlertOverlay;
  const eventIds = yield* AlertEventIds;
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
  const changes = yield* presence.subscribeChanges;
  const initial = yield* presence.getSnapshot;
  let watermark = initial.lastHumanInteractionAt ?? initial.statusChangedAt;
  let afterSequence = yield* events.latestSequence();
  const open = () => queues.listNeedsYou({ status: "open" });
  let seen = new Map((yield* open()).map((card) => [card.id, card.revision ?? 1]));
  const publish = (threadId: ThreadId) =>
    Option.isSome(relay) ? relay.value.publishThread(threadId) : Effect.void;
  let pending: AwayAlertItem[] | undefined;
  const flush = Effect.fn("AwayAlertService.flush")(function* (window: AwayAlertItem[]) {
    yield* Effect.sleep(5000);
    if (pending !== window) return;
    pending = undefined;
    const config = yield* settings.getSettings;
    if ((yield* presence.getSnapshot).status !== "away") return;
    const now = yield* DateTime.now;
    const items = window.filter(
      (item) =>
        (!item.deepLink.needsYouId || seen.has(item.deepLink.needsYouId)) &&
        enabled(item, config, DateTime.toEpochMillis(now)),
    );
    if (!items.length || (yield* presence.getSnapshot).status !== "away") return;
    for (const item of items) {
      if (item.kind === "failure") continue;
      overlays.set(item.threadId, {
        title: item.title,
        detail: item.kind === "needs-you" ? "Needs your input" : "Sirke escalation",
        at: now,
        needsYouId: item.deepLink.needsYouId,
        eventId: item.eventId,
      });
    }
    yield* PubSub.publish(batches, { items, emittedAt: DateTime.formatIso(now) });
    for (const threadId of new Set(items.map((item) => item.threadId))) yield* publish(threadId);
  });
  const enqueue = Effect.fn("AwayAlertService.enqueue")(function* (item: AwayAlertItem) {
    const snapshot = yield* presence.getSnapshot;
    if (snapshot.status !== "away" || Date.parse(item.createdAt) < Date.parse(watermark))
      return false;
    if (!enabled(item, yield* settings.getSettings, DateTime.toEpochMillis(yield* DateTime.now)))
      return false;
    if (
      yield* projections.botAuthority
        .isRestricted(item.threadId)
        .pipe(Effect.orElseSucceed(() => true))
    )
      return false;
    const short = { ...item, title: alertText(item.title, 120), body: alertText(item.body, 240) };
    if (pending) {
      const id = item.deepLink.needsYouId;
      const index = id ? pending.findIndex((entry) => entry.deepLink.needsYouId === id) : -1;
      if (index < 0) pending.push(short);
      else pending[index] = short;
      return true;
    }
    pending = [short];
    yield* flush(pending).pipe(
      Effect.catch(warn),
      Effect.forkIn(scope, { startImmediately: true }),
    );
    return true;
  });
  const scan = Effect.fn("AwayAlertService.scan")(function* () {
    const snapshot = yield* presence.getSnapshot;
    // Keep new cards eligible until the auto-away timer captures the last interaction.
    if (snapshot.status === "present" && snapshot.mode === "auto") return;
    const cards = yield* open();
    const previous = seen;
    seen = new Map(cards.map((card) => [card.id, card.revision ?? 1]));
    for (const [id, entry] of overlays) {
      if (entry.needsYouId && !seen.has(entry.needsYouId)) {
        overlays.delete(id);
        yield* publish(id);
      }
    }
    for (const card of cards) {
      if (previous.get(card.id) === (card.revision ?? 1)) continue;
      const eventId = yield* eventIds.forNeedsYou(card);
      yield* enqueue({
        kind: "needs-you",
        threadId: card.threadId,
        title: card.title,
        body: card.questions?.[0]?.prompt ?? card.summary,
        urgency: card.priority,
        deepLink: { threadId: card.threadId, needsYouId: card.id },
        createdAt: (card.revision ?? 1) > 1 ? card.updatedAt : card.createdAt,
        ...(eventId === undefined ? {} : { eventId }),
      });
    }
  });
  let away = initial.status === "away";
  yield* changes.pipe(
    Stream.tapError(warn),
    Stream.retry(backoff),
    Stream.runForEach((snapshot) =>
      Effect.gen(function* () {
        if (snapshot.status === "present") {
          away = false;
          pending = undefined;
          const ids = [...overlays.keys()];
          overlays.clear();
          for (const id of ids) yield* publish(id);
        } else if (!away) {
          away = true;
          watermark = snapshot.lastHumanInteractionAt ?? snapshot.statusChangedAt;
          if (snapshot.mode === "auto") yield* scan().pipe(Effect.catch(warn));
        }
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Stream.suspend(() => queues.subscribeMutations()).pipe(
    Stream.onStart(scan()),
    Stream.mapEffect(() => scan()),
    Stream.tapError(warn),
    Stream.retry(backoff),
    Stream.runDrain,
    Effect.forkScoped({ startImmediately: true }),
  );
  if (Option.isSome(sirke)) {
    yield* sirke.value.escalationEvents.pipe(
      Stream.tapError(warn),
      Stream.retry(backoff),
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
  const failedRuns = new Set<RunId>();
  yield* Stream.suspend(() =>
    events.stream({ afterSequence, eventType: "run.updated", bounded: false }),
  ).pipe(
    Stream.tapError(warn),
    Stream.retry(backoff),
    Stream.runForEach(({ event, sequence }) =>
      Effect.gen(function* () {
        afterSequence = sequence;
        if (
          event.type !== "run.updated" ||
          event.payload.status !== "failed" ||
          event.payload.completedAt === null ||
          failedRuns.has(event.payload.id)
        )
          return;
        if ((yield* presence.getSnapshot).status !== "away") return;
        if (
          yield* projections.botAuthority
            .protectedRun(event.payload.id)
            .pipe(Effect.orElseSucceed(() => true))
        )
          return;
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
        const eventId = yield* eventIds.forFailedRun(event.payload.id);
        const queued = yield* enqueue({
          kind: "failure",
          threadId,
          title: "Run failed",
          body: shell?.title ?? "A thread needs attention.",
          urgency: "high",
          deepLink: { threadId },
          createdAt: DateTime.formatIso(event.occurredAt),
          ...(eventId === undefined ? {} : { eventId }),
        });
        if (queued) {
          failedRuns.add(event.payload.id);
          if (failedRuns.size > 1024) failedRuns.delete(failedRuns.values().next().value!);
        }
      }).pipe(Effect.catch(warn)),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  return AwayAlertService.of({ subscribe: () => Stream.fromPubSub(batches) });
});
export const layer = Layer.effect(AwayAlertService, make);

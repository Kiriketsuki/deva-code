import {
  canonicalJsonDigest,
  CommandId,
  IsoDateTime,
  isProviderNativeSubagentThread,
  NonNegativeInt,
  OrchestrationBusEvent,
  OrchestrationBusEventType,
  PositiveInt,
  ProjectId,
  resolveParentThreadId,
  resolveMessageEnvelope,
  ThreadId,
  type EventDeliverySuppressionReason,
  type EventListInput,
  type EventSubscribeInput,
  type EventSubscriptionRecord,
  type EventSubscriptionStatus,
  type EventUnsubscribeInput,
  type MessageEnvelope,
  type OrchestrationV2AppThread,
  type OrchestrationV2StoredEvent,
  type PullRequestChecksState,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@deva/contracts";
import * as KeyedLock from "@deva/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import {
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import * as EventSink from "./EventSink.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as HumanPresenceService from "./HumanPresenceService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { makeForegroundWorkTracker } from "./foregroundWork.ts";
import { RETAINED_EVENT_HISTORY } from "./ProjectionMaintenance.ts";
import * as ParentRunNotice from "./ParentRunNotice.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const BUS_PROJECTION_NAME = "orchestration-event-bus";
const BUS_PROJECTION_SCHEMA_VERSION = 1;
const AUTO_HIERARCHY_EVENT_TYPES: ReadonlySet<OrchestrationBusEventType> = new Set([
  "thread.settled",
  "thread.blocked",
  "thread.failed",
]);

/** The events PullRequestWatchReactor also sends as a wake to every thread watching the PR. */
const DIRECT_WATCH_WAKE_EVENT_TYPES: ReadonlySet<OrchestrationBusEventType> = new Set([
  "pr.checks_passed",
  "pr.checks_failed",
  "pr.conflict_detected",
  "pr.merged",
  "pr.review_updated",
]);

// The checks a watch last saw. A snapshot after the watch ends repeats them for the same head.
const watchedChecksState = (watch: ThreadPullRequestWatch): PullRequestChecksState | null =>
  watch.checksPending === true
    ? "pending"
    : watch.failedChecks.length > 0
      ? "failing"
      : watch.passed
        ? "passing"
        : null;

export interface OrchestrationEventBusConfigValue {
  readonly coalesceWindowMs: number;
  readonly maxCoalesceWaitMs: number;
  readonly maxChainDepth: number;
  readonly pingPongWindowMs: number;
  readonly pingPongThreshold: number;
}

export const OrchestrationEventBusConfig = Context.Reference<OrchestrationEventBusConfigValue>(
  "deva/orchestration-v2/OrchestrationEventBusConfig",
  {
    defaultValue: () => ({
      coalesceWindowMs: 250,
      maxCoalesceWaitMs: 2_000,
      maxChainDepth: 5,
      pingPongWindowMs: 60_000,
      pingPongThreshold: 4,
    }),
  },
);

export class OrchestrationEventBusError extends Schema.TaggedError<OrchestrationEventBusError>()(
  "OrchestrationEventBusError",
  {
    operation: Schema.Literals([
      "subscribe",
      "list-subscriptions",
      "unsubscribe",
      "publish",
      "start",
      "drain",
      "ingest",
      "dispatch",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Orchestration event bus ${this.operation} failed.`;
  }
}

export { resolveParentThreadId };

export class OrchestrationEventBus extends Context.Service<
  OrchestrationEventBus,
  {
    readonly acknowledgeChildRead: Effect.Success<typeof ParentRunNotice.make>["acknowledgeRead"];
    readonly subscribe: (
      input: EventSubscribeInput,
    ) => Effect.Effect<EventSubscriptionRecord, OrchestrationEventBusError>;
    readonly listSubscriptions: (
      input?: EventListInput,
    ) => Effect.Effect<ReadonlyArray<EventSubscriptionRecord>, OrchestrationEventBusError>;
    readonly unsubscribe: (
      input: EventUnsubscribeInput,
    ) => Effect.Effect<boolean, OrchestrationEventBusError>;
    readonly publish: (
      event: OrchestrationBusEvent,
    ) => Effect.Effect<void, OrchestrationEventBusError>;
    readonly start: () => Effect.Effect<void, OrchestrationEventBusError, Scope.Scope>;
    readonly drain: Effect.Effect<void, OrchestrationEventBusError>;
  }
>()("deva/orchestration-v2/OrchestrationEventBus") {}

interface SubscriptionRow {
  readonly subscription_id: string;
  readonly subscriber_thread_id: string;
  readonly source_thread_id: string | null;
  readonly source_project_id: string | null;
  readonly event_types_json: string;
  readonly one_shot: number;
  readonly coalesce_window_ms: number;
  readonly status: string;
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly expires_at: string | null;
}

interface DeliveryRow {
  readonly delivery_id: string;
  readonly dedupe_key: string;
  readonly subscription_id: string | null;
  readonly subscriber_thread_id: string;
  readonly source_thread_id: string | null;
  readonly event_type: string;
  readonly bus_event_id: string;
  readonly event_sequence: number | null;
  readonly payload_json: string;
  readonly status: string;
  readonly batch_command_id: string | null;
  readonly result_rejections: number;
  readonly suppression_reason: string | null;
  readonly chain_depth: number;
  readonly available_at: string;
  readonly created_at: string;
  readonly dispatched_at: string | null;
}

interface TranslatedBusEvent {
  readonly repeat?: boolean;
  /** The parent at the time of the settle needs no news. A parent that came later gets none too. */
  readonly parentKnows?: boolean;
  readonly event: OrchestrationBusEvent;
  readonly dedupeKey: string;
}

interface PendingDispatchTimer {
  readonly generation: number;
  readonly fiber: Fiber.Fiber<void, never>;
  readonly batchOpenedAtMs: number;
  readonly dispatchAtMs: number;
  readonly settled: Deferred.Deferred<void>;
}

const EventTypesJson = Schema.fromJsonString(Schema.Array(OrchestrationBusEventType));
const decodeEventTypes = Schema.decodeUnknownSync(EventTypesJson);
const encodeEventTypes = Schema.encodeSync(EventTypesJson);
const encodeDeliveryIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeBusEventJson = Schema.encodeSync(Schema.fromJsonString(OrchestrationBusEvent));
const decodeBusEventJson = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationBusEvent));

/** A check of open thread waits on one target, with the trigger that may have drained it. */
interface DrainCheck {
  readonly threadId: ThreadId;
  /** Only waits created at or before this time resolve, so a replay leaves later waits open. */
  readonly waitsCreatedBy: IsoDateTime;
  readonly occurredAt: IsoDateTime;
  readonly busEventId: string;
  readonly projectId: ProjectId | undefined;
  readonly summary: string;
}

const isoFromMillis = (ms: number): IsoDateTime =>
  IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));

const parseMillis = (value: string, fallback: number): number => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const maxIso = (left: string | null, right: string | null): string | null => {
  if (left === null) return right;
  if (right === null) return left;
  return left >= right ? left : right;
};

const toSubscriptionRecord = (row: SubscriptionRow): EventSubscriptionRecord => ({
  subscriptionId: row.subscription_id,
  subscriberThreadId: ThreadId.make(row.subscriber_thread_id),
  sourceThreadId: row.source_thread_id === null ? null : ThreadId.make(row.source_thread_id),
  sourceProjectId: row.source_project_id === null ? null : ProjectId.make(row.source_project_id),
  eventTypes: decodeEventTypes(row.event_types_json),
  oneShot: row.one_shot !== 0,
  coalesceWindowMs: NonNegativeInt.make(Math.max(0, row.coalesce_window_ms)),
  status: row.status as EventSubscriptionStatus,
  createdBy: row.created_by,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
  expiresAt: row.expires_at === null ? null : IsoDateTime.make(row.expires_at),
});

const eventSourceThreadId = (event: OrchestrationBusEvent): ThreadId | null =>
  event.sourceThreadId ?? null;

const PR_BUS_EVENT_TYPES: ReadonlySet<OrchestrationBusEventType> = new Set([
  "pr.checks_passed",
  "pr.checks_failed",
  "pr.conflict_detected",
  "pr.head_updated",
  "pr.merged",
  "pr.review_updated",
  "pr.watch_degraded",
]);

const eventPrKey = (event: OrchestrationBusEvent): string | null =>
  PR_BUS_EVENT_TYPES.has(event.type) && "prKey" in event ? event.prKey : null;

const defaultEventDedupeKey = (event: OrchestrationBusEvent): string => {
  switch (event.type) {
    case "thread.run_completed":
      return `thread.run_completed:${event.sourceThreadId}:${event.runId}`;
    case "thread.settled":
      return `thread.settled:${event.sourceThreadId}:${event.settledAt}`;
    case "thread.blocked":
      return `thread.blocked:${event.sourceThreadId}:${event.requestId}`;
    case "thread.failed":
      return `thread.failed:${event.sourceThreadId}:${event.runId}`;
    case "thread.pr_opened":
      return `thread.pr_opened:${event.sourceThreadId}:${event.prKey}`;
    case "pr.checks_passed":
      return `pr.checks_passed:${event.sourceThreadId}:${event.prKey}:${event.headSha ?? "unknown"}:${event.checksDigest ?? "none"}:${event.busEventId}`;
    case "pr.checks_failed":
      return `pr.checks_failed:${event.sourceThreadId}:${event.prKey}:${event.headSha ?? "unknown"}:${event.checksDigest ?? "none"}:${event.busEventId}`;
    case "pr.conflict_detected":
      return `pr.conflict_detected:${event.sourceThreadId}:${event.prKey}:${event.headSha ?? "unknown"}:${event.busEventId}`;
    case "pr.head_updated":
      return `pr.head_updated:${event.sourceThreadId}:${event.prKey}:${event.previousHeadSha ?? "none"}:${event.headSha}`;
    case "pr.merged":
      return `pr.merged:${event.sourceThreadId}:${event.prKey}:${event.mergeCommitSha ?? event.headSha ?? "unknown"}`;
    case "pr.review_updated":
      return `pr.review_updated:${event.sourceThreadId}:${event.prKey}:${event.reviewId ?? event.busEventId}`;
    case "pr.watch_degraded":
      return `pr.watch_degraded:${event.sourceThreadId}:${event.prKey}:${event.busEventId}`;
    case "wait.resolved":
      return `wait.resolved:${event.busEventId}`;
  }
};

const summarizeSingleEvent = (event: OrchestrationBusEvent): string => {
  switch (event.type) {
    case "thread.run_completed":
      return `Thread ${event.sourceThreadId} run ${event.runId} ended (${event.status}). [thread.run_completed]`;
    case "thread.settled":
      return event.title
        ? `${event.title} settled (${event.sourceThreadId}) at ${event.settledAt}. [thread.settled]`
        : `Child thread ${event.sourceThreadId} settled at ${event.settledAt}. [thread.settled]`;
    case "thread.blocked":
      return `Thread ${event.sourceThreadId} is blocked on ${event.requestKind} request ${event.requestId}${event.summary ? `: ${event.summary}` : ""}. [thread.blocked]`;
    case "thread.failed":
      return `Thread ${event.sourceThreadId} run ${event.runId} failed${event.reason ? `: ${event.reason}` : ""}. [thread.failed]`;
    case "thread.pr_opened":
      return `Thread ${event.sourceThreadId} opened pull request #${event.number} (${event.url}). [thread.pr_opened]`;
    case "pr.checks_passed":
      return `Pull request #${event.number} (${event.url}) checks passed${event.headSha ? ` on ${event.headSha}` : ""}. [pr.checks_passed]`;
    case "pr.checks_failed": {
      const failingNames =
        event.failingJobs !== undefined && event.failingJobs.length > 0
          ? event.failingJobs.map((job) => (job.url ? `${job.name} (${job.url})` : job.name))
          : event.failedChecks;
      return `Pull request #${event.number} (${event.url}) checks failed${failingNames.length > 0 ? `: ${failingNames.join(", ")}` : ""}. [pr.checks_failed]`;
    }
    case "pr.conflict_detected":
      return `Pull request #${event.number} (${event.url}) conflicts with ${event.baseBranch}${event.headSha ? ` on ${event.headSha}` : ""}. [pr.conflict_detected]`;
    case "pr.head_updated":
      return `Pull request #${event.number} (${event.url}) head updated to ${event.headSha} on ${event.headBranch} (${event.trigger}). [pr.head_updated]`;
    case "pr.merged":
      return `Pull request #${event.number} (${event.url}) merged into ${event.baseBranch}${event.mergedBy ? ` by ${event.mergedBy}` : ""}${event.mergeCommitSha ? ` (${event.mergeCommitSha.slice(0, 7)})` : ""}. [pr.merged]`;
    case "pr.review_updated":
      return `Pull request #${event.number} (${event.url}) review updated${event.reviewerLogin ? ` by ${event.reviewerLogin}` : ""}${event.reviewState ? ` (${event.reviewState})` : event.reviewDecision ? ` (${event.reviewDecision})` : ""}${event.summary ? `: ${event.summary}` : ""}. [pr.review_updated]`;
    case "pr.watch_degraded":
      return `Pull request #${event.number} (${event.url}) watcher degraded after ${event.consecutiveErrors} consecutive errors${event.errorCode ? ` (${event.errorCode})` : ""}${event.lastError ? `: ${event.lastError}` : ""}. [pr.watch_degraded]`;
    case "wait.resolved":
      return `Wait ${event.waitId} ${event.resolution}${event.summary ? `: ${event.summary}` : ""}. [wait.resolved]`;
  }
};

const formatBatchWakeText = (events: ReadonlyArray<OrchestrationBusEvent>): string => {
  if (events.length === 1) {
    return summarizeSingleEvent(events[0]!);
  }
  const lines = [
    `${events.length} orchestration bus events arrived:`,
    ...events.map((event) => `- ${summarizeSingleEvent(event)}`),
  ];
  return lines.join("\n");
};

const buildBatchEnvelope = (
  subscriberThreadId: ThreadId,
  events: ReadonlyArray<OrchestrationBusEvent>,
): MessageEnvelope => {
  if (events.length === 1) {
    const only = events[0]!;
    return {
      origin: "system_event",
      eventType: only.type,
      sourceId: only.sourceThreadId ?? only.busEventId,
      summary: summarizeSingleEvent(only),
    };
  }
  return {
    origin: "system_event",
    eventType: "event_bus.batch",
    sourceId: subscriberThreadId,
    summary: `${events.length} coalesced orchestration events`,
  };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventSink = yield* EventSink.EventSinkV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const humanPresenceOption = yield* Effect.serviceOption(HumanPresenceService.HumanPresence);
  const config = yield* OrchestrationEventBusConfig;
  const dispatchLocks = yield* KeyedLock.makeRunner<ThreadId>();
  const parentRunNotice = yield* ParentRunNotice.make;
  const coordinatorQueue = yield* Effect.serviceOption(
    CoordinatorQueueService.CoordinatorQueueService,
  );

  let serviceScope: Scope.Scope | null = null;
  let streamActive = false;
  let lastProcessedSequence = 0;
  let nextSubscriptionSeq = 0;
  let timerSeq = 0;
  let inFlightDispatches = 0;

  const sequenceWaiters: Array<{
    readonly target: number;
    readonly deferred: Deferred.Deferred<void>;
  }> = [];
  const idleWaiters: Array<Deferred.Deferred<void>> = [];
  const subscriberTimers = new Map<ThreadId, PendingDispatchTimer>();
  const humanResetAtByThread = new Map<ThreadId, string>();
  // The checks state and head last seen for each thread's pull request.
  const lastPrChecksStateByKey = new Map<
    string,
    { readonly state: string; readonly headSha: string | null }
  >();

  const notifySequenceWaiters = (seq: number) => {
    for (let index = sequenceWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = sequenceWaiters[index]!;
      if (seq >= waiter.target) {
        sequenceWaiters.splice(index, 1);
        Deferred.doneUnsafe(waiter.deferred, Exit.void);
      }
    }
  };

  const notifyIdleWaiters = () => {
    if (inFlightDispatches > 0) return;
    while (idleWaiters.length > 0) {
      const deferred = idleWaiters.pop()!;
      Deferred.doneUnsafe(deferred, Exit.void);
    }
  };

  // Reads the most recent human interaction timestamp on a thread from in-memory + presence store.
  const latestHumanInterventionIso = Effect.fnUntraced(function* (threadId: ThreadId) {
    let latest = humanResetAtByThread.get(threadId) ?? null;
    if (Option.isSome(humanPresenceOption)) {
      const presence = yield* humanPresenceOption.value.getThreadPresence(threadId);
      latest = maxIso(latest, presence.lastThreadHumanInteractionAt);
    }
    return latest;
  });

  // Computes prospective chain depth for a wake from source -> subscriber, resetting after human input.
  const computeChainDepth = Effect.fnUntraced(function* (sourceThreadId: ThreadId | null) {
    if (sourceThreadId === null) return PositiveInt.make(1);
    const humanCutoff = yield* latestHumanInterventionIso(sourceThreadId);
    const rows =
      humanCutoff === null
        ? yield* sql<{ readonly chain_depth: number }>`
            SELECT chain_depth
            FROM orchestration_v2_event_deliveries
            WHERE subscriber_thread_id = ${sourceThreadId}
              AND status = 'dispatched'
            ORDER BY dispatched_at DESC, rowid DESC
            LIMIT 1
          `
        : yield* sql<{ readonly chain_depth: number }>`
            SELECT chain_depth
            FROM orchestration_v2_event_deliveries
            WHERE subscriber_thread_id = ${sourceThreadId}
              AND status = 'dispatched'
              AND dispatched_at > ${humanCutoff}
            ORDER BY dispatched_at DESC, rowid DESC
            LIMIT 1
          `;
    const previousDepth = rows[0]?.chain_depth ?? 0;
    return PositiveInt.make(previousDepth + 1);
  });

  // Checks consecutive alternating A <-> B hops within pingPongWindowMs after human intervention.
  const exceedsPingPongThreshold = Effect.fnUntraced(function* (
    sourceThreadId: ThreadId | null,
    subscriberThreadId: ThreadId,
    nowMs: number,
  ) {
    if (sourceThreadId === null || sourceThreadId === subscriberThreadId) return false;
    const windowCutoff = isoFromMillis(nowMs - config.pingPongWindowMs);
    const sourceHuman = yield* latestHumanInterventionIso(sourceThreadId);
    const targetHuman = yield* latestHumanInterventionIso(subscriberThreadId);
    const humanCutoff = maxIso(sourceHuman, targetHuman);
    const rows =
      humanCutoff === null
        ? yield* sql<{
            readonly source_thread_id: string | null;
            readonly subscriber_thread_id: string;
          }>`
            SELECT source_thread_id, subscriber_thread_id
            FROM orchestration_v2_event_deliveries
            WHERE status = 'dispatched'
              AND dispatched_at >= ${windowCutoff}
              AND (
                (source_thread_id = ${sourceThreadId} AND subscriber_thread_id = ${subscriberThreadId})
                OR
                (source_thread_id = ${subscriberThreadId} AND subscriber_thread_id = ${sourceThreadId})
              )
            ORDER BY dispatched_at ASC, rowid ASC
          `
        : yield* sql<{
            readonly source_thread_id: string | null;
            readonly subscriber_thread_id: string;
          }>`
            SELECT source_thread_id, subscriber_thread_id
            FROM orchestration_v2_event_deliveries
            WHERE status = 'dispatched'
              AND dispatched_at >= ${windowCutoff}
              AND dispatched_at > ${humanCutoff}
              AND (
                (source_thread_id = ${sourceThreadId} AND subscriber_thread_id = ${subscriberThreadId})
                OR
                (source_thread_id = ${subscriberThreadId} AND subscriber_thread_id = ${sourceThreadId})
              )
            ORDER BY dispatched_at ASC, rowid ASC
          `;

    // Collapse consecutive same-direction hops so coalesced multi-event bursts cannot break streak detection.
    const collapsedHops: Array<{ readonly from: string | null; readonly to: string }> = [];
    for (const row of rows) {
      const previous = collapsedHops[collapsedHops.length - 1];
      if (
        previous !== undefined &&
        previous.from === row.source_thread_id &&
        previous.to === row.subscriber_thread_id
      ) {
        continue;
      }
      collapsedHops.push({ from: row.source_thread_id, to: row.subscriber_thread_id });
    }

    // Walk backwards from the prospective hop to count the current alternating streak.
    let alternatingStreak = 1;
    let expectedFrom: string = subscriberThreadId;
    let expectedTo: string = sourceThreadId;
    for (let index = collapsedHops.length - 1; index >= 0; index -= 1) {
      const hop = collapsedHops[index]!;
      if (hop.from === expectedFrom && hop.to === expectedTo) {
        alternatingStreak += 1;
        const nextFrom = expectedTo;
        expectedTo = expectedFrom;
        expectedFrom = nextFrom;
      } else {
        break;
      }
    }
    return alternatingStreak >= config.pingPongThreshold;
  });

  const finishWaitWakes = (
    ids: readonly string[],
    status: "sent" | "skipped" | "failed",
    now: IsoDateTime,
  ) => sql`
    UPDATE coordinator_wait_items
    SET wake_status = ${status}, updated_at = ${now}
    WHERE wake_status = 'pending' AND item_id IN (
      SELECT json_extract(payload_json, '$.waitId') FROM orchestration_v2_event_deliveries
      WHERE delivery_id IN (SELECT value FROM json_each(${encodeDeliveryIds(ids)}))
        AND event_type = 'wait.resolved' AND subscription_id IS NULL
    )
  `;

  // Flushes all currently pending deliveries for one subscriber as a single coalesced wake turn.
  const flushSubscriber = Effect.fn("OrchestrationEventBus.flushSubscriber")(function* (
    subscriberThreadId: ThreadId,
  ) {
    yield* dispatchLocks.run(
      subscriberThreadId,
      Effect.gen(function* () {
        const rows = yield* sql<DeliveryRow>`
          SELECT *
          FROM orchestration_v2_event_deliveries
          WHERE subscriber_thread_id = ${subscriberThreadId}
            AND status = 'pending'
          ORDER BY created_at ASC, delivery_id ASC
        `;
        if (rows.length === 0) return;

        const nowMs = yield* Clock.currentTimeMillis;
        const nowIso = isoFromMillis(nowMs);
        const targetThread = yield* projections.getThread(subscriberThreadId).pipe(Effect.option);
        const unavailable =
          Option.isNone(targetThread) ||
          targetThread.value.archivedAt !== null ||
          targetThread.value.deletedAt !== null;
        const pendingRows: DeliveryRow[] = [];
        const skipped: string[] = [];
        for (const row of rows) {
          if (
            unavailable ||
            (targetThread.value.settledOverride === "settled" &&
              row.event_type === "thread.settled" &&
              row.subscription_id === null)
          ) {
            skipped.push(row.delivery_id);
          } else {
            pendingRows.push(row);
          }
        }
        if (skipped.length > 0) {
          yield* sql.withTransaction(
            Effect.forEach(
              skipped,
              (deliveryId) => sql`
                UPDATE orchestration_v2_event_deliveries
                SET status = 'suppressed',
                    suppression_reason = 'subscriber_unavailable'
                WHERE delivery_id = ${deliveryId} AND status = 'pending'
              `,
              { discard: true },
            ).pipe(Effect.andThen(finishWaitWakes(skipped, "skipped", nowIso))),
          );
        }

        if (pendingRows.length === 0) return;
        const deliveryIds = pendingRows.map((row) => row.delivery_id);
        const events = pendingRows.map((row) => decodeBusEventJson(row.payload_json));
        // A stored rejection is final for that command ID. An uncertain outcome must replay
        // the same command, including across a restart.
        const rejections = pendingRows.reduce(
          (max, row) => Math.max(max, row.result_rejections),
          0,
        );
        const digest = canonicalJsonDigest({
          subscriberThreadId,
          deliveryIds,
          ...(rejections ? { rejections } : {}),
        });
        const batchCommandId = CommandId.make(`server:event-bus:${digest}`);
        const batchMessageId = ParentRunNotice.busWakeMessageId(batchCommandId);
        const results = yield* Effect.forEach(events, (event, index) =>
          pendingRows[index]?.dedupe_key.startsWith("child-result:") &&
          (event.type === "thread.run_completed" || event.type === "thread.failed")
            ? parentRunNotice.resultText(event)
            : Effect.undefined,
        );
        const text = results.some(Boolean)
          ? events
              .map((event, index) => {
                const result = results[index];
                if (!result) return summarizeSingleEvent(event);
                if (!result.answer) return result.heading;
                // Keep unfinished Markdown in one answer from swallowing the next child's link.
                const answer =
                  events.length > 1 ? result.answer.replace(/^/gmu, "> ") : result.answer;
                return `${result.heading}\n\n${answer}`;
              })
              .join("\n\n")
          : formatBatchWakeText(events);
        const envelope =
          results[0] && events.length === 1
            ? { ...buildBatchEnvelope(subscriberThreadId, events), summary: results[0].summary }
            : buildBatchEnvelope(subscriberThreadId, events);

        const dispatchResult = yield* orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: batchCommandId,
            threadId: subscriberThreadId,
            messageId: batchMessageId,
            text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "server",
            envelope,
          })
          .pipe(Effect.result);

        if (Result.isFailure(dispatchResult)) {
          yield* Effect.logWarning("Orchestration event bus wake dispatch failed", {
            subscriberThreadId,
            deliveryCount: deliveryIds.length,
            cause: dispatchResult.failure,
          });
          const rejected = yield* sql`SELECT 1 FROM orchestration_command_receipts
            WHERE command_id = ${batchCommandId} AND status = 'rejected'`;
          // After three rejections an undeliverable result no longer holds the next parent
          // in the hierarchy. Keep retrying it at most once per half hour when idle.
          const increment = rejected.length ? 1 : 0;
          const retryAt = isoFromMillis(
            nowMs + Math.min(30, 2 ** Math.min(5, rejections + 1)) * 60_000,
          );
          yield* sql.withTransaction(
            Effect.forEach(
              deliveryIds,
              (deliveryId) => sql`
                UPDATE orchestration_v2_event_deliveries
                SET status = CASE WHEN dedupe_key LIKE 'child-result:%' THEN 'pending' ELSE 'failed' END,
                    result_rejections = result_rejections + ${increment},
                    available_at = ${retryAt},
                    batch_command_id = ${batchCommandId}
                WHERE delivery_id = ${deliveryId} AND status = 'pending'
              `,
              { discard: true },
            ).pipe(Effect.andThen(finishWaitWakes(deliveryIds, "failed", nowIso))),
          );
          return;
        }

        yield* sql.withTransaction(
          Effect.forEach(
            deliveryIds,
            (deliveryId) => sql`
              UPDATE orchestration_v2_event_deliveries
              SET status = 'dispatched',
                  batch_command_id = ${batchCommandId},
                  dispatched_at = ${nowIso}
              WHERE delivery_id = ${deliveryId} AND status = 'pending'
            `,
            { discard: true },
          ).pipe(Effect.andThen(finishWaitWakes(deliveryIds, "sent", nowIso))),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Orchestration event bus flush failed", {
            subscriberThreadId,
            cause,
          }),
        ),
      ),
    );
  });

  // Schedules or reschedules the debounced wake timer for one subscriber, capped by maxCoalesceWaitMs.
  const scheduleSubscriberFlush = Effect.fnUntraced(function* (
    subscriberThreadId: ThreadId,
    coalesceWindowMs: number,
  ) {
    if (serviceScope === null) return;
    const nowMs = yield* Clock.currentTimeMillis;
    const existing = subscriberTimers.get(subscriberThreadId);

    let batchOpenedAtMs = existing?.batchOpenedAtMs;
    if (batchOpenedAtMs === undefined) {
      const oldestRows = yield* sql<{ readonly min_created_at: string | null }>`
        SELECT MIN(created_at) AS min_created_at
        FROM orchestration_v2_event_deliveries
        WHERE subscriber_thread_id = ${subscriberThreadId}
          AND status = 'pending'
      `.pipe(Effect.orElseSucceed(() => []));
      const minCreated = oldestRows[0]?.min_created_at ?? null;
      batchOpenedAtMs = minCreated === null ? nowMs : parseMillis(minCreated, nowMs);
    }

    const desiredAtMs = nowMs + Math.max(0, coalesceWindowMs);
    const hardCapAtMs = batchOpenedAtMs + config.maxCoalesceWaitMs;
    const dispatchAtMs = Math.min(desiredAtMs, hardCapAtMs);
    const delayMs = Math.max(0, dispatchAtMs - nowMs);

    if (existing !== undefined) {
      subscriberTimers.delete(subscriberThreadId);
      yield* Fiber.interrupt(existing.fiber);
      Deferred.doneUnsafe(existing.settled, Exit.void);
    }

    timerSeq += 1;
    const generation = timerSeq;
    const settled = Deferred.makeUnsafe<void>();
    const fiber = yield* Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const current = subscriberTimers.get(subscriberThreadId);
          if (current?.generation !== generation) return;
          subscriberTimers.delete(subscriberThreadId);
          inFlightDispatches += 1;
          yield* flushSubscriber(subscriberThreadId).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                inFlightDispatches -= 1;
                notifyIdleWaiters();
              }),
            ),
          );
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          Deferred.doneUnsafe(settled, Exit.void);
        }),
      ),
      Effect.forkIn(serviceScope, { startImmediately: true }),
    );
    subscriberTimers.set(subscriberThreadId, {
      generation,
      fiber,
      batchOpenedAtMs,
      dispatchAtMs,
      settled,
    });
  });

  // Checks if local delegate_task completion, question reactor, or provider-native runtime already wakes this parent.
  const isAlreadyHandledByDelegateTask = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    sourceThread: OrchestrationV2AppThread,
    event: OrchestrationBusEvent,
  ) {
    if (isProviderNativeSubagentThread(sourceThread)) return true;
    if (sourceThread.lineage.relationshipToParent !== "subagent") return false;
    const parentRecords = yield* projections
      .getThreadRecords(parentThreadId, ["subagents"])
      .pipe(Effect.option);
    if (Option.isNone(parentRecords)) return false;

    const appOwnedTask = parentRecords.value.subagents.find(
      (task) => task.origin === "app_owned" && task.childThreadId === sourceThread.id,
    );
    if (appOwnedTask === undefined) return false;

    if (event.type === "thread.settled" || event.type === "thread.failed") {
      return appOwnedTask.completionDelivery?.state !== "disposed";
    }
    if (event.type === "thread.blocked" && event.requestKind === "user_input") {
      return true;
    }
    return false;
  });

  const isBroadcastEcho = Effect.fnUntraced(function* (
    source: ThreadId,
    event: OrchestrationBusEvent,
  ) {
    if (event.type !== "thread.settled" && event.type !== "thread.failed") return false;
    // A thread settlement normally has no run ID. Only a run already started at settlement
    // can own it, even if a later run is queued or the bus is catching up after a restart.
    const runId =
      event.runId ??
      (yield* sql<{ run_id: string }>`
      SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id=${source} AND status <> 'queued'
        AND json_extract(payload_json, '$.startedAt') <= ${event.occurredAt}
      ORDER BY ordinal DESC LIMIT 1
    `)[0]?.run_id;
    if (runId === undefined) return false;
    // A run can finish before sendToThread returns. The opening message distinguishes
    // a pending broadcast that started this run from a steer on an existing run.
    const rows = yield* sql`
      SELECT 1 FROM orchestration_v2_hierarchy_broadcast_recipients r
      JOIN orchestration_v2_hierarchy_broadcasts b ON b.broadcast_id=r.broadcast_id
      WHERE r.recipient_thread_id=${source}
        AND b.delivery='queue_next_turn'
        AND ((r.outcome IN ('started','queued') AND r.run_id=${runId})
          OR (r.outcome='pending' AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs run
            WHERE run.thread_id=${source} AND run.run_id=${runId}
              AND json_extract(run.payload_json,'$.userMessageId')=r.command_id
          )))
      LIMIT 1`;
    return rows.length > 0;
  });

  // Enqueues all translated events for a single sequence (plus cursor update) in one SQLite transaction.
  const enqueueEventDeliveries = Effect.fnUntraced(function* (
    items: ReadonlyArray<TranslatedBusEvent>,
    eventSequence: number | null,
    drainChecks: ReadonlyArray<DrainCheck> = [],
    results: Effect.Success<ReturnType<typeof parentRunNotice.readyResults>> = [],
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = isoFromMillis(nowMs);

    const activeSubs = !items.some((item) => !item.repeat)
      ? []
      : yield* sql<SubscriptionRow>`
      SELECT *
      FROM orchestration_v2_event_subscriptions
      WHERE status = 'active'
    `;

    const expiredSubIds: Array<string> = [];
    const liveSubs: Array<EventSubscriptionRecord> = [];
    for (const row of activeSubs) {
      if (row.expires_at !== null && row.expires_at <= nowIso) {
        expiredSubIds.push(row.subscription_id);
        continue;
      }
      liveSubs.push(toSubscriptionRecord(row));
    }

    interface PlannedDelivery {
      readonly deliveryId: string;
      readonly dedupeKey: string;
      readonly subscriptionId: string | null;
      readonly subscriberThreadId: ThreadId;
      readonly sourceThreadId: ThreadId | null;
      readonly eventType: OrchestrationBusEventType;
      readonly busEventId: string;
      readonly payloadJson: string;
      readonly status: "pending" | "suppressed";
      readonly suppressionReason: EventDeliverySuppressionReason | null;
      readonly chainDepth: number;
      readonly coalesceWindowMs: number;
      readonly availableAt: string;
    }

    const planned: Array<PlannedDelivery> = [];
    const oneShotFiredSubIds = new Set<string>();
    // Each wait resolves in the same transaction that reserves its wake, if it has one.
    const waitResolutions: Array<{
      readonly waitId: string;
      readonly targetThreadId: ThreadId;
      readonly summary: string;
      readonly busEventId: string;
      readonly wake: PlannedDelivery | null;
    }> = [];

    // A wait wake carries its own event, and commits only if its wait is still open.
    const planWaitWake = Effect.fnUntraced(function* (
      waitWake: Extract<OrchestrationBusEvent, { readonly type: "wait.resolved" }>,
      sourceThreadId: ThreadId,
    ) {
      const subscriberThreadId = waitWake.subscriberThreadId ?? sourceThreadId;
      const chainDepth = yield* computeChainDepth(sourceThreadId);
      let status: "pending" | "suppressed" = "pending";
      let suppressionReason: EventDeliverySuppressionReason | null = null;
      if (yield* isBroadcastEcho(sourceThreadId, waitWake)) {
        status = "suppressed";
        suppressionReason = "broadcast_echo";
      } else if (yield* exceedsPingPongThreshold(sourceThreadId, subscriberThreadId, nowMs)) {
        status = "suppressed";
        suppressionReason = "ping_pong_loop";
      } else if (chainDepth > config.maxChainDepth) {
        status = "suppressed";
        suppressionReason = "max_chain_depth";
      }
      const dedupeKey = `wait-wake:${waitWake.waitId}`;
      const delivery: PlannedDelivery = {
        deliveryId: `dlv_${canonicalJsonDigest({ dedupeKey })}`,
        dedupeKey,
        subscriptionId: null,
        subscriberThreadId,
        sourceThreadId,
        eventType: waitWake.type,
        busEventId: waitWake.busEventId,
        payloadJson: encodeBusEventJson(waitWake),
        status,
        suppressionReason,
        chainDepth,
        coalesceWindowMs: config.coalesceWindowMs,
        availableAt: isoFromMillis(nowMs + Math.max(0, config.coalesceWindowMs)),
      };
      return delivery;
    });

    /**
     * Plans the resolution of each open wait on a drained target. The trigger is a run end, a
     * background drain or a restart. An owner that this trigger already wakes gets no second wake.
     */
    const planDrainedWaits = Effect.fnUntraced(function* (check: DrainCheck) {
      const waits = yield* parentRunNotice.drainedThreadWaits(check.threadId, check.waitsCreatedBy);
      const owner = waits.length ? yield* parentRunNotice.resultOwner(check.threadId) : undefined;
      for (const wait of waits) {
        if (owner?.pending && owner.parent === wait.ownerThreadId) {
          if (wait.createdAt <= owner.ended) continue;
          // Only an actual drain after the end can include a later wait in the result.
          const deferred = yield* sql`
            UPDATE orchestration_v2_child_results
            SET wait_through = MAX(COALESCE(wait_through, ended_at), ${check.waitsCreatedBy})
            WHERE child_id = ${check.threadId} AND pending = 1 AND parent_id = ${owner.parent}
              AND ended_at = ${owner.ended} RETURNING child_id
          `;
          if (deferred.length) continue;
        }
        const wake = wait.wakeOnResolve
          ? yield* planWaitWake(
              {
                type: "wait.resolved",
                busEventId: `${check.busEventId}:wait:${wait.waitId}`,
                occurredAt: check.occurredAt,
                ...(check.projectId === undefined ? {} : { projectId: check.projectId }),
                sourceThreadId: check.threadId,
                subscriberThreadId: wait.ownerThreadId,
                waitId: wait.waitId,
                resolution: "resolved",
                summary: check.summary,
              },
              check.threadId,
            )
          : null;
        waitResolutions.push({
          waitId: wait.waitId,
          targetThreadId: check.threadId,
          summary: check.summary,
          busEventId: check.busEventId,
          wake,
        });
      }
    });

    for (const translated of items) {
      const { event, dedupeKey: eventDedupeKey } = translated;
      const sourceThreadId = eventSourceThreadId(event);
      const resultOwner =
        eventSequence !== null &&
        sourceThreadId !== null &&
        (event.type === "thread.run_completed" ||
          event.type === "thread.failed" ||
          event.type === "thread.settled")
          ? (yield* parentRunNotice.resultOwner(sourceThreadId))?.parent
          : undefined;
      const matchedSubs: Array<EventSubscriptionRecord> = [];
      const matchedSubscriberIds = new Set<ThreadId>();

      const prKeyForDedupe = eventPrKey(event);
      const settledByThreadId =
        event.type === "thread.settled" ? event.settledByThreadId : undefined;
      for (const sub of translated.repeat ? [] : liveSubs) {
        if (oneShotFiredSubIds.has(sub.subscriptionId)) continue;
        if (!sub.eventTypes.includes(event.type)) continue;
        if (sub.sourceThreadId !== null && sub.sourceThreadId !== sourceThreadId) continue;
        if (sub.sourceProjectId !== null && sub.sourceProjectId !== event.projectId) continue;
        if (settledByThreadId !== undefined && sub.subscriberThreadId === settledByThreadId) {
          continue;
        }
        if (
          event.type === "wait.resolved" &&
          event.subscriberThreadId !== undefined &&
          sub.subscriberThreadId !== event.subscriberThreadId
        ) {
          continue;
        }
        if (
          sub.subscriberThreadId === resultOwner &&
          sub.oneShot &&
          sub.createdBy === `notify_on_completion:${resultOwner}`
        ) {
          oneShotFiredSubIds.add(sub.subscriptionId);
          continue;
        }
        if (event.type !== "wait.resolved" && sub.subscriberThreadId === sourceThreadId) {
          continue;
        }
        // Skip bus wake delivery if the subscriber already holds an active PR watch on the same PR.
        // PullRequestWatchReactor wakes watching threads directly, but only for these event types.
        if (prKeyForDedupe !== null && DIRECT_WATCH_WAKE_EVENT_TYPES.has(event.type)) {
          const subscriberThreads = yield* projections
            .getThreadsWithPullRequests(sub.subscriberThreadId)
            .pipe(Effect.orElseSucceed(() => []));
          const alreadyWatchingPr = subscriberThreads.some((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? []).some(
              (link) => link.watch !== undefined && threadPullRequestKeyOf(link) === prKeyForDedupe,
            ),
          );
          if (alreadyWatchingPr) continue;
        }
        matchedSubs.push(sub);
        matchedSubscriberIds.add(sub.subscriberThreadId);
      }

      // Check hierarchy parent auto-callback when not already targeted by an explicit subscription.
      let hierarchyParentId: ThreadId | null = null;
      if (
        !translated.repeat &&
        !translated.parentKnows &&
        AUTO_HIERARCHY_EVENT_TYPES.has(event.type) &&
        sourceThreadId !== null
      ) {
        const sourceThreadOption = yield* projections.getThread(sourceThreadId).pipe(Effect.option);
        if (Option.isSome(sourceThreadOption)) {
          const candidateParent = resolveParentThreadId(sourceThreadOption.value);
          if (
            candidateParent !== null &&
            candidateParent !== sourceThreadId &&
            candidateParent !== resultOwner &&
            candidateParent !== settledByThreadId &&
            !matchedSubscriberIds.has(candidateParent)
          ) {
            const parentOption = yield* projections.getThread(candidateParent).pipe(Effect.option);
            if (
              Option.isSome(parentOption) &&
              parentOption.value.archivedAt === null &&
              parentOption.value.deletedAt === null &&
              (event.type !== "thread.settled" || parentOption.value.settledOverride !== "settled")
            ) {
              const handledByDelegateTask = yield* isAlreadyHandledByDelegateTask(
                candidateParent,
                sourceThreadOption.value,
                event,
              );
              if (!handledByDelegateTask) {
                hierarchyParentId = candidateParent;
              }
            }
          }
        }
      }

      const payloadJson = encodeBusEventJson(event);
      const refusal =
        event.type === "thread.failed"
          ? yield* parentRunNotice
              .refusedSend(event.sourceThreadId, event.runId)
              .pipe(Effect.orElseSucceed(() => undefined))
          : undefined;

      const planTarget = Effect.fnUntraced(function* (target: {
        readonly subscriptionId: string | null;
        readonly subscriberThreadId: ThreadId;
        readonly dedupeKey: string;
        readonly coalesceWindowMs: number;
        readonly oneShot: boolean;
      }) {
        const chainDepth = yield* computeChainDepth(sourceThreadId);
        let status: "pending" | "suppressed" = "pending";
        let suppressionReason: EventDeliverySuppressionReason | null = null;

        // Explicit subscriptions are independent of automatic parent callbacks.
        const echo =
          target.subscriptionId === null &&
          sourceThreadId !== null &&
          (yield* isBroadcastEcho(sourceThreadId, event));
        if (echo) {
          status = "suppressed";
          suppressionReason = "broadcast_echo";
        } else if (
          yield* exceedsPingPongThreshold(sourceThreadId, target.subscriberThreadId, nowMs)
        ) {
          status = "suppressed";
          suppressionReason = "ping_pong_loop";
        } else if (chainDepth > config.maxChainDepth) {
          status = "suppressed";
          suppressionReason = "max_chain_depth";
        }

        const deliveryId = `dlv_${canonicalJsonDigest({ dedupeKey: target.dedupeKey })}`;
        const availableAt = isoFromMillis(nowMs + Math.max(0, target.coalesceWindowMs));
        planned.push({
          deliveryId,
          dedupeKey: target.dedupeKey,
          subscriptionId: target.subscriptionId,
          subscriberThreadId: target.subscriberThreadId,
          sourceThreadId,
          eventType: event.type,
          busEventId: event.busEventId,
          payloadJson:
            event.type === "thread.failed" && refusal?.sender === target.subscriberThreadId
              ? encodeBusEventJson({ ...event, reason: refusal.reason })
              : payloadJson,
          status,
          suppressionReason,
          chainDepth,
          coalesceWindowMs: target.coalesceWindowMs,
          availableAt,
        });
        if (target.oneShot && target.subscriptionId !== null) {
          oneShotFiredSubIds.add(target.subscriptionId);
        }
      });

      for (const sub of matchedSubs) {
        yield* planTarget({
          subscriptionId: sub.subscriptionId,
          subscriberThreadId: sub.subscriberThreadId,
          dedupeKey: `sub:${sub.subscriptionId}:${eventDedupeKey}`,
          coalesceWindowMs: sub.coalesceWindowMs,
          oneShot: sub.oneShot,
        });
      }

      if (hierarchyParentId !== null) {
        yield* planTarget({
          subscriptionId: null,
          subscriberThreadId: hierarchyParentId,
          dedupeKey: `hierarchy:${hierarchyParentId}:${eventDedupeKey}`,
          coalesceWindowMs: config.coalesceWindowMs,
          oneShot: false,
        });
      }

      const endedRunId =
        event.type === "thread.run_completed" || event.type === "thread.failed"
          ? event.runId
          : undefined;
      if (endedRunId !== undefined && sourceThreadId !== null) {
        const sourceThread = yield* projections
          .findThread(sourceThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        // A parent that sent this run's work gets one notice for it, unless the child reported to it,
        // or a subscription or the failure callback already reaches it. The key names subscriber,
        // child and run.
        const noticeParents =
          sourceThread === null
            ? []
            : yield* parentRunNotice.noticeParents(sourceThread, endedRunId);
        const recipients = new Set(noticeParents);
        if (refusal !== undefined) recipients.add(refusal.sender);
        for (const recipientId of recipients) {
          if (
            recipientId === resultOwner ||
            (translated.repeat && sourceThread?.hierarchyParentThreadId === recipientId) ||
            matchedSubscriberIds.has(recipientId) ||
            hierarchyParentId === recipientId
          ) {
            continue;
          }
          if (translated.repeat) {
            const prior = yield* sql`
              SELECT 1 FROM orchestration_v2_event_deliveries
              WHERE subscriber_thread_id = ${recipientId} AND source_thread_id = ${sourceThreadId}
                AND event_type IN ('thread.failed', 'thread.run_completed')
                AND json_extract(payload_json, '$.runId') = ${endedRunId}
              LIMIT 1
            `;
            if (prior.length > 0) continue;
          }
          yield* planTarget({
            subscriptionId: null,
            subscriberThreadId: recipientId,
            dedupeKey: `run-notice:${recipientId}:${sourceThreadId}:${endedRunId}`,
            coalesceWindowMs: config.coalesceWindowMs,
            oneShot: false,
          });
        }

        yield* planDrainedWaits({
          threadId: sourceThreadId,
          waitsCreatedBy: event.occurredAt,
          occurredAt: event.occurredAt,
          busEventId: event.busEventId,
          projectId: event.projectId,
          summary: `Thread ${sourceThreadId} has no run, queued work or background work left after run ${endedRunId}.`,
        });
      }
    }
    for (const check of drainChecks) {
      yield* planDrainedWaits(check);
    }

    const toSchedule = new Map<ThreadId, number>();
    let waitsResolved = false;

    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const expiredId of expiredSubIds) {
          yield* sql`
            UPDATE orchestration_v2_event_subscriptions
            SET status = 'expired', updated_at = ${nowIso}
            WHERE subscription_id = ${expiredId} AND status = 'active'
          `;
        }
        const wokenOwners = new Set<string>();
        const insert = Effect.fnUntraced(function* (item: PlannedDelivery) {
          const inserted = yield* sql`
            INSERT OR IGNORE INTO orchestration_v2_event_deliveries (
              delivery_id,
              dedupe_key,
              subscription_id,
              subscriber_thread_id,
              source_thread_id,
              event_type,
              bus_event_id,
              event_sequence,
              payload_json,
              status,
              batch_command_id,
              suppression_reason,
              chain_depth,
              available_at,
              created_at,
              dispatched_at
            )
            VALUES (
              ${item.deliveryId},
              ${item.dedupeKey},
              ${item.subscriptionId},
              ${item.subscriberThreadId},
              ${item.sourceThreadId},
              ${item.eventType},
              ${item.busEventId},
              ${eventSequence},
              ${item.payloadJson},
              ${item.status},
              NULL,
              ${item.suppressionReason},
              ${item.chainDepth},
              ${item.availableAt},
              ${nowIso},
              NULL
            )
            RETURNING delivery_id
          `;
          return inserted.length > 0;
        });
        const schedule = (item: PlannedDelivery) => {
          if (item.status === "pending") {
            const currentWindow = toSchedule.get(item.subscriberThreadId);
            toSchedule.set(
              item.subscriberThreadId,
              currentWindow === undefined
                ? item.coalesceWindowMs
                : Math.min(currentWindow, item.coalesceWindowMs),
            );
          }
        };
        for (const { parent, event: result, silent, reported, interim, progress } of results) {
          const child = result.sourceThreadId;
          // Claim and reserve together. A new run or a worker wake wins over an earlier drain read.
          const [claimed] = yield* sql<{
            through: string;
            acknowledged: number;
            progress: string | null;
          }>`
            UPDATE orchestration_v2_child_results SET pending = ${interim ? 1 : 0},
              progress_run_id = CASE WHEN ${progress ? 1 : 0} THEN run_id ELSE progress_run_id END
            WHERE child_id = ${child} AND parent_id = ${parent} AND run_id = ${result.runId}
              AND pending = 1 AND ended_at = ${result.occurredAt}
              AND NOT ${ParentRunNotice.targetHasRunWork(sql, child)}
              AND NOT EXISTS (SELECT 1 FROM orchestration_v2_event_deliveries
                WHERE subscriber_thread_id = ${child} AND status = 'pending' AND result_rejections < 3)
            RETURNING COALESCE(wait_through, ended_at) AS through, acknowledged, progress_run_id AS progress
          `;
          if (!claimed) continue;
          const prior = yield* sql<{ id: string }>`
            SELECT bus_event_id AS id FROM orchestration_v2_event_deliveries
            WHERE source_thread_id = ${child} AND subscriber_thread_id = ${parent}
              AND event_type IN ('thread.run_completed','thread.failed')
              AND (bus_event_id NOT LIKE 'quota:%' OR bus_event_id = ${result.busEventId})
              AND status IN ('pending','dispatched') AND json_extract(payload_json,'$.runId') = ${result.runId}
          `;
          // What the parent heard during work covers only progress. A silent turn
          // cannot pay off the final notice, but a new answer can.
          const replyId = `reply:${result.runId}`;
          const idle =
            !interim && claimed.progress !== null && (claimed.progress === result.runId || silent);
          const event = idle ? { ...result, busEventId: `rest:${result.runId}` } : result;
          const resolved = interim
            ? []
            : yield* sql<{ wake: number }>`
            UPDATE coordinator_wait_items SET status = 'resolved', wake_status = 'skipped',
              resolved_by_event_id = ${event.busEventId}, updated_at = ${nowIso}, resolved_at = ${nowIso}
            WHERE thread_id = ${parent} AND kind = 'thread' AND status = 'open'
              AND COALESCE(target_thread_id, target_key) = ${child} AND created_at <= ${idle ? nowIso : claimed.through}
            RETURNING wake_on_resolve AS wake
          `;
          waitsResolved ||= resolved.length > 0;
          // An explicit wait overrides a quiet send. A direct report already woke the parent.
          const requested = resolved.some((wait) => wait.wake === 1);
          if (claimed.acknowledged || (!idle && (reported || (silent && !requested)))) continue;
          if (prior.some((row) => interim || row.id !== replyId)) continue;
          const dedupeKey = `child-result:${parent}:${child}:${event.busEventId}`;
          planned.push({
            deliveryId: `dlv_${canonicalJsonDigest({ dedupeKey })}`,
            dedupeKey,
            subscriptionId: null,
            subscriberThreadId: parent,
            sourceThreadId: child,
            eventType: event.type,
            busEventId: event.busEventId,
            payloadJson: encodeBusEventJson(event),
            status: "pending",
            suppressionReason: null,
            chainDepth: 1,
            coalesceWindowMs: config.coalesceWindowMs,
            availableAt: isoFromMillis(nowMs + config.coalesceWindowMs),
          });
        }
        for (const item of planned) {
          if (!(yield* insert(item))) continue;
          schedule(item);
          if (item.status === "pending")
            wokenOwners.add(`${item.subscriberThreadId}:${item.busEventId}`);
        }
        for (const resolution of waitResolutions) {
          const wake = resolution.wake;
          const ownerKey = `${wake?.subscriberThreadId}:${resolution.busEventId}`;
          const kept = wake !== null && !wokenOwners.has(ownerKey) && (yield* insert(wake));
          const sendsWake = kept && wake.status === "pending";
          const resolved = yield* sql`
            UPDATE coordinator_wait_items
            SET status = 'resolved',
              resolution_summary = COALESCE(resolution_summary, ${resolution.summary}),
              resolved_by_event_id = ${resolution.busEventId},
              wake_status = ${sendsWake ? "pending" : "skipped"},
              wake_error = NULL,
              updated_at = ${nowIso},
              resolved_at = ${nowIso}
            WHERE item_id = ${resolution.waitId} AND status = 'open'
              AND NOT ${ParentRunNotice.targetHasRunWork(sql, resolution.targetThreadId)}
            RETURNING item_id
          `;
          if (resolved.length === 0) {
            // The owner answered or new work arrived after the drain read.
            if (kept)
              yield* sql`DELETE FROM orchestration_v2_event_deliveries WHERE delivery_id = ${wake.deliveryId}`;
            continue;
          }
          waitsResolved = true;
          if (sendsWake) {
            wokenOwners.add(ownerKey);
            schedule(wake);
          }
        }
        for (const subId of oneShotFiredSubIds) {
          yield* sql`
            UPDATE orchestration_v2_event_subscriptions
            SET status = 'fired', updated_at = ${nowIso}
            WHERE subscription_id = ${subId} AND status = 'active'
          `;
        }
        if (eventSequence !== null) {
          yield* sql`
            INSERT INTO orchestration_v2_projection_metadata (
              projection_name,
              schema_version,
              last_sequence,
              updated_at
            )
            VALUES (
              ${BUS_PROJECTION_NAME},
              ${BUS_PROJECTION_SCHEMA_VERSION},
              ${eventSequence},
              ${nowIso}
            )
            ON CONFLICT(projection_name) DO UPDATE SET
              last_sequence = MAX(orchestration_v2_projection_metadata.last_sequence, excluded.last_sequence),
              updated_at = excluded.updated_at
          `;
        }
      }),
    );

    if (waitsResolved && Option.isSome(coordinatorQueue)) {
      yield* coordinatorQueue.value.notifyWaitsChanged;
    }
    for (const [subscriberThreadId, windowMs] of toSchedule) {
      yield* scheduleSubscriberFlush(subscriberThreadId, windowMs);
    }
  });

  // Translates one stored domain event into zero or more typed OrchestrationBusEvents.
  const translateStoredEvent = (
    stored: OrchestrationV2StoredEvent,
    projectId: ProjectId | undefined,
  ): ReadonlyArray<TranslatedBusEvent> => {
    const { event, sequence } = stored;
    const occurredAt = IsoDateTime.make(DateTime.formatIso(event.occurredAt));

    switch (event.type) {
      case "thread.settled": {
        if (event.payload.settledOverride !== "settled" || event.payload.settledAt === null) {
          return [];
        }
        const settledAt = IsoDateTime.make(DateTime.formatIso(event.payload.settledAt));
        const busEvent: OrchestrationBusEvent = {
          type: "thread.settled",
          busEventId: `seq:${sequence}:settled`,
          occurredAt,
          projectId: event.payload.projectId,
          sourceThreadId: event.threadId,
          ...(event.runId === undefined ? {} : { runId: event.runId }),
          ...(event.settledByThreadId === undefined
            ? {}
            : { settledByThreadId: event.settledByThreadId }),
          title: event.payload.title,
          settledAt,
        };
        const parentKnows =
          resolveParentThreadId(event.payload) === (event.settledByThreadId ?? null);
        return [{ event: busEvent, dedupeKey: `${event.threadId}:${settledAt}`, parentKnows }];
      }

      case "runtime-request.updated": {
        if (event.payload.status !== "pending") return [];
        const busEvent: OrchestrationBusEvent = {
          type: "thread.blocked",
          busEventId: `seq:${sequence}:blocked:${event.payload.id}`,
          occurredAt,
          ...(projectId === undefined ? {} : { projectId }),
          sourceThreadId: event.threadId,
          requestId: event.payload.id,
          requestKind: event.payload.kind,
        };
        return [{ event: busEvent, dedupeKey: `${event.threadId}:${event.payload.id}` }];
      }

      case "turn-item.updated": {
        const item = event.payload;
        if (
          item.type === "secret_request" &&
          item.status === "waiting" &&
          item.secretStatus === "pending"
        ) {
          const busEvent: OrchestrationBusEvent = {
            type: "thread.blocked",
            busEventId: `seq:${sequence}:blocked:${item.id}`,
            occurredAt,
            ...(projectId === undefined ? {} : { projectId }),
            sourceThreadId: event.threadId,
            requestId: item.id,
            requestKind: "secret_request",
            summary: item.label,
          };
          return [{ event: busEvent, dedupeKey: `${event.threadId}:${item.id}` }];
        }
        if (
          item.type === "link_request" &&
          item.status === "waiting" &&
          item.linkStatus === "pending"
        ) {
          const busEvent: OrchestrationBusEvent = {
            type: "thread.blocked",
            busEventId: `seq:${sequence}:blocked:${item.id}`,
            occurredAt,
            ...(projectId === undefined ? {} : { projectId }),
            sourceThreadId: event.threadId,
            requestId: item.id,
            requestKind: "link_request",
            summary: item.reason,
          };
          return [{ event: busEvent, dedupeKey: `${event.threadId}:${item.id}` }];
        }
        return [];
      }

      case "run.updated": {
        if (event.payload.completedAt === null) {
          return [];
        }
        if (event.payload.status === "failed") {
          const busEvent: OrchestrationBusEvent = {
            type: "thread.failed",
            busEventId: `seq:${sequence}:failed:${event.payload.id}`,
            occurredAt,
            ...(projectId === undefined ? {} : { projectId }),
            sourceThreadId: event.threadId,
            runId: event.payload.id,
          };
          return [
            { event: busEvent, dedupeKey: `thread.failed:${event.threadId}:${event.payload.id}` },
          ];
        }
        if (
          event.payload.status === "completed" ||
          event.payload.status === "interrupted" ||
          event.payload.status === "cancelled"
        ) {
          const busEvent: OrchestrationBusEvent = {
            type: "thread.run_completed",
            busEventId: `seq:${sequence}:run-completed:${event.payload.id}`,
            occurredAt,
            ...(projectId === undefined ? {} : { projectId }),
            sourceThreadId: event.threadId,
            runId: event.payload.id,
            status: event.payload.status,
          };
          return [
            {
              event: busEvent,
              dedupeKey: `thread.run_completed:${event.threadId}:${event.payload.id}`,
            },
          ];
        }
        return [];
      }

      case "thread.pull-request-synced": {
        const links = visibleThreadPullRequests(event.payload.pullRequests ?? []);
        const results: Array<TranslatedBusEvent> = [];
        for (const link of links) {
          if (link.source !== "created") continue;
          const prKey = threadPullRequestKeyOf(link);
          const busEvent: OrchestrationBusEvent = {
            type: "thread.pr_opened",
            busEventId: `seq:${sequence}:pr-opened:${prKey}`,
            occurredAt,
            projectId: event.payload.projectId,
            sourceThreadId: event.threadId,
            prKey,
            number: link.number,
            url: link.url,
            repository: link.repository,
          };
          results.push({ event: busEvent, dedupeKey: `${event.threadId}:${prKey}` });
        }
        return results;
      }

      case "thread.pull-request-link-updated": {
        const link: ThreadPullRequestLink = event.payload;
        const prKey = threadPullRequestKeyOf(link);
        const stateKey = `${event.threadId}:${prKey}`;
        const checksState = link.snapshot?.checksState ?? null;
        // Watched PRs emit rich typed bus events directly from PullRequestWatchReactor. The
        // state they saw is still recorded, so the snapshot after the watch ends is not news.
        if (link.watch !== undefined) {
          const observed = watchedChecksState(link.watch) ?? checksState;
          if (observed !== null) {
            lastPrChecksStateByKey.set(stateKey, {
              state: observed,
              headSha: link.watch.headSha ?? link.snapshot?.headSha ?? null,
            });
          }
          return [];
        }
        if (checksState === null) return [];
        const headSha = link.snapshot?.headSha ?? link.endedWatch?.headSha ?? null;
        const previous = lastPrChecksStateByKey.get(stateKey);
        lastPrChecksStateByKey.set(stateKey, { state: checksState, headSha });
        // An unknown head on either side keeps the old state-only comparison.
        if (
          previous?.state === checksState &&
          (previous.headSha === null || headSha === null || previous.headSha === headSha)
        ) {
          return [];
        }

        // The ended watch already sent this result for this head, even across a restart.
        const ended = link.endedWatch;
        if (
          ended !== undefined &&
          (headSha === null || headSha === ended.headSha) &&
          watchedChecksState(ended) === checksState
        ) {
          return [];
        }
        const shaKey = headSha ?? link.snapshot?.headBranch ?? "unknown";
        if (checksState === "passing") {
          const busEvent: OrchestrationBusEvent = {
            type: "pr.checks_passed",
            busEventId: `seq:${sequence}:pr-checks-passed:${prKey}:${shaKey}`,
            occurredAt,
            ...(projectId === undefined ? {} : { projectId }),
            sourceThreadId: event.threadId,
            prKey,
            number: link.number,
            url: link.url,
            headSha,
          };
          return [
            {
              event: busEvent,
              dedupeKey: `pr-checks:${event.threadId}:${prKey}:${shaKey}:passed`,
            },
          ];
        }
        if (checksState === "failing") {
          const busEvent: OrchestrationBusEvent = {
            type: "pr.checks_failed",
            busEventId: `seq:${sequence}:pr-checks-failed:${prKey}:${shaKey}`,
            occurredAt,
            ...(projectId === undefined ? {} : { projectId }),
            sourceThreadId: event.threadId,
            prKey,
            number: link.number,
            url: link.url,
            headSha,
            failedChecks: [],
          };
          return [
            {
              event: busEvent,
              dedupeKey: `pr-checks:${event.threadId}:${prKey}:${shaKey}:failed`,
            },
          ];
        }
        return [];
      }

      default:
        return [];
    }
  };

  // Processes each stored orchestration event sequentially along the EventSink stream.
  const handleStoredEvent = Effect.fnUntraced(function* (
    stored: OrchestrationV2StoredEvent,
    track: ReturnType<typeof makeForegroundWorkTracker> | undefined,
  ) {
    const foreground = track?.(stored.event) ?? false;
    const { event, sequence } = stored;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = isoFromMillis(nowMs);

    if (event.type === "message.updated") {
      const envelope = resolveMessageEnvelope(event.payload);
      if (envelope.origin === "human") {
        const messageIso = DateTime.formatIso(event.payload.createdAt);
        const existing = humanResetAtByThread.get(event.threadId) ?? null;
        humanResetAtByThread.set(event.threadId, maxIso(existing, messageIso) ?? messageIso);
      }
    }

    if (event.type === "thread.deleted" || event.type === "thread.archived") {
      const pendingTimer = subscriberTimers.get(event.threadId);
      if (pendingTimer !== undefined) {
        subscriberTimers.delete(event.threadId);
        yield* Fiber.interrupt(pendingTimer.fiber);
        Deferred.doneUnsafe(pendingTimer.settled, Exit.void);
      }
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE orchestration_v2_event_subscriptions
            SET status = 'cancelled', updated_at = ${nowIso}
            WHERE status = 'active'
              AND (subscriber_thread_id = ${event.threadId} OR source_thread_id = ${event.threadId})
          `;
          const skipped = yield* sql<{ delivery_id: string }>`
            UPDATE orchestration_v2_event_deliveries
            SET status = 'suppressed',
                suppression_reason = 'subscriber_unavailable'
            WHERE status = 'pending'
              AND subscriber_thread_id = ${event.threadId}
            RETURNING delivery_id
          `;
          if (skipped.length)
            yield* finishWaitWakes(
              skipped.map((row) => row.delivery_id),
              "skipped",
              nowIso,
            );
          yield* sql`
            INSERT INTO orchestration_v2_projection_metadata (
              projection_name,
              schema_version,
              last_sequence,
              updated_at
            )
            VALUES (
              ${BUS_PROJECTION_NAME},
              ${BUS_PROJECTION_SCHEMA_VERSION},
              ${sequence},
              ${nowIso}
            )
            ON CONFLICT(projection_name) DO UPDATE SET
              last_sequence = MAX(orchestration_v2_projection_metadata.last_sequence, excluded.last_sequence),
              updated_at = excluded.updated_at
          `;
        }),
      );
      lastProcessedSequence = Math.max(lastProcessedSequence, sequence);
      notifySequenceWaiters(lastProcessedSequence);
      return;
    }

    // Only background items skip the project read. Secret and link requests still need it for thread.blocked.
    const threadOption =
      foreground && ParentRunNotice.storedEventCanEndBackgroundWork(event)
        ? Option.none()
        : yield* projections.getThread(event.threadId).pipe(Effect.option);
    const projectId = Option.isSome(threadOption) ? threadOption.value.projectId : undefined;
    let translated = translateStoredEvent(stored, projectId);
    if (event.type === "run.updated" && event.payload.completedAt !== null) {
      const [previous] = yield* sql<{ completed: string | null }>`
        SELECT json_extract(payload_json, '$.completedAt') AS completed
        FROM orchestration_events
        WHERE aggregate_kind = 'thread' AND stream_id = ${event.threadId}
          AND application_event_version = 2 AND event_type = 'run.updated'
          AND sequence < ${sequence} AND json_extract(payload_json, '$.id') = ${event.payload.id}
        ORDER BY sequence DESC LIMIT 1
      `;
      const repeat =
        previous?.completed != null ||
        DateTime.toEpochMillis(event.payload.completedAt) <
          DateTime.toEpochMillis(event.occurredAt) - Duration.toMillis(RETAINED_EVENT_HISTORY);
      // A queued run ends when its message joins another run. That run then tells how it ended.
      const moved =
        event.payload.status === "cancelled" &&
        event.payload.startedAt === null &&
        (yield* sql`
          SELECT 1 FROM orchestration_v2_projection_messages
          WHERE thread_id = ${event.threadId} AND message_id = ${event.payload.userMessageId}
            AND run_id <> ${event.payload.id}`).length > 0;
      translated = moved ? [] : translated.map((item) => ({ ...item, repeat }));
    }
    // A run end can leave background work that holds the wait. Its drain gets a second check.
    const occurredAt = IsoDateTime.make(DateTime.formatIso(event.occurredAt));
    const drainChecks: ReadonlyArray<DrainCheck> =
      !foreground && ParentRunNotice.storedEventCanEndBackgroundWork(event)
        ? [
            {
              threadId: event.threadId,
              waitsCreatedBy: occurredAt,
              occurredAt,
              busEventId: `seq:${sequence}:drain`,
              projectId,
              summary: `Thread ${event.threadId} has no run, queued work or background work left.`,
            },
          ]
        : [];

    if (translated.length === 0 && drainChecks.length === 0) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name,
          schema_version,
          last_sequence,
          updated_at
        )
        VALUES (
          ${BUS_PROJECTION_NAME},
          ${BUS_PROJECTION_SCHEMA_VERSION},
          ${sequence},
          ${nowIso}
        )
        ON CONFLICT(projection_name) DO UPDATE SET
          last_sequence = MAX(orchestration_v2_projection_metadata.last_sequence, excluded.last_sequence),
          updated_at = excluded.updated_at
      `;
    } else {
      yield* enqueueEventDeliveries(translated, sequence, drainChecks);
      if (
        event.type === "run.updated" &&
        event.payload.completedAt !== null &&
        translated.some((item) => !item.repeat)
      ) {
        const results = yield* parentRunNotice.readyResults(yield* DateTime.now, {
          child: event.threadId,
          runId: event.payload.id,
        });
        if (results.length) yield* enqueueEventDeliveries([], null, [], results);
      }
    }

    lastProcessedSequence = Math.max(lastProcessedSequence, sequence);
    notifySequenceWaiters(lastProcessedSequence);
  });

  const subscribe: OrchestrationEventBus["Service"]["subscribe"] = Effect.fn(
    "OrchestrationEventBus.subscribe",
  )(function* (input) {
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = isoFromMillis(nowMs);
    nextSubscriptionSeq += 1;
    const subscriptionId = `sub_${canonicalJsonDigest({
      subscriberThreadId: input.subscriberThreadId,
      sourceThreadId: input.sourceThreadId ?? null,
      sourceProjectId: input.sourceProjectId ?? null,
      eventTypes: input.eventTypes,
      nowMs,
      seq: nextSubscriptionSeq,
    })}`;
    const oneShot = input.oneShot ?? false;
    const coalesceWindowMs = NonNegativeInt.make(input.coalesceWindowMs ?? config.coalesceWindowMs);
    const createdBy = input.createdBy ?? "agent";
    const sourceThreadId = input.sourceThreadId ?? null;
    const sourceProjectId = input.sourceProjectId ?? null;
    const expiresAt = input.expiresAt ?? null;
    const eventTypesJson = encodeEventTypes(input.eventTypes);

    yield* sql`
      INSERT INTO orchestration_v2_event_subscriptions (
        subscription_id,
        subscriber_thread_id,
        source_thread_id,
        source_project_id,
        event_types_json,
        one_shot,
        coalesce_window_ms,
        status,
        created_by,
        created_at,
        updated_at,
        expires_at
      )
      VALUES (
        ${subscriptionId},
        ${input.subscriberThreadId},
        ${sourceThreadId},
        ${sourceProjectId},
        ${eventTypesJson},
        ${oneShot ? 1 : 0},
        ${coalesceWindowMs},
        'active',
        ${createdBy},
        ${nowIso},
        ${nowIso},
        ${expiresAt}
      )
    `.pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationEventBusError({
            operation: "subscribe",
            cause,
          }),
      ),
    );

    return {
      subscriptionId,
      subscriberThreadId: input.subscriberThreadId,
      sourceThreadId,
      sourceProjectId,
      eventTypes: input.eventTypes,
      oneShot,
      coalesceWindowMs,
      status: "active" as const,
      createdBy,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt,
    };
  });

  const listSubscriptions: OrchestrationEventBus["Service"]["listSubscriptions"] = Effect.fn(
    "OrchestrationEventBus.listSubscriptions",
  )(function* (input) {
    const rows = yield* sql<SubscriptionRow>`
      SELECT *
      FROM orchestration_v2_event_subscriptions
      ORDER BY created_at ASC, subscription_id ASC
    `.pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationEventBusError({
            operation: "list-subscriptions",
            cause,
          }),
      ),
    );
    return rows
      .map(toSubscriptionRecord)
      .filter(
        (sub) =>
          (input?.subscriberThreadId === undefined ||
            sub.subscriberThreadId === input.subscriberThreadId) &&
          (input?.sourceThreadId === undefined || sub.sourceThreadId === input.sourceThreadId) &&
          (input?.sourceProjectId === undefined || sub.sourceProjectId === input.sourceProjectId) &&
          (input?.status === undefined || sub.status === input.status),
      );
  });

  const unsubscribe: OrchestrationEventBus["Service"]["unsubscribe"] = Effect.fn(
    "OrchestrationEventBus.unsubscribe",
  )(function* (input) {
    const nowIso = isoFromMillis(yield* Clock.currentTimeMillis);
    const updated = yield* (
      input.subscriberThreadId === undefined
        ? sql<{ readonly subscription_id: string }>`
            UPDATE orchestration_v2_event_subscriptions
            SET status = 'cancelled', updated_at = ${nowIso}
            WHERE subscription_id = ${input.subscriptionId}
              AND status = 'active'
            RETURNING subscription_id
          `
        : sql<{ readonly subscription_id: string }>`
            UPDATE orchestration_v2_event_subscriptions
            SET status = 'cancelled', updated_at = ${nowIso}
            WHERE subscription_id = ${input.subscriptionId}
              AND subscriber_thread_id = ${input.subscriberThreadId}
              AND status = 'active'
            RETURNING subscription_id
          `
    ).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationEventBusError({
            operation: "unsubscribe",
            cause,
          }),
      ),
    );
    return updated.length > 0;
  });

  const publish: OrchestrationEventBus["Service"]["publish"] = Effect.fn(
    "OrchestrationEventBus.publish",
  )(function* (event) {
    yield* enqueueEventDeliveries(
      [
        {
          event,
          dedupeKey: defaultEventDedupeKey(event),
        },
      ],
      null,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationEventBusError({
            operation: "publish",
            cause,
          }),
      ),
    );
  });

  const resolveDrainedWaitsAtStart = Effect.gen(function* () {
    const targets = yield* parentRunNotice.openWaitTargets();
    if (targets.length === 0) return;
    const occurredAt = isoFromMillis(yield* Clock.currentTimeMillis);
    const checks: Array<DrainCheck> = [];
    for (const target of targets) {
      const thread = yield* projections
        .findThread(target.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      checks.push({
        threadId: target.threadId,
        waitsCreatedBy: target.workEndedAt,
        occurredAt,
        busEventId: `start:${target.threadId}:${target.workEndedAt}:drain`,
        projectId: thread?.projectId,
        summary: `Thread ${target.threadId} has no run, queued work or background work left.`,
      });
    }
    yield* enqueueEventDeliveries([], null, checks);
  });

  const start: OrchestrationEventBus["Service"]["start"] = Effect.fn("OrchestrationEventBus.start")(
    function* () {
      const scope = yield* Scope.Scope;
      serviceScope = scope;

      const nowIso = isoFromMillis(yield* Clock.currentTimeMillis);
      const cursorRows = yield* sql<{ readonly last_sequence: number }>`
        SELECT last_sequence
        FROM orchestration_v2_projection_metadata
        WHERE projection_name = ${BUS_PROJECTION_NAME}
      `.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationEventBusError({
              operation: "start",
              cause,
            }),
        ),
      );

      const track = makeForegroundWorkTracker();
      const replayThrough = yield* eventSink
        .latestSequence()
        .pipe(
          Effect.mapError((cause) => new OrchestrationEventBusError({ operation: "start", cause })),
        );
      let afterSequence: number;
      if (cursorRows.length === 0) {
        afterSequence = replayThrough;
        yield* sql`
          INSERT OR IGNORE INTO orchestration_v2_projection_metadata (
            projection_name,
            schema_version,
            last_sequence,
            updated_at
          )
          VALUES (
            ${BUS_PROJECTION_NAME},
            ${BUS_PROJECTION_SCHEMA_VERSION},
            ${afterSequence},
            ${nowIso}
          )
        `.pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationEventBusError({
                operation: "start",
                cause,
              }),
          ),
        );
      } else {
        afterSequence = cursorRows[0]!.last_sequence;
      }

      lastProcessedSequence = afterSequence;
      streamActive = true;

      // Resume any pending SQLite deliveries left over from before a server restart.
      const pendingSubscribers = yield* sql<{
        readonly subscriber_thread_id: string;
        readonly min_available_at: string;
      }>`
        SELECT subscriber_thread_id, MIN(available_at) AS min_available_at
        FROM orchestration_v2_event_deliveries
        WHERE status = 'pending'
        GROUP BY subscriber_thread_id
      `.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationEventBusError({
              operation: "start",
              cause,
            }),
        ),
      );
      const nowMs = yield* Clock.currentTimeMillis;
      for (const row of pendingSubscribers) {
        const availableMs = parseMillis(row.min_available_at, nowMs);
        yield* scheduleSubscriberFlush(
          ThreadId.make(row.subscriber_thread_id),
          Math.max(0, availableMs - nowMs),
        );
      }

      yield* forkParked(
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          // A transient dispatch or projection failure must not strand a reserved result.
          const overdue = yield* sql<{ subscriber: ThreadId }>`
            SELECT DISTINCT subscriber_thread_id AS subscriber FROM orchestration_v2_event_deliveries
            WHERE status = 'pending' AND available_at <= ${DateTime.formatIso(now)}
              AND dedupe_key LIKE 'child-result:%'
          `;
          for (const { subscriber } of overdue) yield* flushSubscriber(subscriber);
          const results = yield* parentRunNotice.readyResults(now);
          if (results.length) yield* enqueueEventDeliveries([], null, [], results);
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Child result check failed", { cause })),
          Effect.repeat(Schedule.spaced(ParentRunNotice.RESULT_QUIET_PERIOD)),
          Effect.asVoid,
        ),
      );

      // The cursor can be past the event that drained a target, so open waits get one check here.
      yield* resolveDrainedWaitsAtStart.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Orchestration event bus failed to check open thread waits", {
            cause,
          }),
        ),
      );

      yield* forkParked(
        Stream.runForEach(eventSink.stream({ afterSequence, bounded: false }), (stored) =>
          handleStoredEvent(stored, stored.sequence > replayThrough ? track : undefined).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Orchestration event bus failed to process domain event", {
                sequence: stored.sequence,
                eventType: stored.event.type,
                cause,
              }),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                lastProcessedSequence = Math.max(lastProcessedSequence, stored.sequence);
                notifySequenceWaiters(lastProcessedSequence);
              }),
            ),
          ),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Orchestration event bus stream terminated", { cause }),
          ),
        ),
      );

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          streamActive = false;
          const activeTimers = Array.from(subscriberTimers.values());
          subscriberTimers.clear();
          for (const timer of activeTimers) {
            yield* Fiber.interrupt(timer.fiber);
            Deferred.doneUnsafe(timer.settled, Exit.void);
          }
          serviceScope = null;
        }),
      );
    },
  );

  const drain: OrchestrationEventBus["Service"]["drain"] = Effect.gen(function* () {
    if (streamActive) {
      const latest = yield* eventSink.latestSequence().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationEventBusError({
              operation: "drain",
              cause,
            }),
        ),
      );
      if (lastProcessedSequence < latest) {
        const deferred = yield* Deferred.make<void>();
        sequenceWaiters.push({ target: latest, deferred });
        if (lastProcessedSequence >= latest) {
          notifySequenceWaiters(lastProcessedSequence);
        }
        yield* Deferred.await(deferred);
      }
    }

    // Await any coalesced timers whose deadline has already passed on the current clock.
    let dueSettled = true;
    while (dueSettled) {
      const nowMs = yield* Clock.currentTimeMillis;
      const dueTimers = Array.from(subscriberTimers.values()).filter(
        (timer) => timer.dispatchAtMs <= nowMs,
      );
      if (dueTimers.length === 0) {
        dueSettled = false;
      } else {
        yield* Effect.forEach(dueTimers, (timer) => Deferred.await(timer.settled), {
          discard: true,
        });
      }
    }

    if (inFlightDispatches > 0) {
      const deferred = yield* Deferred.make<void>();
      idleWaiters.push(deferred);
      if (inFlightDispatches === 0) {
        notifyIdleWaiters();
      }
      yield* Deferred.await(deferred);
    }
  }).pipe(Effect.withSpan("OrchestrationEventBus.drain"));

  return OrchestrationEventBus.of({
    acknowledgeChildRead: parentRunNotice.acknowledgeRead,
    subscribe,
    listSubscriptions,
    unsubscribe,
    publish,
    start,
    drain,
  });
});

export const layer = Layer.effect(OrchestrationEventBus, make);

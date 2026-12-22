import {
  CommandId,
  type CoordinatorNeedsYouItem,
  type MessageId,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import {
  NEEDS_YOU_GATE_TEXT,
  needsYouGateCommandId,
  needsYouGateEnvelope,
  needsYouGateMessageId,
  needsYouGateVerdict,
} from "./NeedsYouGate.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { isAutomaticCompletionRun, queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

// Runs reviewed in this process. The stored command receipt covers a restart.
const MAX_REVIEWED_RUNS = 2_048;

export type CompletedRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "requestedAt" | "startedAt" | "completedAt"
>;

type ThreadRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "status" | "requestedAt" | "startedAt" | "userMessageId"
>;

const epochMs = (value: string | DateTime.Utc): number =>
  typeof value === "string" ? Date.parse(value) : DateTime.toEpochMillis(value);

const hasStarted = (run: ThreadRun): boolean =>
  run.startedAt !== null ||
  (run.status !== "preparing" && run.status !== "queued" && run.status !== "cancelled");

/**
 * Whether the thread moved on from the reviewed run: a later turn started, or a later message
 * arrived after the reply and may answer it. A message queued while the run went is no answer.
 * The steer's own run does not count, so a review after a restart replays its stored receipt.
 */
const movedOn = (
  runs: ReadonlyArray<ThreadRun>,
  reviewed: CompletedRun,
  gateMessageId: MessageId,
): boolean => {
  const repliedAt = reviewed.completedAt === null ? null : epochMs(reviewed.completedAt);
  return runs.some(
    (run) =>
      run.ordinal > reviewed.ordinal &&
      run.userMessageId !== gateMessageId &&
      (hasStarted(run) ||
        (run.status === "queued" && (repliedAt === null || epochMs(run.requestedAt) > repliedAt))),
  );
};

/**
 * Reviews each completed run of an Owner or Orch thread and, when its reply asks the user in plain
 * text with no Needs You card, sends the thread one system message that asks for the card.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;
  const queue = yield* CoordinatorQueueService.CoordinatorQueueService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const reviewed = new Set<RunId>();

  const markReviewed = (runId: RunId): boolean => {
    if (reviewed.has(runId)) return false;
    reviewed.add(runId);
    for (const oldest of reviewed) {
      if (reviewed.size <= MAX_REVIEWED_RUNS) break;
      reviewed.delete(oldest);
    }
    return true;
  };

  /**
   * Whether the thread filed or changed a Needs You card while the run went. Only a card that is
   * still open counts: a person who dismisses or answers a card closes it, and that is no card
   * from the run. A deduplicated add that changes nothing leaves no trace here, so the steer text
   * lets the thread answer that an open card already holds the ask.
   */
  const touchedNeedsYou = Effect.fn("NeedsYouGateService.touchedNeedsYou")(function* (
    threadId: ThreadId,
    run: CompletedRun,
  ) {
    const fromMs = DateTime.toEpochMillis(run.startedAt ?? run.requestedAt);
    const toMs =
      run.completedAt === null
        ? DateTime.toEpochMillis(yield* DateTime.now)
        : DateTime.toEpochMillis(run.completedAt);
    const items: ReadonlyArray<
      Pick<CoordinatorNeedsYouItem, "status" | "createdAt" | "updatedAt">
    > = yield* queue.listNeedsYou({ threadId });
    return items.some(
      (item) =>
        item.status === "open" &&
        [item.createdAt, item.updatedAt].some((at) => {
          const ms = epochMs(at);
          return ms >= fromMs && ms <= toMs;
        }),
    );
  });

  // Every queued or live run and the run that ended last: no count of quiet runs hides a turn.
  const readRuns = (threadId: ThreadId) =>
    projections
      .getThreadRecords(threadId, ["runs"], {
        runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
        includeLatestExecutedRun: true,
      })
      .pipe(Effect.map((records) => records.runs));

  /**
   * Keeps the queued steer next after the reviewed run. A turn that started between the check
   * and the send, or a message sent after the reply, cancels the steer: its "last reply" would
   * name the wrong reply. A message queued during the run waits behind the steer.
   */
  const placeSteer = Effect.fn("NeedsYouGateService.placeSteer")(function* (
    threadId: ThreadId,
    run: CompletedRun,
    gateRunId: RunId,
  ) {
    const runs = yield* readRuns(threadId);
    const gate = runs.find((candidate) => candidate.id === gateRunId);
    if (gate === undefined || gate.status !== "queued") return "steered" as const;
    const cancel = orchestrator
      .dispatch({
        type: "queued-run.cancel",
        commandId: CommandId.make(`server:needs-you-gate:cancel:${threadId}:${run.id}`),
        threadId,
        runId: gateRunId,
      })
      .pipe(Effect.as("moved on" as const));
    if (movedOn(runs, run, gate.userMessageId)) return yield* cancel;
    const queued = runs.filter((candidate) => candidate.status === "queued");
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageIds: queued.map((candidate) => candidate.userMessageId),
    });
    const order = queuedRunsInDeliveryOrder({ runs: queued, messages });
    const ahead = order.slice(
      0,
      order.findIndex((candidate) => candidate.id === gateRunId),
    );
    const first = ahead[0];
    if (first === undefined) return "steered" as const;
    // A delegated result or a wake always goes first, and the thread then answers that instead.
    if (
      ahead.some((candidate) => isAutomaticCompletionRun({ runs: queued, messages }, candidate))
    ) {
      return yield* cancel;
    }
    return yield* orchestrator
      .dispatch({
        type: "queued-run.reorder",
        commandId: CommandId.make(`server:needs-you-gate:reorder:${threadId}:${run.id}`),
        threadId,
        runId: gateRunId,
        beforeRunId: first.id,
      })
      .pipe(
        Effect.as("steered" as const),
        // The run ahead started before the reorder, so the steer would land after it.
        Effect.catch(() => cancel),
      );
  });

  const review = Effect.fn("NeedsYouGateService.review")(
    function* (threadId: ThreadId, run: CompletedRun) {
      if (!markReviewed(run.id)) return "duplicate" as const;
      const current = yield* settings.getSettings;
      if (!current.needsYouGateEnabled) return "off" as const;
      // The same stored role that lists the queue tools up front.
      const constitution = yield* constitutions.get(threadId);
      if (constitution.threadRole !== "owner" && constitution.threadRole !== "orch") {
        return "role" as const;
      }
      const shell = yield* projections.getThreadShell(threadId);
      const gateMessageId = needsYouGateMessageId(threadId, run.id);
      if (shell === null || movedOn(yield* readRuns(threadId), run, gateMessageId)) {
        return "moved on" as const;
      }
      const records = yield* projections.getThreadRecords(threadId, ["messages", "turnItems"], {
        messageRunIds: [run.id],
        turnItemRunIds: [run.id],
        turnItemTypes: ["dynamic_tool", "assistant_message"],
      });
      const verdict = needsYouGateVerdict({
        enabled: true,
        threadRole: constitution.threadRole,
        messages: records.messages.toSorted(
          (a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt),
        ),
        assistantItems: records.turnItems.flatMap((item) =>
          item.type === "assistant_message"
            ? [{ messageId: item.messageId, phase: item.phase, delivery: item.delivery }]
            : [],
        ),
        toolNames: records.turnItems.flatMap((item) =>
          item.type === "dynamic_tool" ? [item.toolName] : [],
        ),
        needsYouTouched: yield* touchedNeedsYou(threadId, run),
      });
      if (!verdict.steer) return verdict.reason;
      const send = threads.sendToThread({
        projectId: shell.projectId,
        // One steer for each completed run, also across duplicate events and a restart.
        commandId: needsYouGateCommandId(threadId, run.id),
        messageId: gateMessageId,
        threadId,
        text: NEEDS_YOU_GATE_TEXT,
        envelope: needsYouGateEnvelope(run.id),
        attachments: [],
        // A queued turn never lands inside a running turn.
        mode: "queue",
        // Clients attribute an agent message from the server to Deva Code, not to the user.
        createdBy: "agent",
        creationSource: "server",
        // The orchestrator checks the run again under the thread lock. A Stop or a later turn
        // that came first refuses the send, so no turn starts.
        requiresIdleAfterRunId: run.id,
      });
      const sent = yield* send.pipe(
        Effect.catchTags({
          OrchestratorCommandRejectedError: () => Effect.succeed(null),
          OrchestratorCommandPreviouslyRejectedError: () => Effect.succeed(null),
        }),
      );
      if (sent === null) return "refused" as const;
      // A message queued while the run went can still sit ahead of the steer.
      const placed = yield* placeSteer(threadId, run, sent.run.id);
      yield* Effect.logInfo("needs-you gate steered", {
        threadId,
        signal: verdict.signal,
        placed,
      });
      return placed;
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("needs-you gate skipped", { threadId, cause }).pipe(
            Effect.as("failed" as const),
          ),
        ),
      ),
  );

  const start = Effect.fn("NeedsYouGateService.start")(function* () {
    // Keyed by run: a duplicate completed event never interrupts the review it repeats.
    const reviews = yield* FiberMap.make<RunId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(reviews, event.payload.id, review(event.threadId, event.payload), {
              onlyIfMissing: true,
            })
          : Effect.void,
      ).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("needs-you gate event stream failed", { cause }),
        ),
        // A stream failure must not end the gate for the life of the server.
        // oxlint-disable-next-line deva/no-unbounded-retry -- background subscriber: the capped backoff runs until the worker scope closes
        Effect.retry(
          Schedule.exponential("1 second").pipe(
            Schedule.modifyDelay(({ duration }) =>
              Effect.succeed(Duration.min(duration, Duration.minutes(1))),
            ),
          ),
        ),
      ),
    );
  });

  return { review, start };
});

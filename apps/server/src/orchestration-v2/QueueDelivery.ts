import {
  CommandId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2SendQueuedMessagesInput,
  type OrchestrationV2SendQueuedMessagesResult,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import { modelSelectionsEqual } from "@deva/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import { providerTurnCapabilities, unattendedSteerAllowed } from "./CommandPolicy.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";
import { isBusEvent, sharesQueuedTurn, type WaitingMessage } from "./SharedQueuedTurn.ts";
import type { ThreadManagementServiceShape } from "./ThreadManagementService.ts";

/** `stays`: this message needs a turn of its own. `gone`: it left the queue in the meantime. */
type Outcome =
  | "sent"
  | "stays"
  | "gone"
  | "turn_starting"
  | NonNullable<OrchestrationV2SendQueuedMessagesResult["stoppedBy"]>;

const LIVE_RUNS = ["queued", "preparing", "starting", "running", "waiting"] as const;
const isLive = (run: OrchestrationV2Run) => run.status !== "queued";

const isFromPerson = ({ message }: WaitingMessage) =>
  message.createdBy === "user" && message.scheduledTaskId === undefined;

function senderOf(waiting: WaitingMessage): string {
  const { message } = waiting;
  if (isFromPerson(waiting)) return "person";
  if (isBusEvent(message)) return "events";
  return (
    message.scheduledTaskId ??
    message.linkedSender?.threadId ??
    message.senderThreadId ??
    message.creationSource
  );
}

/** Moves waiting messages into the running turn, one by one, and never changes that turn. */
export const make = <E>(
  orchestrator: Pick<Orchestrator.OrchestratorV2Shape, "getThreadRecords" | "streamDomainEvents">,
  dispatch: (command: OrchestrationV2Command) => Effect.Effect<{ readonly replayed?: true }, E>,
  isProviderEnabled: ThreadManagementServiceShape["isProviderInstanceEnabledForProject"],
) => {
  const readQueue = Effect.fn("QueueDelivery.readQueue")(function* (threadId: ThreadId) {
    const { thread, runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"], {
      runStatuses: LIVE_RUNS,
    });
    const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"], {
      messageIds: runs.filter((run) => !isLive(run)).map((run) => run.userMessageId),
    });
    const queue = queuedRunsInDeliveryOrder({ runs, messages }).flatMap((run) =>
      messages.filter(({ id }) => id === run.userMessageId).map((message) => ({ run, message })),
    );
    return { thread, queue, live: runs.some(isLive) };
  });

  /** The orchestrator decides again under the thread lock, so a stale answer here loses nothing. */
  const steer = Effect.fn("QueueDelivery.steer")(function* (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly queuedRunId: RunId;
    /** Nobody watches the service, so only a provider that reports each read may take from it. */
    readonly by?: "person" | "service";
  }): Effect.fn.Return<Outcome, Orchestrator.OrchestratorV2Error> {
    const { threadId } = input;
    const live = yield* orchestrator.getThreadRecords(
      threadId,
      ["runs", "providerTurns", "providerThreads", "providerSessions", "runtimeRequests"],
      { runStatuses: LIVE_RUNS, runningProviderTurnsOnly: true },
    );
    const target = live.runs.findLast(isLive);
    if (target === undefined) return "turn_ended";
    const queued = live.runs.find((run) => run.id === input.queuedRunId && !isLive(run));
    if (queued === undefined) return "gone";
    // The runs of a delegated child decide the state of its task.
    if (queued.delegatedTaskId !== undefined) return "stays";
    if (!live.providerTurns.some((turn) => turn.runAttemptId === target.activeAttemptId))
      return target.status === "waiting" ? "turn_busy" : "turn_starting";
    const turns = providerTurnCapabilities(live, target);
    if (
      turns?.supportsActiveSteering !== true ||
      turns.activeSteeringInterruptsTools === true ||
      (input.by === "service" && turns.reportsSteerReads !== true) ||
      !(yield* isProviderEnabled({
        projectId: live.thread.projectId,
        instanceId: target.providerInstanceId,
      }))
    )
      return "unsupported";
    const more = yield* orchestrator.getThreadRecords(threadId, ["messages", "turnItems"], {
      messageIds: [queued.userMessageId, target.userMessageId],
      turnItemTypes: ["run_interrupt_request"],
      turnItemRunIds: [target.id],
    });
    const records = { ...live, messages: more.messages };
    if (
      more.turnItems.some((item) => item.status !== "cancelled") ||
      !unattendedSteerAllowed(records, target.id, target.modelSelection, false)
    )
      return "turn_busy";
    const queuedSelection = Orchestrator.queuedRunModelSelection(records, queued);
    if (!modelSelectionsEqual(target.modelSelection, queuedSelection)) return "stays";
    return yield* dispatch({
      type: "queued-message.promote-to-steer",
      commandId: input.commandId,
      threadId,
      queuedRunId: queued.id,
      targetRunId: target.id,
      unattended: true,
      byPerson: input.by === "person",
    }).pipe(
      Effect.tapError((error) =>
        Effect.logInfo("The turn did not take a queued message", { threadId, error }),
      ),
      Effect.as("sent" as const),
      // Another call can take the message after the read above, and then it holds nobody back.
      // A message that the agent declined waits again under a new run ID.
      Effect.catch(() =>
        orchestrator.getThreadRecords(threadId, ["runs"], { runStatuses: ["queued"] }).pipe(
          Effect.map(({ runs }) =>
            runs.some((run) => run.userMessageId === queued.userMessageId) ? "stays" : "gone",
          ),
          Effect.tapError((error) =>
            Effect.logWarning("Could not read the queue again", { threadId, error }),
          ),
          Effect.orElseSucceed(() => "stays" as const),
        ),
      ),
    );
  });

  /** One way through the queue. A message that stays keeps the later ones of its sender back. */
  const sendEach = Effect.fn("QueueDelivery.sendEach")(function* (
    queue: ReadonlyArray<WaitingMessage>,
    send: (waiting: WaitingMessage) => Effect.Effect<Outcome, Orchestrator.OrchestratorV2Error>,
  ) {
    const staying = new Set<string>();
    let sent = 0;
    for (const waiting of queue) {
      if (staying.has(senderOf(waiting))) continue;
      const outcome = yield* send(waiting);
      if (outcome === "sent") sent += 1;
      else if (outcome === "stays") staying.add(senderOf(waiting));
      else if (outcome !== "gone") return { sent, stoppedBy: outcome };
    }
    return { sent };
  });

  const sendAll = Effect.fn("QueueDelivery.sendAll")(function* ({
    commandId,
    threadId,
  }: OrchestrationV2SendQueuedMessagesInput) {
    const { queue, live } = yield* readQueue(threadId);
    // Its receipt marks this tap. A repeated call must not send what came into the queue later.
    const { replayed } = yield* dispatch({ type: "queue.resume", commandId, threadId });
    const started =
      !replayed && queue.length > 0 && (!live || queue.some(({ run }) => run.queueHeld === true));
    const { sent, stoppedBy } = yield* sendEach(live && !replayed ? queue : [], ({ run }) =>
      steer({
        threadId,
        commandId: CommandId.make(`${commandId}:send:${run.id}`),
        queuedRunId: run.id,
        by: "person",
      }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          while: (outcome) => outcome === "turn_starting",
          times: 30,
        }),
      ),
    );
    const left = (yield* readQueue(threadId)).queue.length;
    const reason = stoppedBy === "turn_starting" ? ("turn_busy" as const) : stoppedBy;
    return { sent, left, started, ...(reason !== undefined && { stoppedBy: reason }) };
  });

  /** Tries again until the turn ends. The next turn, or the next message, starts it again. */
  const deliver = Effect.fn("QueueDelivery.deliver")(
    function* (threadId: ThreadId) {
      for (;;) {
        const { thread, queue, live } = yield* readQueue(threadId);
        if (thread.directDelivery === false || !live || !queue.some(sharesQueuedTurn)) return;
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const isOld = ({ run }: WaitingMessage) =>
          run.steerWhenReadyRunId === undefined &&
          now - DateTime.toEpochMillis(run.requestedAt) >= Orchestrator.QUEUED_TURN_STEER_WINDOW_MS;
        // Steady deliveries would keep the turn alive, and the person would wait without end.
        const personWaits = queue.some((waiting) => isFromPerson(waiting) && isOld(waiting));
        const { stoppedBy } = yield* sendEach(personWaits ? [] : queue, (waiting) =>
          sharesQueuedTurn(waiting) && (waiting.run.explicitQueue !== true || isOld(waiting))
            ? steer({
                threadId,
                commandId: CommandId.make(`server:queue-delivery:${waiting.run.id}:${now}`),
                queuedRunId: waiting.run.id,
                by: "service",
              }).pipe(Effect.uninterruptible)
            : Effect.succeed("stays"),
        );
        if (stoppedBy === "turn_ended" || stoppedBy === "unsupported") return;
        yield* Effect.sleep(stoppedBy === "turn_starting" ? "1 second" : "15 seconds");
      }
    },
    Effect.catch((cause) => Effect.logWarning("Could not deliver waiting messages", { cause })),
  );

  const start = Effect.fn("QueueDelivery.start")(function* () {
    const deliveries = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "thread.metadata-updated" ||
        ((event.type === "run.created" || event.type === "run.updated") &&
          (event.payload.status === "queued" || event.payload.status === "running"))
          ? FiberMap.run(deliveries, event.threadId, deliver(event.threadId))
          : Effect.void,
      ),
    );
  });

  return { steer, sendAll, start };
};

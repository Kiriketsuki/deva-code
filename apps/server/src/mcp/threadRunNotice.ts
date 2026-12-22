import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { runOutcome } from "../orchestration-v2/RestartBackgroundNote.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { loadCaller } from "./threadAccess.ts";

const NOTICE_WAIT_MS = 24 * 60 * 60 * 1000;

/** Why the caller asked to hear about the run: a launch's `notifyOnCompletion`, or a send. */
export type RunNoticeKind = "launch" | "send";

const noticeWording = {
  launch: {
    text: (ref: string, status: string) => `The thread you launched, ${ref}, ended: ${status}.`,
    summary: (status: string) => `Launched thread ${status}`,
    eventType: "thread.launch_completed",
  },
  send: {
    text: (ref: string, status: string, runId: RunId) =>
      `The run your message started or joined on thread ${ref}, run ${runId}, ended: ${status}.`,
    summary: (status: string) => `Sent run ${status}`,
    eventType: "thread.run_completed",
  },
} as const;

/**
 * Queues one message to the caller once the run and the work it delegated end. Best effort and
 * detached from the tool call: a restart, a lost link or any error drops it. The ids depend only
 * on the environment, the thread and the run. So a retry, or a launch and a send that name the
 * same run, give one notice.
 */
export const notifyWhenRunEnds = Effect.fn("mcp.notifyWhenRunEnds")(
  function* (
    kind: RunNoticeKind,
    target: {
      readonly callerId: ThreadId;
      readonly threadId: ThreadId;
      /** Only a wait here needs it. */
      readonly projectId?: ProjectId | undefined;
      readonly runId: RunId;
      readonly link: string | undefined;
    },
    environmentId?: EnvironmentId,
  ) {
    const { scope, threads } = yield* loadCaller();
    const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    const wait = { threadId: target.threadId, runId: target.runId };
    const status =
      environmentId === undefined
        ? target.projectId === undefined
          ? undefined
          : yield* threads
              .waitForThread({
                ...wait,
                projectId: target.projectId,
                timeoutMs: NOTICE_WAIT_MS,
                untilDelegatedWorkSettled: true,
              })
              .pipe(
                Effect.map((result) => {
                  const run = result.timedOut ? undefined : (result.resultRun ?? result.run);
                  return run == null ? undefined : runOutcome(run);
                }),
              )
        : Option.isNone(forwarding)
          ? undefined
          : yield* forwarding.value
              .waitForThread(scope, environmentId, {
                ...wait,
                timeoutMs: 45_000,
                untilDelegatedWorkSettled: true,
              })
              .pipe(
                Effect.repeat({
                  while: (result) => result.timedOut,
                  schedule: Schedule.spaced("1 second"),
                }),
                Effect.timeoutOption(NOTICE_WAIT_MS),
                Effect.map(
                  Option.match({
                    onNone: () => undefined,
                    onSome: (result) => result.resultRun?.status ?? result.status,
                  }),
                ),
              );
    // An archived or deleted caller is not woken. loadCaller refuses a deleted one.
    const { caller } = yield* loadCaller();
    if (status === undefined || caller === undefined || caller.archivedAt !== null) return;
    const key = `${environmentId ?? "here"}:${target.threadId}:${target.runId}`;
    const where = environmentId === undefined ? "" : ` environmentId ${environmentId}`;
    const wording = noticeWording[kind];
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:launch-notice:${key}`),
      threadId: target.callerId,
      messageId: MessageId.make(`message:launch-notice:${key}`),
      text: `${wording.text(target.link ?? target.threadId, status, target.runId)} Read it with deva_thread_read threadId ${target.threadId}${where}.`,
      notification: {
        source: { kind: "system" },
        outcome:
          status === "completed" || status === "failed"
            ? status
            : status === "cancelled" || status === "interrupted"
              ? "cancelled"
              : "unknown",
        summary: wording.summary(status),
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      envelope: {
        origin: "system_event",
        eventType: wording.eventType,
        sourceId: target.threadId,
        summary: wording.summary(status),
      },
    });
  },
  (effect) => effect.pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid),
);

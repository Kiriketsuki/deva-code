import {
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type GovernanceRoleId,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@deva/contracts";
import { latestExecutedRun } from "@deva/shared/orchestrationV2ThreadError";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ordinaryThreadAuthority } from "../../testkit/OrdinaryThreadAuthority.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import { NEEDS_YOU_GATE_TEXT, needsYouGateCommandId } from "./NeedsYouGate.ts";
import * as NeedsYouGateService from "./NeedsYouGateService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { ProjectionRecordFilter } from "./ProjectionStore.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread-owner");
const projectId = ProjectId.make("project-1");
const runId = RunId.make("run-1");
const gateRunId = RunId.make("run-gate");
const at = (iso: string) => DateTime.makeUnsafe(iso);
const run: NeedsYouGateService.CompletedRun = {
  id: runId,
  ordinal: 1,
  requestedAt: at("2026-12-22T00:00:00.000Z"),
  startedAt: at("2026-12-22T00:00:01.000Z"),
  completedAt: at("2026-12-22T00:01:00.000Z"),
};

const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
  seconds: number,
): OrchestrationV2ConversationMessage =>
  ({
    id: MessageId.make(id),
    threadId,
    runId,
    nodeId: null,
    role,
    text,
    attachments: [],
    streaming: false,
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
    createdAt: at(`2026-12-22T00:00:${String(seconds).padStart(2, "0")}.000Z`),
    updatedAt: at(`2026-12-22T00:00:${String(seconds).padStart(2, "0")}.000Z`),
  }) as OrchestrationV2ConversationMessage;

/** A later run of the thread. `requested` is an ISO time, `started` marks a turn that began. */
const laterRun = (
  id: string,
  ordinal: number,
  requested: string,
  started: boolean,
): OrchestrationV2Run =>
  ({
    id: RunId.make(id),
    ordinal,
    status: started ? "running" : "queued",
    requestedAt: at(requested),
    startedAt: started ? at(requested) : null,
    userMessageId: MessageId.make(`message-${id}`),
  }) as OrchestrationV2Run;

const gateRun = laterRun("run-gate", 9, "2026-12-22T00:01:01.000Z", false);
const completedRun = { ...run, status: "completed" } as unknown as OrchestrationV2Run;

interface World {
  readonly role?: GovernanceRoleId;
  readonly reply?: string;
  readonly toolNames?: ReadonlyArray<string>;
  readonly assistantItems?: ReadonlyArray<{ readonly phase?: string; readonly delivery?: string }>;
  readonly cards?: ReadonlyArray<
    Pick<CoordinatorNeedsYouItem, "status" | "createdAt" | "updatedAt">
  >;
  /** Later runs before the send. */
  readonly runs?: ReadonlyArray<OrchestrationV2Run>;
  /** Later runs after the send, the steer's own run left out. */
  readonly runsAfterSend?: ReadonlyArray<OrchestrationV2Run>;
  readonly enabled?: boolean;
  readonly events?: ReadonlyArray<OrchestrationV2DomainEvent>;
  /** Holds each review at its shell read until the test opens it. */
  readonly hold?: Deferred.Deferred<void>;
  /** Opens when the event stream has handed over every event. */
  readonly delivered?: Deferred.Deferred<void>;
}

/** Reads runs the way the store does: runs of the listed statuses plus a window or the last run. */
const filterRuns = (
  runs: ReadonlyArray<OrchestrationV2Run>,
  filter: ProjectionRecordFilter | undefined,
): ReadonlyArray<OrchestrationV2Run> => {
  if (filter?.runStatuses === undefined) return runs;
  const statuses: ReadonlyArray<string> = filter.runStatuses;
  const byOrdinal = runs.toSorted((a, b) => b.ordinal - a.ordinal);
  const extra = new Set([
    ...(filter.latestRunLimit === undefined ? [] : byOrdinal.slice(0, filter.latestRunLimit)),
    ...(filter.includeLatestExecutedRun === true ? [latestExecutedRun(runs)] : []),
  ]);
  return runs.filter((run) => statuses.includes(run.status) || extra.has(run));
};

/** Builds the service over fakes and returns it with the sends and commands it made. */
const setup = (world: World) =>
  Effect.gen(function* () {
    const sends: Array<ThreadManagementService.ThreadManagementSendInput> = [];
    const commands: Array<OrchestrationV2Command> = [];
    const sent = yield* Deferred.make<void>();
    const runsNow = () =>
      sends.length === 0
        ? [completedRun, ...(world.runs ?? [])]
        : [completedRun, ...(world.runsAfterSend ?? world.runs ?? []), gateRun];
    const layer = Layer.mergeAll(
      Layer.succeed(
        Orchestrator.OrchestratorV2,
        Orchestrator.OrchestratorV2.of({
          botAuthority: ordinaryThreadAuthority,
          streamDomainEvents: Stream.fromIterable(world.events ?? []).pipe(
            Stream.onEnd(
              world.delivered === undefined
                ? Effect.void
                : Deferred.succeed(world.delivered, undefined),
            ),
          ),
          dispatch: (command: OrchestrationV2Command) =>
            Effect.sync(() => {
              commands.push(command);
              return {};
            }),
        } as unknown as Orchestrator.OrchestratorV2["Service"]),
      ),
      Layer.succeed(
        ProjectionStore.ProjectionStoreV2,
        ProjectionStore.ProjectionStoreV2.of({
          botAuthority: ordinaryThreadAuthority,
          getThreadShell: () =>
            (world.hold === undefined ? Effect.void : Deferred.await(world.hold)).pipe(
              Effect.as({ projectId, latestRunId: runId, activeRunId: null }),
            ),
          getThreadRecords: (
            _: ThreadId,
            kinds: ReadonlyArray<string>,
            filter?: ProjectionRecordFilter,
          ) =>
            Effect.sync(() => {
              if (kinds.includes("runs")) return { runs: filterRuns(runsNow(), filter) };
              if (!kinds.includes("turnItems")) {
                return {
                  messages: runsNow().flatMap((candidate) =>
                    candidate.status === "queued"
                      ? [message(candidate.userMessageId, "user", "queued", 2)]
                      : [],
                  ),
                };
              }
              const reply = message(
                "reply-1",
                "assistant",
                world.reply ?? "PR #57 is green. Should I merge it?",
                50,
              );
              return {
                messages: [message("message-1", "user", "Where is PR #57?", 1), reply],
                turnItems: [
                  ...(world.toolNames ?? []).map((toolName) => ({
                    type: "dynamic_tool",
                    toolName,
                  })),
                  ...(world.assistantItems ?? []).map((item) => ({
                    type: "assistant_message",
                    messageId: reply.id,
                    ...item,
                  })),
                ],
              };
            }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      ),
      Layer.succeed(
        ThreadConstitutionService.ThreadConstitutionService,
        ThreadConstitutionService.ThreadConstitutionService.of({
          get: () => Effect.succeed({ threadRole: world.role ?? "owner" }),
        } as unknown as ThreadConstitutionService.ThreadConstitutionService["Service"]),
      ),
      Layer.succeed(
        CoordinatorQueueService.CoordinatorQueueService,
        CoordinatorQueueService.CoordinatorQueueService.of({
          listNeedsYou: () => Effect.succeed(world.cards ?? []),
        } as unknown as CoordinatorQueueService.CoordinatorQueueService["Service"]),
      ),
      Layer.succeed(
        ThreadManagementService.ThreadManagementService,
        ThreadManagementService.ThreadManagementService.of({
          botAuthority: ordinaryThreadAuthority,
          sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
            Effect.sync(() => {
              sends.push(input);
              return { run: gateRun, delivery: "queued" };
            }).pipe(Effect.tap(() => Deferred.succeed(sent, undefined))),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
      ),
      ServerSettings.layerTest({ needsYouGateEnabled: world.enabled ?? true }),
    );
    const service = yield* NeedsYouGateService.make.pipe(Effect.provide(layer));
    return { service, sends, commands, sent };
  });

it.effect("steers once with a server message when the reply asks in plain text", () =>
  Effect.gen(function* () {
    const { service, sends } = yield* setup({});
    expect(yield* service.review(threadId, run)).toBe("steered");
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      threadId,
      projectId,
      commandId: needsYouGateCommandId(threadId, runId),
      text: NEEDS_YOU_GATE_TEXT,
      createdBy: "agent",
      creationSource: "server",
      envelope: { origin: "system_event", eventType: "needs_you_gate", sourceId: runId },
      mode: "queue",
    });
    // A duplicate event for the same run sends nothing more.
    expect(yield* service.review(threadId, run)).toBe("duplicate");
    expect(sends).toHaveLength(1);
  }),
);

it.effect("uses one command id for each run, so a restart replays the stored receipt", () =>
  Effect.sync(() => {
    expect(needsYouGateCommandId(threadId, runId)).toBe(needsYouGateCommandId(threadId, runId));
    expect(needsYouGateCommandId(threadId, runId)).not.toBe(
      needsYouGateCommandId(threadId, RunId.make("run-2")),
    );
  }),
);

const open = (iso: string) => ({ status: "open" as const, createdAt: iso, updatedAt: iso });

it.effect("does not steer when the run filed a card, by tool item or by the queue", () =>
  Effect.gen(function* () {
    const byTool = yield* setup({ toolNames: ["mcp__deva-code__deva_needs_you"] });
    expect(yield* byTool.service.review(threadId, run)).toBe("needs you called");
    expect(byTool.sends).toHaveLength(0);
    // Codex Code Mode leaves no tool item, but the card shows in the queue.
    const byCard = yield* setup({ cards: [open("2026-12-22T00:00:30.000Z")] });
    expect(yield* byCard.service.review(threadId, run)).toBe("needs you called");
    expect(byCard.sends).toHaveLength(0);
    // A card from before the run does not count.
    const oldCard = yield* setup({ cards: [open("2026-12-21T23:00:00.000Z")] });
    expect(yield* oldCard.service.review(threadId, run)).toBe("steered");
    // A person who dismisses an old card during the run makes no card for the run.
    const dismissed = yield* setup({
      cards: [
        {
          status: "dismissed",
          createdAt: "2026-12-21T23:00:00.000Z",
          updatedAt: "2026-12-22T00:00:30.000Z",
        },
      ],
    });
    expect(yield* dismissed.service.review(threadId, run)).toBe("steered");
  }),
);

it.effect("reads the final answer, not commentary after it", () =>
  Effect.gen(function* () {
    const { service, sends } = yield* setup({ assistantItems: [{ phase: "commentary" }] });
    expect(yield* service.review(threadId, run)).toBe("no reply");
    expect(sends).toHaveLength(0);
  }),
);

it.effect("does not steer when off, for other roles, or when the thread moved on", () =>
  Effect.gen(function* () {
    const off = yield* setup({ enabled: false });
    expect(yield* off.service.review(threadId, run)).toBe("off");
    const worker = yield* setup({ role: "worker" });
    expect(yield* worker.service.review(threadId, run)).toBe("role");
    // A later turn started.
    const busy = yield* setup({
      runs: [laterRun("run-2", 2, "2026-12-22T00:01:00.500Z", true)],
    });
    expect(yield* busy.service.review(threadId, run)).toBe("moved on");
    // A message sent after the reply may answer it.
    const answered = yield* setup({
      runs: [laterRun("run-2", 2, "2026-12-22T00:01:00.500Z", false)],
    });
    expect(yield* answered.service.review(threadId, run)).toBe("moved on");
    const quiet = yield* setup({ reply: "Merged PR #57. CI is green." });
    expect(yield* quiet.service.review(threadId, run)).toBe("no ask");
    for (const { sends } of [off, worker, busy, answered, quiet]) expect(sends).toHaveLength(0);
  }),
);

it.effect("sees a newer turn behind many later queued or cancelled runs", () =>
  Effect.gen(function* () {
    const quiet = Array.from({ length: 9 }, (_, index) => ({
      ...laterRun(`run-quiet-${index}`, 3 + index, "2026-12-22T00:00:30.000Z", false),
      status: index % 2 === 0 ? ("cancelled" as const) : ("queued" as const),
    }));
    const running = laterRun("run-2", 2, "2026-12-22T00:01:00.500Z", true);
    const live = yield* setup({ runs: [running, ...quiet] });
    expect(yield* live.service.review(threadId, run)).toBe("moved on");
    // A newer turn that already ended is the thread's last executed run.
    const ended = { ...running, status: "completed", completedAt: at("2026-12-22T00:01:30.000Z") };
    const done = yield* setup({ runs: [ended as OrchestrationV2Run, ...quiet] });
    expect(yield* done.service.review(threadId, run)).toBe("moved on");
    for (const { sends } of [live, done]) expect(sends).toHaveLength(0);
  }),
);

it.effect("steers ahead of a message queued while the run went", () =>
  Effect.gen(function* () {
    const queued = laterRun("run-2", 2, "2026-12-22T00:00:30.000Z", false);
    const { service, sends, commands } = yield* setup({ runs: [queued] });
    expect(yield* service.review(threadId, run)).toBe("steered");
    expect(sends).toHaveLength(1);
    expect(commands).toMatchObject([
      { type: "queued-run.reorder", runId: gateRunId, beforeRunId: queued.id },
    ]);
  }),
);

it.effect("cancels the steer when a turn starts between the check and the send", () =>
  Effect.gen(function* () {
    const { service, sends, commands } = yield* setup({
      runsAfterSend: [laterRun("run-2", 2, "2026-12-22T00:01:00.500Z", true)],
    });
    expect(yield* service.review(threadId, run)).toBe("moved on");
    expect(sends).toHaveLength(1);
    expect(commands).toMatchObject([{ type: "queued-run.cancel", runId: gateRunId }]);
  }),
);

it.effect("sends one steer for two completed events that arrive during the review", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const hold = yield* Deferred.make<void>();
      const delivered = yield* Deferred.make<void>();
      const completed = {
        type: "run.updated",
        threadId,
        payload: { ...completedRun },
      } as unknown as OrchestrationV2DomainEvent;
      const { service, sends, sent } = yield* setup({
        events: [completed, completed],
        hold,
        delivered,
      });
      yield* service.start();
      // Both events reach the worker while the first review waits on its read.
      yield* Deferred.await(delivered);
      yield* Deferred.succeed(hold, undefined);
      yield* Deferred.await(sent);
      expect(sends).toHaveLength(1);
      expect(yield* service.review(threadId, run)).toBe("duplicate");
    }),
  ),
);

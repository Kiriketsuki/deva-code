import {
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type GovernanceRoleId,
  type OrchestrationV2ConversationMessage,
} from "@deva/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import { NEEDS_YOU_GATE_TEXT, needsYouGateCommandId } from "./NeedsYouGate.ts";
import * as NeedsYouGateService from "./NeedsYouGateService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread-owner");
const projectId = ProjectId.make("project-1");
const runId = RunId.make("run-1");
const at = (iso: string) => DateTime.makeUnsafe(iso);
const run: NeedsYouGateService.CompletedRun = {
  id: runId,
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

interface World {
  readonly role?: GovernanceRoleId;
  readonly reply?: string;
  readonly toolNames?: ReadonlyArray<string>;
  readonly cards?: ReadonlyArray<Pick<CoordinatorNeedsYouItem, "createdAt" | "updatedAt">>;
  readonly latestRunId?: RunId;
  readonly activeRunId?: RunId | null;
  readonly enabled?: boolean;
}

/** Builds the service over fakes and returns it with the sends it made. */
const setup = (world: World) =>
  Effect.gen(function* () {
    const sends: Array<ThreadManagementService.ThreadManagementSendInput> = [];
    const layer = Layer.mergeAll(
      Layer.succeed(
        Orchestrator.OrchestratorV2,
        Orchestrator.OrchestratorV2.of({
          streamDomainEvents: Stream.empty,
        } as unknown as Orchestrator.OrchestratorV2["Service"]),
      ),
      Layer.succeed(
        ProjectionStore.ProjectionStoreV2,
        ProjectionStore.ProjectionStoreV2.of({
          getThreadShell: () =>
            Effect.succeed({
              projectId,
              latestRunId: world.latestRunId ?? runId,
              activeRunId: world.activeRunId ?? null,
            }),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                message("message-1", "user", "Where is PR #57?", 1),
                message(
                  "reply-1",
                  "assistant",
                  world.reply ?? "PR #57 is green. Should I merge it?",
                  50,
                ),
              ],
              turnItems: (world.toolNames ?? []).map((toolName) => ({
                type: "dynamic_tool",
                toolName,
              })),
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
          sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
            Effect.sync(() => {
              sends.push(input);
              return {} as ThreadManagementService.ThreadManagementSendResult;
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
      ),
      ServerSettings.layerTest({ needsYouGateEnabled: world.enabled ?? true }),
    );
    const service = yield* NeedsYouGateService.make.pipe(Effect.provide(layer));
    return { service, sends };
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

it.effect("does not steer when the run called deva_needs_you", () =>
  Effect.gen(function* () {
    const byTool = yield* setup({ toolNames: ["mcp__deva-code__deva_needs_you"] });
    expect(yield* byTool.service.review(threadId, run)).toBe("needs you called");
    expect(byTool.sends).toHaveLength(0);
    // Codex Code Mode leaves no tool item, but the card shows in the queue.
    const byCard = yield* setup({
      cards: [{ createdAt: "2026-12-22T00:00:30.000Z", updatedAt: "2026-12-22T00:00:30.000Z" }],
    });
    expect(yield* byCard.service.review(threadId, run)).toBe("needs you called");
    expect(byCard.sends).toHaveLength(0);
    // A card from before the run does not count.
    const oldCard = yield* setup({
      cards: [{ createdAt: "2026-12-21T23:00:00.000Z", updatedAt: "2026-12-21T23:00:00.000Z" }],
    });
    expect(yield* oldCard.service.review(threadId, run)).toBe("steered");
  }),
);

it.effect("does not steer when off, for other roles, or when the thread moved on", () =>
  Effect.gen(function* () {
    const off = yield* setup({ enabled: false });
    expect(yield* off.service.review(threadId, run)).toBe("off");
    const worker = yield* setup({ role: "worker" });
    expect(yield* worker.service.review(threadId, run)).toBe("role");
    const newer = yield* setup({ latestRunId: RunId.make("run-2") });
    expect(yield* newer.service.review(threadId, run)).toBe("moved on");
    const busy = yield* setup({ activeRunId: RunId.make("run-2") });
    expect(yield* busy.service.review(threadId, run)).toBe("moved on");
    // A shell that still names the finished run as active is not a newer turn.
    const lagging = yield* setup({ activeRunId: runId });
    expect(yield* lagging.service.review(threadId, run)).toBe("steered");
    const quiet = yield* setup({ reply: "Merged PR #57. CI is green." });
    expect(yield* quiet.service.review(threadId, run)).toBe("no ask");
    for (const { sends } of [off, worker, newer, busy, quiet]) expect(sends).toHaveLength(0);
  }),
);

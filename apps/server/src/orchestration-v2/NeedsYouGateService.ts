import type { RunId, ThreadId } from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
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
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

// Runs reviewed in this process. The stored command receipt covers a restart.
const MAX_REVIEWED_RUNS = 2_048;

export interface CompletedRun {
  readonly id: RunId;
  readonly requestedAt: DateTime.Utc;
  readonly startedAt: DateTime.Utc | null;
  readonly completedAt: DateTime.Utc | null;
}

const epochMs = (value: string | DateTime.Utc): number =>
  typeof value === "string" ? Date.parse(value) : DateTime.toEpochMillis(value);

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

  /** Whether the thread filed or changed a Needs You card between the run's start and end. */
  const touchedNeedsYou = Effect.fn("NeedsYouGateService.touchedNeedsYou")(function* (
    threadId: ThreadId,
    run: CompletedRun,
  ) {
    const fromMs = DateTime.toEpochMillis(run.startedAt ?? run.requestedAt);
    const toMs =
      run.completedAt === null
        ? DateTime.toEpochMillis(yield* DateTime.now)
        : DateTime.toEpochMillis(run.completedAt);
    const items = yield* queue.listNeedsYou({ threadId });
    return items.some((item) =>
      [item.createdAt, item.updatedAt].some((at) => {
        const ms = epochMs(at);
        return ms >= fromMs && ms <= toMs;
      }),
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
      // A newer turn means the user or an agent moved on, and a steer would land in that turn.
      if (
        shell === null ||
        shell.latestRunId !== run.id ||
        (shell.activeRunId !== null && shell.activeRunId !== run.id)
      ) {
        return "moved on" as const;
      }
      const records = yield* projections.getThreadRecords(threadId, ["messages", "turnItems"], {
        messageRunIds: [run.id],
        turnItemRunIds: [run.id],
        turnItemTypes: ["dynamic_tool"],
      });
      const verdict = needsYouGateVerdict({
        enabled: true,
        threadRole: constitution.threadRole,
        messages: records.messages.toSorted(
          (a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt),
        ),
        toolNames: records.turnItems.flatMap((item) =>
          item.type === "dynamic_tool" ? [item.toolName] : [],
        ),
        needsYouTouched: yield* touchedNeedsYou(threadId, run),
      });
      if (!verdict.steer) return verdict.reason;
      yield* threads.sendToThread({
        projectId: shell.projectId,
        // One steer for each completed run, also across duplicate events and a restart.
        commandId: needsYouGateCommandId(threadId, run.id),
        messageId: needsYouGateMessageId(threadId, run.id),
        threadId,
        text: NEEDS_YOU_GATE_TEXT,
        envelope: needsYouGateEnvelope(run.id),
        attachments: [],
        // A queued turn never lands inside a turn that started after the check above.
        mode: "queue",
        // Clients attribute an agent message from the server to Deva Code, not to the user.
        createdBy: "agent",
        creationSource: "server",
      });
      yield* Effect.logInfo("needs-you gate steered", { threadId, signal: verdict.signal });
      return "steered" as const;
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
    // Keyed by thread: a newer completed run replaces a review that has not finished.
    const reviews = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(reviews, event.threadId, review(event.threadId, event.payload))
          : Effect.void,
      ),
    );
  });

  return { review, start };
});

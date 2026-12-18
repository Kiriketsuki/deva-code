import {
  HANDHELD_COMPACTION_MAX_SECTION_MARKDOWN_CHARS,
  estimateHandheldTokenCount,
  type ContextReseedSection,
  type CoordinatorExternalEvent,
  type OrchestrationBusEvent,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  ContextReseedRegistry,
  type ContextReseedCollectInput,
  type ContextReseedProvider,
} from "./ContextReseedRegistry.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as OrchestrationEventBus from "./OrchestrationEventBus.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";

const THREAD_CONSTITUTION_RESEED_KEY = "thread-constitution";
const THREAD_CONSTITUTION_RESEED_PRIORITY = 10;
const COORDINATOR_QUEUES_RESEED_KEY = "coordinator-queues";
const COORDINATOR_QUEUES_RESEED_PRIORITY = 20;

const MAX_RESEED_WAITS = 20;
const MAX_RESEED_NEEDS_YOU = 20;
const MAX_RESEED_DECISIONS = 20;

function compactText(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

function clampMarkdown(markdown: string): string {
  if (markdown.length <= HANDHELD_COMPACTION_MAX_SECTION_MARKDOWN_CHARS) {
    return markdown;
  }
  return markdown.slice(0, HANDHELD_COMPACTION_MAX_SECTION_MARKDOWN_CHARS);
}

/** Maps a bus event into a coordinator external event when it can resolve open waits. */
export function toCoordinatorExternalEvent(
  event: OrchestrationBusEvent,
): CoordinatorExternalEvent | null {
  switch (event.type) {
    case "thread.settled":
      return {
        type: "thread.settled",
        eventId: event.busEventId,
        threadId: event.sourceThreadId,
        summary: `Thread ${event.sourceThreadId}${event.title ? ` (${compactText(event.title, 120)})` : ""} settled at ${event.settledAt}.`,
      };
    case "thread.run_completed":
      return {
        type: "thread.run_settled",
        eventId: event.busEventId,
        threadId: event.sourceThreadId,
        runId: event.runId,
        status: event.status,
        summary: `Run ${event.runId} on thread ${event.sourceThreadId} ended (${event.status}).`,
      };
    case "thread.failed":
      return {
        type: "thread.run_settled",
        eventId: event.busEventId,
        threadId: event.sourceThreadId,
        runId: event.runId,
        status: "failed",
        summary: `Run ${event.runId} on thread ${event.sourceThreadId} failed${event.reason ? `: ${compactText(event.reason, 200)}` : ""}.`,
      };
    case "pr.checks_passed":
      return {
        type: "pr.checks_completed",
        eventId: event.busEventId,
        prKey: event.prKey,
        url: event.url,
        conclusion: "passed",
        summary: `Pull request #${event.number} (${event.url}) checks passed${event.headSha ? ` on ${event.headSha}` : ""}.`,
      };
    case "pr.checks_failed":
      return {
        type: "pr.checks_completed",
        eventId: event.busEventId,
        prKey: event.prKey,
        url: event.url,
        conclusion: "failed",
        summary: `Pull request #${event.number} (${event.url}) checks failed${event.failedChecks.length > 0 ? `: ${event.failedChecks.join(", ")}` : ""}.`,
      };
    default:
      return null;
  }
}

function makeThreadConstitutionReseedProvider(
  constitutions: ThreadConstitutionService.ThreadConstitutionService["Service"],
): ContextReseedProvider {
  return {
    key: THREAD_CONSTITUTION_RESEED_KEY,
    priority: THREAD_CONSTITUTION_RESEED_PRIORITY,
    collect: (input: ContextReseedCollectInput) =>
      constitutions.getForReseed(input.threadId).pipe(
        Effect.map((data): ContextReseedSection | null => {
          if (data === undefined) return null;
          const markdown = clampMarkdown(data.rendered.text.trim());
          if (markdown.length === 0) return null;
          return {
            providerKey: THREAD_CONSTITUTION_RESEED_KEY,
            title: "Thread Constitution",
            priority: THREAD_CONSTITUTION_RESEED_PRIORITY,
            markdown,
            included: true,
            required: true,
            tokenEstimate: estimateHandheldTokenCount(markdown),
          };
        }),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("thread-constitution reseed provider failed; skipping section", {
                threadId: input.threadId,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(null)),
        ),
      ),
  };
}

function formatCoordinatorQueuesMarkdown(input: {
  readonly waits: ReadonlyArray<{
    readonly label: string;
    readonly kind: string;
    readonly targetKey: string;
    readonly summary: string | null;
  }>;
  readonly needsYou: ReadonlyArray<{
    readonly priority: string;
    readonly title: string;
    readonly summary: string;
  }>;
  readonly decisions: ReadonlyArray<{
    readonly title: string;
    readonly chosenOption: string;
    readonly actor: string;
    readonly rationale: string;
  }>;
}): string {
  const blocks: Array<string> = [];

  if (input.waits.length > 0) {
    const lines = ["### Waiting For"];
    for (const wait of input.waits.slice(0, MAX_RESEED_WAITS)) {
      const reason = wait.summary !== null ? `: ${compactText(wait.summary, 160)}` : "";
      lines.push(`- ${compactText(wait.label, 120)} (${wait.kind}:${wait.targetKey})${reason}`);
    }
    if (input.waits.length > MAX_RESEED_WAITS) {
      lines.push(`- ...and ${input.waits.length - MAX_RESEED_WAITS} more open waits.`);
    }
    blocks.push(lines.join("\n"));
  }

  if (input.needsYou.length > 0) {
    const lines = ["### Needs You"];
    for (const item of input.needsYou.slice(0, MAX_RESEED_NEEDS_YOU)) {
      const summary = item.summary.trim().length > 0 ? `: ${compactText(item.summary, 200)}` : "";
      lines.push(`- [${item.priority}] ${compactText(item.title, 120)}${summary}`);
    }
    if (input.needsYou.length > MAX_RESEED_NEEDS_YOU) {
      lines.push(
        `- ...and ${input.needsYou.length - MAX_RESEED_NEEDS_YOU} more open needs-you items.`,
      );
    }
    blocks.push(lines.join("\n"));
  }

  if (input.decisions.length > 0) {
    const lines = ["### Made Decisions"];
    for (const decision of input.decisions.slice(0, MAX_RESEED_DECISIONS)) {
      const rationale =
        decision.rationale.trim().length > 0 ? ` - ${compactText(decision.rationale, 160)}` : "";
      lines.push(
        `- ${compactText(decision.title, 120)}: ${compactText(decision.chosenOption, 120)} (${decision.actor})${rationale}`,
      );
    }
    if (input.decisions.length > MAX_RESEED_DECISIONS) {
      lines.push(
        `- ...and ${input.decisions.length - MAX_RESEED_DECISIONS} more active decisions.`,
      );
    }
    blocks.push(lines.join("\n"));
  }

  return clampMarkdown(blocks.join("\n\n"));
}

function makeCoordinatorQueuesReseedProvider(
  queues: CoordinatorQueueService.CoordinatorQueueService["Service"],
): ContextReseedProvider {
  return {
    key: COORDINATOR_QUEUES_RESEED_KEY,
    priority: COORDINATOR_QUEUES_RESEED_PRIORITY,
    collect: (input: ContextReseedCollectInput) =>
      queues.getSnapshot({ threadId: input.threadId, includeResolved: false }).pipe(
        Effect.map((snapshot): ContextReseedSection | null => {
          if (
            snapshot.waits.length === 0 &&
            snapshot.needsYou.length === 0 &&
            snapshot.decisions.length === 0
          ) {
            return null;
          }
          const markdown = formatCoordinatorQueuesMarkdown(snapshot);
          if (markdown.length === 0) return null;
          return {
            providerKey: COORDINATOR_QUEUES_RESEED_KEY,
            title: "Coordinator Queues",
            priority: COORDINATOR_QUEUES_RESEED_PRIORITY,
            markdown,
            included: true,
            tokenEstimate: estimateHandheldTokenCount(markdown),
          };
        }),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("coordinator-queues reseed provider failed; skipping section", {
                threadId: input.threadId,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(null)),
        ),
      ),
  };
}

const layerThreadConstitutionReseedProvider = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* ContextReseedRegistry;
    const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;
    yield* registry.register(makeThreadConstitutionReseedProvider(constitutions));
  }),
);

const layerCoordinatorQueueReseedProvider = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* ContextReseedRegistry;
    const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
    yield* registry.register(makeCoordinatorQueuesReseedProvider(queues));
  }),
);

const layerCoordinatorQueueEventBusBridge = Layer.effectDiscard(
  Effect.gen(function* () {
    const eventBus = yield* OrchestrationEventBus.OrchestrationEventBus;
    const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
    yield* eventBus.registerExternalEventListener((event) => {
      const externalEvent = toCoordinatorExternalEvent(event);
      if (externalEvent === null) return Effect.void;
      return queues.onExternalEvent(externalEvent).pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Failed to forward orchestration bus event to coordinator queues", {
                eventType: event.type,
                busEventId: event.busEventId,
                cause: Cause.pretty(cause),
              }),
        ),
      );
    });
  }),
);

export const layer = Layer.mergeAll(
  layerThreadConstitutionReseedProvider,
  layerCoordinatorQueueReseedProvider,
  layerCoordinatorQueueEventBusBridge,
);

import {
  effectiveThreadSettlePolicy,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import { isPullRequestWatchTask } from "@deva/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ownsOpenPullRequest } from "../sourceControl/threadPullRequests.ts";
import { quoteSlashCommands } from "./ContextHandoffDelivery.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export const QUIET_SETTLE_AFTER_MS = 60 * 60 * 1_000;

const MAX_NAMED_CHILDREN = 5;
const MAX_TITLE_BYTES = 40;

/** Each text has at most 52 characters, so that a note with five lines stays below 600 bytes. */
const REASONS = {
  question: "has an open question. Answer or dismiss it.",
  child: "has an open child. Settle that child first.",
  wait: "has an open wait. Resolve or cancel it.",
  schedule: "has its own schedule. End it if the work is done.",
  queue: "has queued messages. Send or cancel them.",
  pullRequest: "has an open pull request. Get it merged or closed.",
  watch: "watches a pull request. End the watch if it is done.",
  background: "runs background work. Stop it if it is done.",
  terminal: "runs a program in its terminal. Stop it if done.",
  files: "has files that are not in a commit. Save them.",
  explicit: "is finished. Settle it or give it work.",
  completed: "is settled. Read its result if you need it.",
  failed: "failed and is settled. Read its error if needed.",
  stopped: "was stopped and is settled. Read it if needed.",
} as const;
type Reason = keyof typeof REASONS;

/** The last check of a quiet thread, with the hold that no stored row shows. */
export interface QuietCheck {
  readonly runId: RunId;
  readonly atMs: number;
  readonly hold?: "files" | "terminal";
}

/** The holds that need the thread itself. SQL finds all others. */
function holdOf(shell: OrchestrationV2ThreadShell, found: QuietCheck["hold"]): Reason | null {
  const tasks = shell.pendingBackgroundTasks ?? [];
  if (ownsOpenPullRequest(shell)) return "pullRequest";
  if (tasks.some(isPullRequestWatchTask)) return "watch";
  if (tasks.length > 0) return "background";
  return found ?? (effectiveThreadSettlePolicy(shell) === "explicit" ? "explicit" : null);
}

function shortTitle(title: string): string {
  const text = quoteSlashCommands(title.replaceAll(/\s+/g, " ").trim());
  if (Buffer.byteLength(text) <= MAX_TITLE_BYTES) return text;
  // A cut inside a character ends in replacement characters.
  const cut = Buffer.from(text)
    .subarray(0, MAX_TITLE_BYTES - 3)
    .toString();
  return `${cut.replace(/\uFFFD+$/, "")}…`;
}

/** The finished children that stay open, or that the hour settled before the parent got the result. */
export class QuietChildren extends Context.Service<
  QuietChildren,
  {
    /** The sweep writes the checks, and the note reads them. */
    readonly checks: Map<ThreadId, QuietCheck>;
    /** The note for an ordinary turn, or an empty text. A failed read stops no turn. */
    readonly note: (input: {
      readonly parentId: ThreadId;
      readonly runId: RunId;
      /** The request of the last ordinary turn. The note of that turn was written after it. */
      readonly previousTurnAt: DateTime.Utc | null;
      /** A line in a prompt that the provider did not get comes again. */
      readonly deliveredRunIds: ReadonlySet<RunId>;
    }) => Effect.Effect<string>;
  }
>()("deva/orchestration-v2/QuietChildren") {}

const readOrNothing = Effect.catchCause((cause) =>
  Effect.logWarning("Failed to read the finished children", { cause }).pipe(Effect.as("")),
);

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const checks = new Map<ThreadId, QuietCheck>();
  const toldIn = new Map<string, RunId>();
  const reasonOf = Effect.fnUntraced(function* (child: ProjectionStore.FinishedChild) {
    if (child.state === "settled") {
      const { runStatus } = child;
      return runStatus === "completed" || runStatus === "failed" ? runStatus : "stopped";
    }
    const policy = effectiveThreadSettlePolicy(child);
    if (policy === "immune" || (policy === "explicit" && child.state === "child")) return null;
    if (child.state !== null) return child.state;
    const shell = yield* projections.getThreadShell(child.threadId);
    return shell && holdOf(shell, checks.get(child.threadId)?.hold);
  });
  return QuietChildren.of({
    checks,
    note: Effect.fn("QuietChildren.note")(function* ({ parentId, ...turn }) {
      const children = yield* projections.getFinishedChildren(parentId, {
        endedBefore: DateTime.subtract(yield* DateTime.now, {
          milliseconds: QUIET_SETTLE_AFTER_MS,
        }),
        settledAfter: turn.previousTurnAt,
      });
      const lines = yield* Effect.forEach(children, (child) =>
        Effect.map(reasonOf(child), (reason) => {
          const key = [parentId, child.threadId, child.runId, reason].join("\0");
          const told = toldIn.get(key);
          return reason === null || (told !== undefined && turn.deliveredRunIds.has(told))
            ? []
            : [{ key, text: `- "${shortTitle(child.title)}" ${REASONS[reason]}` }];
        }),
      );
      const all = lines.flat();
      if (all.length === 0) return "";
      const named = all.slice(0, MAX_NAMED_CHILDREN);
      const rest = all.length - named.length;
      for (const { key } of named) toldIn.set(key, turn.runId);
      return [
        "Server note. Your children that ended over an hour ago:",
        ...named.map(({ text }) => text),
        ...(rest === 0 ? [] : [`- and ${rest} more, see deva_thread_list.`]),
      ].join("\n");
    }, readOrNothing),
  });
});

export const layer = Layer.effect(QuietChildren, make);

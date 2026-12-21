import { errorDisplayMessage } from "@deva/client-runtime/errors";
import type { AtomCommandResult } from "@deva/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import * as ThreadUndo from "@deva/client-runtime/state/thread-undo";
import * as Cause from "effect/Cause";
import { type M, msg, part, plural } from "gt-react-native";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { showThreadUndoNotice } from "./thread-undo-notice";

type ThreadRequest<Input> = {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly input: Input;
};

export interface ClearAwayUpdatesCommands {
  readonly ack?: (
    request: ThreadRequest<{ digestId: string }>,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly visit: (
    request: ThreadRequest<{
      readonly threadId: EnvironmentThreadShell["id"];
      readonly visitedAt: EnvironmentThreadShell["updatedAt"];
    }>,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly markUnread: (
    request: ThreadRequest<{ readonly threadId: EnvironmentThreadShell["id"] }>,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly alert: (title: string, message: string) => void;
  readonly m: M;
}

function failureText(cause: Cause.Cause<unknown>, fallback: string, m: M): string {
  const error = Cause.squash(cause);
  return error instanceof Error
    ? (errorDisplayMessage(error, m) ?? (error.message.trim() || fallback))
    : fallback;
}

/**
 * The read watermark for a cleared thread. Server times avoid device clock skew,
 * which could leave the watermark before the completion and keep the update unseen.
 */
export function clearedVisitedAt(thread: EnvironmentThreadShell) {
  const completedAt = thread.latestRun?.completedAt;
  if (!completedAt) return thread.updatedAt;
  return Date.parse(completedAt) > Date.parse(thread.updatedAt) ? completedAt : thread.updatedAt;
}

function uniqueThreads(threads: ReadonlyArray<EnvironmentThreadShell>) {
  const seen = new Set<string>();
  return threads.filter((thread) => {
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function reportFailures(
  commands: ClearAwayUpdatesCommands,
  failures: ReadonlyArray<string>,
  verb: "clear" | "restore",
) {
  const count = failures.length;
  if (count === 0) return;
  const { m } = commands;
  const title =
    verb === "clear"
      ? m(
          msg`${plural(
            { count },
            {
              one: part`Could not clear ${{ count }} update`,
              other: part`Could not clear ${{ count }} updates`,
            },
          )}`,
        )
      : m(
          msg`${plural(
            { count },
            {
              one: part`Could not restore ${{ count }} update`,
              other: part`Could not restore ${{ count }} updates`,
            },
          )}`,
        );
  commands.alert(title, failures[0]!);
}

async function restoreAwayUpdates(
  commands: ClearAwayUpdatesCommands,
  threads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const { m } = commands;
  const failures: string[] = [];
  await Promise.all(
    threads.map(async (thread) => {
      const result = await commands.markUnread({
        environmentId: thread.environmentId,
        input: { threadId: thread.id },
      });
      if (result._tag === "Failure") {
        failures.push(
          failureText(result.cause, m(msg("The thread could not be marked unread.")), m),
        );
      }
    }),
  );
  reportFailures(commands, failures, "restore");
}

/**
 * Marks every away update as visited, in parallel, and offers an undo that marks
 * the cleared threads unread again. Returns the number of threads cleared.
 */
export async function clearAwayUpdates(
  commands: ClearAwayUpdatesCommands,
  inputThreads: ReadonlyArray<EnvironmentThreadShell>,
  digests: readonly {
    environmentId: EnvironmentThreadShell["environmentId"];
    digestId: string;
    canAck: boolean;
  }[] = [],
) {
  const { m } = commands;
  const failures: string[] = [];
  await Promise.all(
    digests.map(async ({ environmentId, digestId, canAck }) => {
      if (!canAck) return;
      const result = await commands.ack?.({ environmentId, input: { digestId } });
      if (result?._tag === "Failure")
        failures.push(failureText(result.cause, m(msg("Try again.")), m));
    }),
  );
  const threads = uniqueThreads(inputThreads);
  const sequence = ThreadUndo.nextSequence();
  const cleared: Array<{
    readonly thread: EnvironmentThreadShell;
    readonly claim: ReturnType<typeof ThreadUndo.begin>;
  }> = [];
  await Promise.all(
    threads.map(async (thread) => {
      const claim = ThreadUndo.begin("visit", scopedThreadKey(thread.environmentId, thread.id));
      const result = await commands.visit({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, visitedAt: clearedVisitedAt(thread) },
      });
      if (result._tag === "Failure") {
        claim.finish();
        failures.push(failureText(result.cause, m(msg("The thread could not be marked read.")), m));
        return;
      }
      cleared.push({ thread, claim });
    }),
  );
  reportFailures(commands, failures, "clear");
  const current = cleared.filter((entry) => entry.claim.isCurrent());
  if (current.length === 0) return cleared.length;
  let restorable = current;
  showThreadUndoNotice({
    action: "Cleared",
    count: current.length,
    sequence,
    claim: {
      isCurrent: () => current.some((entry) => entry.claim.isCurrent()),
      finish: () => {
        restorable = current.filter((entry) => entry.claim.isCurrent());
        for (const entry of current) entry.claim.finish();
      },
    },
    undo: () =>
      restoreAwayUpdates(
        commands,
        restorable.map((entry) => entry.thread),
      ),
  });
  return cleared.length;
}

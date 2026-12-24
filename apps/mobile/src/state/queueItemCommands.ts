import {
  queueCommandSlowDelay,
  queueItemOutcome,
  type QueueItemAttempt,
  type QueueItemCommand,
  type QueueItemOutcome,
} from "@deva/client-runtime/state/queue-item-command";
import {
  isAtomCommandOutcomeUnknown,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type { CoordinatorQueueSnapshot } from "@deva/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { runExclusive } from "./queueItemsInFlight";

interface TrackedCommand extends QueueItemCommand {
  /** Ends the check of a lost reply when a new tap takes its place. */
  readonly check: AbortController;
}

// Outlives the cards, so a card that mounts again shows the same command and the same clock.
export const queueItemCommandsAtom = Atom.make<ReadonlyMap<string, TrackedCommand>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-queue-item-commands"),
);

/** Turns true when the card must explain the wait. Its timer stops with the last card. */
export const queueCommandSlowAtom = Atom.family((startedAt: number) =>
  Atom.make((get): boolean => {
    const delay = queueCommandSlowDelay(startedAt, Date.now());
    if (delay === 0) return true;
    const timer = setTimeout(() => get.setSelf(true), delay);
    get.addFinalizer(() => clearTimeout(timer));
    return false;
  }).pipe(Atom.withLabel("mobile-queue-command-slow")),
);

export interface QueueItemRun<A, E> {
  /** Every item that the command changes. */
  readonly keys: readonly string[];
  readonly attempt: QueueItemAttempt;
  readonly execute: () => Promise<AtomCommandResult<A, E>>;
  /** Reads the queues of the thread from the server until `until` returns true. */
  readonly follow: (
    until: (snapshot: CoordinatorQueueSnapshot) => boolean,
    signal: AbortSignal,
  ) => Promise<unknown>;
  /** The item is still open after a failure. The controls are back, and the check goes on. */
  readonly onUnconfirmed?: (failure: AtomCommandResult<A, E>) => void;
}

export type QueueItemRunResult<A, E> =
  | { readonly kind: "reply"; readonly result: AtomCommandResult<A, E> }
  | {
      readonly kind: "checked";
      readonly outcome: Exclude<QueueItemOutcome, { readonly kind: "open" }>;
    };

/**
 * Runs one command of an item and keeps its state for every card. When the reply is lost, the
 * server state decides the result. It never sends again. Returns null when other work holds an
 * item, or when a later tap took over.
 */
export async function runQueueItemCommand<A, E>(
  registry: AtomRegistry.AtomRegistry,
  run: QueueItemRun<A, E>,
): Promise<QueueItemRunResult<A, E> | null> {
  const before = registry.get(queueItemCommandsAtom);
  const previous = [...new Set(run.keys.flatMap((key) => before.get(key) ?? []))];
  if (previous.some((command) => command.phase !== "unconfirmed")) return null;
  // The new command also takes over the other items of a batch whose result is still unknown.
  const keys = [
    ...new Set([
      ...run.keys,
      ...[...before].flatMap(([key, command]) => (previous.includes(command) ? [key] : [])),
    ]),
  ];
  const check = new AbortController();
  const command: TrackedCommand = {
    startedAt: Date.now(),
    phase: "running",
    attempts: [...previous.flatMap((entry) => entry.attempts), run.attempt],
    check,
  };
  const show = (phase: TrackedCommand["phase"] | null) => {
    const next = new Map(registry.get(queueItemCommandsAtom));
    for (const key of keys) {
      if (phase === null) next.delete(key);
      else next.set(key, { ...command, phase });
    }
    registry.set(queueItemCommandsAtom, next);
  };

  let unknown = false;
  const result = await runExclusive(registry, keys, async () => {
    for (const entry of previous) entry.check.abort();
    show("running");
    let settled = false;
    try {
      const reply = await run.execute();
      // A refusal of a second tap can mean that the first one won.
      unknown =
        isAtomCommandOutcomeUnknown(reply) || (reply._tag === "Failure" && previous.length > 0);
      settled = true;
      return reply;
    } finally {
      show(settled && unknown ? "checking" : null);
    }
  });
  if (result === null) return null;
  if (!unknown) return { kind: "reply", result };

  let outcome: QueueItemOutcome = { kind: "open" };
  let unconfirmed = false;
  await run.follow((snapshot) => {
    if (check.signal.aborted) return true;
    outcome = queueItemOutcome(command.attempts, snapshot);
    if (outcome.kind !== "open") return true;
    if (!unconfirmed) {
      unconfirmed = true;
      show("unconfirmed");
      run.onUnconfirmed?.(result);
    }
    return false;
  }, check.signal);
  if (check.signal.aborted) return null;
  show(null);
  const final = outcome as QueueItemOutcome;
  // The check itself failed, so only the failure of the command is known.
  return final.kind === "open" ? { kind: "reply", result } : { kind: "checked", outcome: final };
}

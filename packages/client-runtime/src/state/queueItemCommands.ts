// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- The clock of a card and the retry window run in the client, outside an Effect runtime.
import {
  isQueueCommandLocked,
  queueCommandSlowDelay,
  queueItemDelivery,
  queueItemOutcome,
  type QueueItemAttempt,
  type QueueItemCommand,
  type QueueItemOutcome,
} from "./queueItemCommand.ts";
import { isAtomCommandOutcomeUnknown, type AtomCommandResult } from "./runtime.ts";
import type { CoordinatorNeedsYouItem, CoordinatorQueueSnapshot } from "@deva/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { runExclusive } from "./queueItemsInFlight.ts";

interface TrackedCommand extends QueueItemCommand {
  readonly id: number;
  readonly hidden?: boolean;
  readonly itemKeys: readonly string[];
  /** Ends the check of a lost reply when later taps took over all of its items. */
  readonly check: AbortController;
}

// Outlives the cards, so a card that mounts again shows the same command and the same clock.
export const queueItemCommandsAtom = Atom.make<ReadonlyMap<string, TrackedCommand>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("queue-item-commands"),
);

/** Turns true when the card must explain the wait. Its timer stops with the last card. */
export const queueCommandSlowAtom = Atom.family((startedAt: number) =>
  Atom.make((get): boolean => {
    const delay = queueCommandSlowDelay(startedAt, Date.now());
    if (delay === 0) return true;
    const timer = setTimeout(() => get.setSelf(true), delay);
    get.addFinalizer(() => clearTimeout(timer));
    return false;
  }).pipe(Atom.withLabel("queue-command-slow")),
);

/** The server lets a retry claim a delivery that stays pending for this time. */
const RETRY_PENDING_MS = 120_000;

let lastCommandId = 0;

export interface QueueItemRun<A, E> {
  /** Every item that the command changes. */
  readonly items: ReadonlyArray<{ readonly id: string; readonly key: string }>;
  /** Finds the command for a form after the server closed its items. */
  readonly formKey?: string;
  readonly attempt: QueueItemAttempt;
  readonly execute: () => Promise<AtomCommandResult<A, E>>;
  /** Reads the queues of the thread from the server until `until` returns true. */
  readonly follow: (
    until: (snapshot: CoordinatorQueueSnapshot) => boolean,
    signal: AbortSignal,
  ) => Promise<unknown>;
  /** The item is still open after a failure. The controls are back, and the check goes on. */
  readonly onUnconfirmed?: (failure: AtomCommandResult<A, E>) => void;
  /** The delivery to the agent ended after the run already gave its result. */
  readonly onDelivery?: (item: CoordinatorNeedsYouItem) => void;
}

export type QueueItemRunResult<A, E> =
  | { readonly kind: "reply"; readonly result: AtomCommandResult<A, E> }
  | {
      readonly kind: "checked";
      readonly outcome: Exclude<QueueItemOutcome, { readonly kind: "open" | "delivering" }>;
    };

/**
 * Runs one command of an item and keeps its state for every card. When the reply is lost, the
 * server state decides the result. It never sends again. A later tap takes over only its own
 * items, and the check of the other ones goes on. Returns null when other work holds an item, or
 * when later taps took over all of them.
 */
export async function runQueueItemCommand<A, E>(
  registry: AtomRegistry.AtomRegistry,
  run: QueueItemRun<A, E>,
): Promise<QueueItemRunResult<A, E> | null> {
  const commands = () => registry.get(queueItemCommandsAtom);
  const before = commands();
  const itemKeys = run.items.map(({ key }) => key);
  const runKeys = run.formKey === undefined ? itemKeys : [...itemKeys, run.formKey];
  if (runKeys.some((key) => isQueueCommandLocked(before.get(key)?.phase ?? "unconfirmed"))) {
    return null;
  }
  const previous = [
    ...new Map(
      itemKeys.flatMap((key) => {
        const entry = before.get(key);
        return entry ? [[entry.id, entry] as const] : [];
      }),
    ).values(),
  ];
  // A command without items of its own is over. The new one takes its form key too.
  const replaced = previous.filter((entry) =>
    entry.itemKeys.every((key) => itemKeys.includes(key) || before.get(key)?.id !== entry.id),
  );
  const keys = [
    ...new Set([
      ...runKeys,
      ...[...before].flatMap(([key, { id }]) =>
        replaced.some((entry) => entry.id === id) ? [key] : [],
      ),
    ]),
  ];
  const command: TrackedCommand = {
    id: ++lastCommandId,
    itemKeys,
    startedAt: Date.now(),
    phase: "running",
    attempts: [...previous.flatMap((entry) => entry.attempts), run.attempt],
    check: new AbortController(),
  };
  /** Changes only the entries that no later command took over. */
  const show = (phase: TrackedCommand["phase"] | null, hidden = false) =>
    registry.set(
      queueItemCommandsAtom,
      new Map(
        [...commands()].flatMap(([key, entry]) => {
          if (entry.id !== command.id) return [[key, entry] as const];
          return phase === null ? [] : [[key, { ...entry, phase, hidden }] as const];
        }),
      ),
    );

  let unknown = false;
  const result = await runExclusive(registry, keys, async () => {
    registry.set(
      queueItemCommandsAtom,
      new Map([...commands(), ...keys.map((key) => [key, command] as const)]),
    );
    for (const entry of replaced) entry.check.abort();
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

  const ownIds = () =>
    new Set(
      run.items.flatMap(({ id, key }) => (commands().get(key)?.id === command.id ? [id] : [])),
    );
  return new Promise((resolve) => {
    let shown: TrackedCommand["phase"] = "checking";
    let delivering: CoordinatorNeedsYouItem["id"] | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const wait = (phase: TrackedCommand["phase"]) => {
      if (shown !== phase) show(phase);
      shown = phase;
      return false;
    };
    void run
      .follow((snapshot) => {
        if (delivering !== null) {
          const item = snapshot.needsYou.find((entry) => entry.id === delivering);
          if (item?.steerStatus === "pending") return false;
          if (item) run.onDelivery?.(item);
          return true;
        }
        const own = ownIds();
        if (own.size === 0) return true;
        const outcome = queueItemOutcome(command.attempts, snapshot, own, shown === "delivering");
        if (outcome.kind === "delivering") {
          // Hide the sign but keep ownership until delivery ends or another tap takes over.
          retryTimer ??= setTimeout(() => show("delivering", true), RETRY_PENDING_MS);
          return wait("delivering");
        }
        if (outcome.kind === "open") {
          if (shown === "checking") run.onUnconfirmed?.(result);
          return wait("unconfirmed");
        }
        show(null);
        resolve({ kind: "checked", outcome });
        // The retry window does not end delivery. A late failure still needs its Retry.
        const item = queueItemDelivery(outcome);
        if (item?.steerStatus !== "pending") return true;
        delivering = item.id;
        return false;
      }, command.check.signal)
      .then(() => {
        clearTimeout(retryTimer);
        // The check itself ended, so only the failure of the command is known. After a result this
        // changes nothing.
        const left = ownIds().size > 0;
        show(null);
        resolve(left && shown !== "delivering" ? { kind: "reply", result } : null);
      });
  });
}

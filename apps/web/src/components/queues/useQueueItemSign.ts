import {
  isQueueCommandLocked,
  queueItemCommandView,
  type QueueItemAttempt,
  type QueueItemCommandView,
} from "@deva/client-runtime/state/queue-item-command";
import {
  queueCommandSlowAtom,
  queueItemCommandsAtom,
} from "@deva/client-runtime/state/queue-item-commands";
import type { EnvironmentId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { use } from "react";

import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";

const NOT_SLOW = Atom.make(false);

export interface QueueItemSign extends QueueItemCommandView {
  readonly attempt: QueueItemAttempt;
  /** Every item that the command holds now. */
  readonly itemKeys: readonly string[];
}

/** What each card of these items shows: the command that holds one of them, else the newest. */
export function useQueueItemSign(
  environmentId: EnvironmentId,
  itemKeys: readonly string[],
): QueueItemSign | null {
  const m = useMessages();
  const { global } = use(CoordinatorQueuesRuntimeContext);
  // The selectors keep a long list still while a command of another card runs.
  const command = useAtomValue(queueItemCommandsAtom, (commands) => {
    const shown = itemKeys
      .flatMap((key) => commands.get(key) ?? [])
      .filter(({ hidden }) => !hidden)
      .toSorted((a, b) => b.id - a.id);
    return shown.find(({ phase }) => isQueueCommandLocked(phase)) ?? shown[0];
  });
  const heldKeys = useAtomValue(queueItemCommandsAtom, (commands) =>
    command
      ? [...commands].flatMap(([key, { id }]) => (id === command.id ? [key] : [])).join("\n")
      : "",
  );
  const connected = useAtomValue(global.connectedAtom(environmentId));
  const slow = useAtomValue(
    command?.phase === "running" ? queueCommandSlowAtom(command.startedAt) : NOT_SLOW,
  );
  if (!command) return null;
  const view = queueItemCommandView(command, { connected, slow });
  return {
    ...view,
    line: view.line === null ? null : m(view.line),
    attempt: command.attempts.at(-1)!,
    itemKeys: heldKeys.split("\n"),
  };
}

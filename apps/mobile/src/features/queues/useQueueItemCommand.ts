import {
  isQueueCommandLocked,
  QUEUE_ACTION_BUSY_LABELS,
  queueItemCommandView,
  type QueueItemCommand,
  type QueueItemCommandView,
} from "@deva/client-runtime/state/queue-item-command";
import type { EnvironmentId, ThreadId } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { useContext, useEffect } from "react";
import { AccessibilityInfo } from "react-native";

import { coordinatorQueuesEnvironment, queueConnectedAtom } from "../../state/coordinatorQueues";
import {
  queueItemCommandsAtom,
  queueCommandSlowAtom,
  runQueueItemCommand,
  type QueueItemRun,
} from "@deva/client-runtime/state/queue-item-commands";
import { inFlightAtom } from "@deva/client-runtime/state/queue-items-in-flight";
import { useAtomCommand } from "../../state/use-atom-command";

const NOT_SLOW = Atom.make(false);
const MAX_SPOKEN = 20;
const spokenAtom = Atom.make<readonly string[]>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-queue-spoken"),
);

export function speak(text: string) {
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
}

/** Speaks each text one time for one event, also when two cards or a new mount show it. */
export function useSpokenOnce(event: string | number | null, text: string | null) {
  const registry = useContext(RegistryContext);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- speaks committed changes through the platform screen reader
  useEffect(() => {
    if (event === null || !text) return;
    const key = JSON.stringify([event, text]);
    const spoken = registry.get(spokenAtom);
    if (spoken.includes(key)) return;
    registry.set(spokenAtom, [...spoken, key].slice(-MAX_SPOKEN));
    speak(text);
  }, [registry, event, text]);
}

export interface QueueItemSign extends QueueItemCommandView {
  readonly busyLabel: string;
}

/** The first command that one of the keys has. */
export function useQueueItemCommand(keys: readonly string[]): QueueItemCommand | null {
  return useAtomValue(
    queueItemCommandsAtom,
    (commands) =>
      keys.map((key) => commands.get(key)).find((command) => command && !command.hidden) ?? null,
  );
}

/** True while a command holds one of the keys, or while the result of a lost reply is unknown. */
export function useQueueItemsLocked(keys: readonly string[]): boolean {
  const held = useAtomValue(inFlightAtom, (all) => keys.some((key) => all.has(key)));
  const checking = useAtomValue(queueItemCommandsAtom, (commands) =>
    keys.some((key) => isQueueCommandLocked(commands.get(key)?.phase ?? "unconfirmed")),
  );
  return held || checking;
}

/** What a card shows for the command, in the language of the user. It also speaks each change. */
export function useQueueItemSign(
  environmentId: EnvironmentId,
  command: QueueItemCommand | null,
): QueueItemSign | null {
  const m = useMessages();
  const connected = useAtomValue(queueConnectedAtom(environmentId));
  const slow = useAtomValue(
    command?.phase === "running" ? queueCommandSlowAtom(command.startedAt) : NOT_SLOW,
  );
  const view = command ? queueItemCommandView(command, { connected, slow }) : null;
  const sign = view
    ? {
        ...view,
        busyLabel: m(QUEUE_ACTION_BUSY_LABELS[view.action]),
        line: view.line === null ? null : m(view.line),
      }
    : null;
  useSpokenOnce(command?.startedAt ?? null, sign && (sign.line ?? sign.busyLabel));
  return sign;
}

/** Starts a command whose state belongs to the items, not to the card. */
export function useRunQueueItemCommand(environmentId: EnvironmentId, threadId: ThreadId) {
  const registry = useContext(RegistryContext);
  const follow = useAtomCommand(coordinatorQueuesEnvironment.followThreadQueue, {
    reportFailure: false,
  });
  return <A, E>(run: Omit<QueueItemRun<A, E>, "follow">) =>
    runQueueItemCommand(registry, {
      ...run,
      follow: (until, signal) => follow({ environmentId, threadId, until }, { signal }),
    });
}

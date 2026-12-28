import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { sentQueueText } from "@deva/client-runtime/state/thread-workflows";
import { CommandId, type EnvironmentId, type RunId, type ThreadId } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useContext, useState } from "react";
import { AccessibilityInfo } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { queueConnectedAtom } from "../../state/coordinatorQueues";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";

type SendAllText = ReturnType<typeof sentQueueText>;
type SendAllState =
  /** `runIds`: the messages that waited at the tap, so later ones do not change the progress. */
  | { readonly phase: "sending"; readonly runIds: ReadonlySet<RunId> }
  | { readonly phase: "done"; readonly text: SendAllText; readonly at: number };

const RESEND_DELAY_MS = 1_000;

/** The server goes on when the sheet closes, so the state of a call lives outside the sheet. */
const sendAllAtom = Atom.make<Readonly<Record<string, SendAllState>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-send-all-queued"),
);

function setSendAll(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  next: SendAllState | null,
): void {
  const { [key]: _old, ...others } = registry.get(sendAllAtom);
  registry.set(sendAllAtom, next === null ? others : { ...others, [key]: next });
}

/** Only the start and the end. The progress changes with each message, too often to hear it. */
function announce(text: string): void {
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
}

function connected(registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) {
  const atom = queueConnectedAtom(environmentId);
  return new Promise<void>((resolve) => {
    let stop: (() => void) | null = null;
    const check = (isConnected: boolean) => {
      if (!isConnected) return;
      stop?.();
      resolve();
    };
    stop = registry.subscribe(atom, check);
    check(registry.get(atom));
  });
}

/** "Send all" of one thread: one call at a time, and one sentence when the server is done. */
export function useSendAllQueued(target: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const send = useAtomCommand(orchestrationEnvironment.sendQueuedMessages, {
    reportFailure: false,
  });
  const key = scopedThreadKey(target.environmentId, target.threadId);
  const state = useAtomValue(sendAllAtom)[key];
  const [openedAt] = useState(() => Date.now());

  const sendAll = async (runIds: ReadonlyArray<RunId>) => {
    if (registry.get(sendAllAtom)[key]?.phase === "sending") return;
    const set = (next: SendAllState | null) => setSendAll(registry, key, next);
    set({ phase: "sending", runIds: new Set(runIds) });
    announce(m(msg("The messages are being sent.")));
    const call = {
      environmentId: target.environmentId,
      input: { commandId: CommandId.make(uuidv4()), threadId: target.threadId },
    };
    let result = await send(call);
    let replyLost = false;
    // The same `commandId` sends nothing twice. If the first call never arrived, this one works.
    while (
      isAtomCommandOutcomeUnknown(result) ||
      (replyLost &&
        result._tag === "Failure" &&
        !registry.get(queueConnectedAtom(target.environmentId)))
    ) {
      replyLost = true;
      await connected(registry, target.environmentId);
      await new Promise((resolve) => setTimeout(resolve, RESEND_DELAY_MS));
      result = await send(call);
    }
    if (result._tag === "Success") {
      const { sent, started, stoppedBy } = result.value;
      // A repeated call answers at once, and the first one can still run.
      const firstCallArrived = replyLost && sent === 0 && !started && stoppedBy === undefined;
      const text = firstCallArrived
        ? msg("The connection was lost for a moment. The server can still be sending.")
        : sentQueueText(result.value);
      announce(m(text));
      set({ phase: "done", at: Date.now(), text });
      return;
    }
    set(null);
    Dialog.alert(
      m(msg("Could not send the messages")),
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
    );
  };

  return {
    /** The messages of the running call, or null. */
    sending: state?.phase === "sending" ? state.runIds : null,
    /** An answer from before this sheet opened can describe an old turn, so it does not show. */
    result: state?.phase === "done" && state.at >= openedAt ? state.text : null,
    sendAll,
  };
}

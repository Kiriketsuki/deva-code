import { readableErrorReason } from "@deva/client-runtime/errors";
import { scopedThreadKey } from "@deva/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { sentQueueText } from "@deva/client-runtime/state/thread-workflows";
import { CommandId, type RunId, type ScopedThreadRef } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { msg, useMessages } from "gt-react";
import { useContext } from "react";

import { randomUUID } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

/** The messages of each running call. It outlives the control, which can show another thread. */
const sendingAtom = Atom.make<Readonly<Record<string, ReadonlySet<RunId> | null>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-send-all-queued"),
);

/** "Send all" of one thread: one call at a time, and one sentence when the server is done. */
export function useSendAllQueued(threadRef: ScopedThreadRef) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const send = useAtomCommand(orchestrationEnvironment.sendQueuedMessages, {
    reportFailure: false,
  });
  const key = scopedThreadKey(threadRef);
  const sending = useAtomValue(sendingAtom)[key] ?? null;
  const sendAll = async (runIds: ReadonlyArray<RunId>) => {
    if (registry.get(sendingAtom)[key]) return;
    registry.set(sendingAtom, { ...registry.get(sendingAtom), [key]: new Set(runIds) });
    const result = await send({
      environmentId: threadRef.environmentId,
      input: { commandId: CommandId.make(randomUUID()), threadId: threadRef.threadId },
    });
    registry.set(sendingAtom, { ...registry.get(sendingAtom), [key]: null });
    if (result._tag === "Success") {
      toastManager.add({
        type: result.value.stoppedBy === undefined ? "success" : "info",
        title: m(sentQueueText(result.value)),
      });
    } else if (isAtomCommandOutcomeUnknown(result)) {
      toastManager.add({
        type: "info",
        title: m(msg("The connection was lost. The server can still be sending.")),
      });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not send the messages")),
        description:
          readableErrorReason(squashAtomCommandFailure(result), threadRef.threadId, m) ??
          m(msg("An error occurred.")),
      });
    }
  };
  return { sending, sendAll };
}

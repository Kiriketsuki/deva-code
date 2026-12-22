import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { isCoordinatorQueueConflictError } from "@deva/client-runtime/state/coordinator-queue-items";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type { CoordinatorQueuesRetrySteerInput, EnvironmentId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { use, useRef, useState } from "react";

import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { useAtomCommand } from "../../state/use-atom-command";
import { QueueNoticeContext } from "./queueNotice";

interface QueueCommandCopy {
  readonly done: string;
  readonly failed: string;
  readonly conflict?: { readonly message: string; readonly description: string };
  /** Offers the same command again in the failure notice. */
  readonly onRetry?: () => void;
}

/** Runs one card command at a time and reports its result in the screen's notice. */
export function useQueueCommand() {
  const gt = useGT();
  const m = useMessages();
  const notify = use(QueueNoticeContext);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const run = async <A, E>(
    attempt: () => Promise<AtomCommandResult<A, E>>,
    copy: QueueCommandCopy,
  ): Promise<A | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setPending(true);
    const result = await attempt();
    inFlight.current = false;
    setPending(false);
    if (result._tag === "Success") {
      notify({ message: copy.done });
      return result.value;
    }
    if (isAtomCommandInterrupted(result)) return null;
    const error = squashAtomCommandFailure(result);
    if (copy.conflict && isCoordinatorQueueConflictError(error)) notify(copy.conflict);
    else
      notify({
        message: copy.failed,
        description: errorDisplayMessage(error, m) ?? gt`Please try again.`,
        tone: "danger",
        ...(copy.onRetry ? { onRetry: copy.onRetry } : {}),
      });
    return null;
  };
  return { pending, run };
}

export function useQueueSteerRetry(environmentId: EnvironmentId) {
  const gt = useGT();
  const notify = use(QueueNoticeContext);
  const canRetry = useAtomValue(queues.retrySteer.permissionAtom(environmentId));
  const retrySteer = useAtomCommand(queues.retrySteer, { reportFailure: false });
  const { pending, run } = useQueueCommand();
  const retry = async (input: CoordinatorQueuesRetrySteerInput) => {
    const wait = input.targetKind === "wait";
    const onRetry = () => void retry(input);
    const value = await run(() => retrySteer({ environmentId, input }), {
      done: wait ? gt`Wake retried` : gt`Steer retried`,
      failed: wait ? gt`Unable to retry wake` : gt`Unable to retry steer`,
      onRetry,
    });
    if (value === null) return;
    const [status, error] =
      value.targetKind === "wait"
        ? [value.wait.wakeStatus, value.wait.wakeError]
        : value.targetKind === "decision"
          ? [value.decision.steerStatus, value.decision.steerError]
          : [value.item.steerStatus, value.item.steerError];
    // The command can succeed while the delivery fails again.
    if (status === "failed") {
      notify({
        message: wait ? gt`Unable to retry wake` : gt`Unable to retry steer`,
        description: error ?? undefined,
        tone: "danger",
        onRetry,
      });
    }
  };
  return { canRetry: canRetry && !pending, retry };
}

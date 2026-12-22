import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { isCoordinatorQueueConflictError } from "@deva/client-runtime/state/coordinator-queue-items";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type {
  CoordinatorQueuesRetrySteerInput,
  CoordinatorQueuesRetrySteerResult,
  CoordinatorSteerStatus,
  EnvironmentId,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";

import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { queueItemKey, useExclusiveCommand } from "../../state/queueItemsInFlight";
import { useAtomCommand } from "../../state/use-atom-command";
import { QueueNoticeContext } from "./queueNotice";

interface QueueCommandCopy<A> {
  readonly done: string;
  readonly failed: string;
  readonly conflict?: { readonly message: string; readonly description: string };
  /** A command succeeds when the server saves it. The delivery to the agent can still fail. */
  readonly delivery: (value: A) => CoordinatorSteerStatus;
}

export interface QueueItemIdentity {
  readonly environmentId: EnvironmentId;
  readonly target: CoordinatorQueuesRetrySteerInput;
  readonly name: string;
  /** Keeps the card on screen, because its Retry is the only way to deliver the change. */
  readonly onUndelivered: () => void;
}

/** Announces a saved change by what the agent got. */
export function useDeliveryNotice(item: Pick<QueueItemIdentity, "name" | "onUndelivered">) {
  const gt = useGT();
  const notify = use(QueueNoticeContext);
  return (status: CoordinatorSteerStatus, done: string) => {
    if (status !== "failed") {
      notify({ message: done });
      return;
    }
    notify({
      message: gt`Saved, but the agent did not get it`,
      description: item.name,
      tone: "danger",
    });
    item.onUndelivered();
  };
}

/**
 * The commands of one item. They share one guard, so a retry and an override of the same item
 * never run together, also after the card or the sheet unmounts.
 */
export function useQueueCommand(item: QueueItemIdentity) {
  const gt = useGT();
  const m = useMessages();
  const notify = use(QueueNoticeContext);
  const announce = useDeliveryNotice(item);
  const allowRetry = useAtomValue(queues.retrySteer.permissionAtom(item.environmentId));
  const retrySteer = useAtomCommand(queues.retrySteer, { reportFailure: false });
  const { pending, exclusive } = useExclusiveCommand(queueItemKey(item.environmentId, item.target));

  const run = async <A, E>(
    attempt: () => Promise<AtomCommandResult<A, E>>,
    copy: QueueCommandCopy<A>,
  ): Promise<boolean> => {
    const result = await exclusive(attempt);
    if (result === null) return false;
    if (result._tag === "Success") {
      announce(copy.delivery(result.value), copy.done);
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const error = squashAtomCommandFailure(result);
    if (copy.conflict && isCoordinatorQueueConflictError(error)) notify(copy.conflict);
    else
      notify({
        message: copy.failed,
        description: errorDisplayMessage(error, m) ?? gt`Please try again.`,
        tone: "danger",
      });
    return false;
  };

  const retry = () => {
    const wait = item.target.targetKind === "wait";
    return run(() => retrySteer({ environmentId: item.environmentId, input: item.target }), {
      done: wait ? gt`Wake retried` : gt`Steer retried`,
      failed: wait ? gt`Unable to retry wake` : gt`Unable to retry steer`,
      delivery: retriedStatus,
    });
  };
  return { pending, run, allowRetry, retry };
}

function retriedStatus(result: CoordinatorQueuesRetrySteerResult): CoordinatorSteerStatus {
  if (result.targetKind === "wait") return result.wait.wakeStatus;
  return result.targetKind === "decision" ? result.decision.steerStatus : result.item.steerStatus;
}

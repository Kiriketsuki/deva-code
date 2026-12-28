import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { queueItemOutcomeLines } from "@deva/client-runtime/state/queue-item-command";
import { isCoordinatorQueueConflictError } from "@deva/client-runtime/state/coordinator-queue-items";
import { queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type {
  CoordinatorQueuesRetrySteerInput,
  CoordinatorQueuesRetrySteerResult,
  CoordinatorSteerStatus,
  EnvironmentId,
  ThreadId,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";

import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { useExclusiveCommand } from "../../state/queueItemsInFlight";
import { useAtomCommand } from "../../state/use-atom-command";
import { QueueNoticeContext } from "./queueNotice";
import {
  useQueueItemCommand,
  useQueueItemSign,
  useRunQueueItemCommand,
} from "./useQueueItemCommand";

interface QueueCommandCopy<A> {
  readonly done: string;
  readonly failed: string;
  readonly conflict?: { readonly message: string; readonly description: string };
  /** A command succeeds when the server saves it. The delivery to the agent can still fail. */
  readonly delivery: (value: A) => CoordinatorSteerStatus;
}

export interface QueueItemIdentity {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly target: CoordinatorQueuesRetrySteerInput;
  readonly name: string;
  /** Keeps the card on screen, because its Retry is the only way to deliver the change. */
  readonly onUndelivered: () => void;
}

/** Announces a saved change by what the agent got. */
export function useDeliveryNotice(item: QueueItemIdentity) {
  const gt = useGT();
  const notify = use(QueueNoticeContext);
  const key = queueItemKey(item.environmentId, item.target);
  return (status: CoordinatorSteerStatus, done: string) => {
    if (status !== "failed") {
      notify(key, { message: done, description: item.name });
      return;
    }
    notify(key, {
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
  const key = queueItemKey(item.environmentId, item.target);
  const { pending: held, exclusive } = useExclusiveCommand(key);
  const sign = useQueueItemSign(item.environmentId, useQueueItemCommand([key]));
  const runItemCommand = useRunQueueItemCommand(item.environmentId, item.threadId);

  const run = async <A, E>(
    attempt: () => Promise<AtomCommandResult<A, E>>,
    copy: QueueCommandCopy<A>,
  ): Promise<boolean> => {
    const result = await exclusive(attempt);
    return result !== null && report(result, copy);
  };

  const report = <A, E>(result: AtomCommandResult<A, E>, copy: QueueCommandCopy<A>): boolean => {
    if (result._tag === "Success") {
      announce(copy.delivery(result.value), copy.done);
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const error = squashAtomCommandFailure(result);
    if (copy.conflict && isCoordinatorQueueConflictError(error))
      notify(key, { ...copy.conflict, tone: "danger" });
    else
      notify(key, {
        message: copy.failed,
        description: errorDisplayMessage(error, m) ?? gt`Please try again.`,
        tone: "danger",
      });
    return false;
  };

  const retry = async () => {
    const wait = item.target.targetKind === "wait";
    const copy: QueueCommandCopy<CoordinatorQueuesRetrySteerResult> = {
      done: wait ? gt`Wake retried` : gt`Steer retried`,
      failed: wait ? gt`Unable to retry wake` : gt`Unable to retry steer`,
      delivery: retriedStatus,
    };
    const end = await runItemCommand({
      items: [{ id: item.target.id, key }],
      attempt: { action: "retry", target: item.target },
      execute: () => retrySteer({ environmentId: item.environmentId, input: item.target }),
      onDelivery: ({ steerStatus }) => announce(steerStatus, copy.done),
      onUnconfirmed: (failure) => {
        if (!isAtomCommandOutcomeUnknown(failure)) report(failure, copy);
      },
    });
    if (end === null) return;
    if (end.kind === "reply") report(end.result, copy);
    else if (end.outcome.kind === "saved") announce(end.outcome.status, copy.done);
    else
      notify(key, {
        message: queueItemOutcomeLines(end.outcome, "retry")
          .map((line) => m(line))
          .join("\n"),
        description: item.name,
        tone: "danger",
      });
  };
  return { pending: held || sign?.locked === true, sign, run, allowRetry, retry };
}

function retriedStatus(result: CoordinatorQueuesRetrySteerResult): CoordinatorSteerStatus {
  if (result.targetKind === "wait") return result.wait.wakeStatus;
  return result.targetKind === "decision" ? result.decision.steerStatus : result.item.steerStatus;
}

import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  extractConflictReason,
  isAnyMergeApprovalId,
} from "@deva/client-runtime/state/merge-approval-card";
import {
  DISMISSED_LINE,
  queueItemCommandView,
  queueItemDelivery,
  queueItemOutcomeLines,
  type QueueItemAttempt,
} from "@deva/client-runtime/state/queue-item-command";
import {
  runQueueItemCommand,
  type QueueItemRun,
} from "@deva/client-runtime/state/queue-item-commands";
import { queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import {
  isAtomCommandOutcomeUnknown,
  mapAtomCommandResult,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type {
  CoordinatorNeedsYouItem,
  CoordinatorQueuesRetrySteerInput,
  CoordinatorQueuesRetrySteerResult,
  CoordinatorSteerStatus,
  EnvironmentId,
  ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { AtomRegistry } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { use, useContext } from "react";
import { toastManager } from "~/components/ui/toast";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";
import { isCoordinatorQueueConflictError } from "./coordinatorQueues.logic";
import {
  BusyLabel,
  isQueueItemShown,
  QueueItemStatus,
  setQueueItemNotice,
} from "./QueueItemStatus";
import { useQueueItemSign } from "./useQueueItemSign";

interface Saved {
  readonly status: CoordinatorSteerStatus;
  /** Null for a decision or a wait. */
  readonly item: CoordinatorNeedsYouItem | null;
}

interface DeliveryContext extends Pick<QueueItemRun<unknown, unknown>, "follow"> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly canRetry: boolean;
  readonly retrySteer: (
    target: CoordinatorQueuesRetrySteerInput,
  ) => Promise<AtomCommandResult<CoordinatorQueuesRetrySteerResult, unknown>>;
}

/** Runs the commands of the queue items of one thread. It says each result, also without a card. */
export function useQuestionDelivery({ environmentId, threadId }: ScopedThreadRef) {
  const gt = useGT();
  const messages = useMessages();
  const registry = useContext(RegistryContext);
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const canRetry = useAtomValue(queues.retrySteer.permissionAtom(environmentId));
  const retrySteer = useAtomCommand(queues.retrySteer, { reportFailure: false });
  const follow = useAtomCommand(queues.followThreadQueue, { reportFailure: false });
  const actions = createDeliveryActions(gt, messages, {
    registry,
    environmentId,
    canRetry,
    retrySteer: (input) => retrySteer({ environmentId, input }),
    follow: (until, signal) => follow({ environmentId, threadId, until }, { signal }),
  });
  return { ...actions, canRetry };
}

export const savedQuestion = (item: CoordinatorNeedsYouItem | undefined): Saved => ({
  status: item?.steerStatus ?? "none",
  item: item ?? null,
});

function savedRetry(result: CoordinatorQueuesRetrySteerResult): Saved {
  if (result.targetKind === "needs_you") return savedQuestion(result.item);
  return result.targetKind === "decision"
    ? { status: result.decision.steerStatus, item: null }
    : { status: result.wait.wakeStatus, item: null };
}

function targetsOf(attempt: QueueItemAttempt): readonly CoordinatorQueuesRetrySteerInput[] {
  if (attempt.action === "retry") return [attempt.target];
  const questions = attempt.action === "send" ? attempt.items : [attempt];
  return questions.map(({ id }) => ({ targetKind: "needs_you", id }));
}

function createDeliveryActions(
  gt: ReturnType<typeof useGT>,
  messages: ReturnType<typeof useMessages>,
  { registry, environmentId, canRetry, retrySteer, follow }: DeliveryContext,
) {
  function failureText(
    attempt: QueueItemAttempt,
    failure: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  ): string {
    if (isAtomCommandOutcomeUnknown(failure)) {
      const command = { startedAt: 0, phase: "unconfirmed", attempts: [attempt] } as const;
      return messages(queueItemCommandView(command, { connected: true, slow: false }).line!);
    }
    const cause = squashAtomCommandFailure(failure);
    if (attempt.action !== "retry" && isCoordinatorQueueConflictError(cause)) {
      const isMerge = targetsOf(attempt).some(({ id }) => isAnyMergeApprovalId(id));
      return (
        (isMerge ? extractConflictReason(cause) : null) ??
        gt`Questions changed. Review your answers and try again.`
      );
    }
    return errorDisplayMessage(cause, messages) ?? gt`Please try again.`;
  }

  /** Returns how the question closed, or null when this command did not close it. */
  async function run(
    attempt: QueueItemAttempt,
    execute: () => Promise<AtomCommandResult<Saved, unknown>>,
  ): Promise<"answered" | "dismissed" | null> {
    const items = targetsOf(attempt).map((target) => ({
      id: target.id,
      key: queueItemKey(environmentId, target),
    }));
    const itemKeys = items.map(({ key }) => key);
    const toastId = `queue-result:${itemKeys[0]}`;
    const wait = attempt.action === "retry" && attempt.target.targetKind === "wait";
    const retryFailed = wait ? gt`Unable to retry wake` : gt`Unable to retry steer`;
    const tell = (text: string, description?: string) =>
      toastManager.add({
        id: toastId,
        type: "error",
        title: <span className="whitespace-pre-line">{text}</span>,
        description,
        timeout: 0,
      });
    const isShown = () => isQueueItemShown(registry, itemKeys, attempt.action);
    const clear = () => {
      setQueueItemNotice(registry, itemKeys, attempt.action, null);
      toastManager.close(toastId);
    };
    const fail = (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag === "Success") return;
      const text = failureText(attempt, result);
      if (isShown()) setQueueItemNotice(registry, itemKeys, attempt.action, text);
      else if (attempt.action === "retry") tell(retryFailed, text);
      else tell(text);
    };
    const done = (title: string) => toastManager.add({ type: "success", title });
    const succeed = ({ item, status }: Saved) => {
      if (attempt.action === "dismiss") {
        done(messages(DISMISSED_LINE));
        return "dismissed";
      }
      if (item) receipt(item);
      else if (status === "failed") tell(retryFailed);
      else done(wait ? gt`Wake retried` : gt`Steer retried`);
      return "answered";
    };

    const end = await runQueueItemCommand(registry, {
      items,
      attempt,
      execute: () => {
        clear();
        return execute();
      },
      follow,
      onDelivery: receipt,
      onUnconfirmed: (failure) => {
        // The sign of an open card already says that the server did not confirm it.
        if (isAtomCommandOutcomeUnknown(failure) && isShown()) return;
        fail(failure);
      },
    });
    if (end === null) return null;
    if (end.kind === "reply") {
      if (end.result._tag === "Success") return succeed(end.result.value);
      fail(end.result);
      return null;
    }
    clear();
    const { outcome } = end;
    if (outcome.kind === "saved") return succeed(outcome);
    const lines = queueItemOutcomeLines(outcome, attempt.action);
    tell(lines.map((line) => messages(line)).join("\n"));
    // The answer that won can still need its Retry.
    const answered = queueItemDelivery(outcome);
    if (answered?.steerStatus === "failed") receipt(answered);
    if (outcome.kind !== "earlier") return null;
    return outcome.item.status === "dismissed" ? "dismissed" : "answered";
  }

  async function retry(target: CoordinatorQueuesRetrySteerInput) {
    if (!canRetry) return;
    await run({ action: "retry", target }, async () =>
      mapAtomCommandResult(await retrySteer(target), savedRetry),
    );
  }

  function receipt(item: CoordinatorNeedsYouItem) {
    const target = { targetKind: "needs_you", id: item.id } as const;
    const itemKey = queueItemKey(environmentId, target);
    // One toast for each item, so the result of a retry takes the place of the failure.
    const id = `queue-delivery:${itemKey}`;
    if (item.steerStatus === "failed") {
      toastManager.add({
        id,
        type: "error",
        title: <FailedDelivery environmentId={environmentId} itemKey={itemKey} />,
        description: item.steerError,
        timeout: 0,
        actionProps: {
          children: <RetryLabel environmentId={environmentId} itemKey={itemKey} />,
          disabled: !canRetry,
          onClick: () => void retry(target),
        },
      });
      return;
    }
    const delivery = item.steerDelivery;
    toastManager.add({
      id,
      type: "success",
      title:
        delivery === "steered"
          ? gt`Answers sent to the active run.`
          : delivery === "started"
            ? gt`Answers sent. The agent started a run.`
            : delivery === "restarted"
              ? gt`Answers sent. The agent restarted.`
              : delivery === "queued"
                ? gt`Answers queued.`
                : gt`Answers saved.`,
      description: undefined,
      timeout: undefined,
      actionProps: undefined,
    });
  }

  return { run, retry };
}

function FailedDelivery(props: { environmentId: EnvironmentId; itemKey: string }) {
  const gt = useGT();
  const itemKeys = [props.itemKey];
  const sign = useQueueItemSign(props.environmentId, itemKeys);
  return (
    <>
      {gt`Answers saved. Delivery failed.`}
      <QueueItemStatus itemKeys={itemKeys} sign={sign} retry className="mt-1 font-normal" />
    </>
  );
}

function RetryLabel(props: { environmentId: EnvironmentId; itemKey: string }) {
  const gt = useGT();
  const sign = useQueueItemSign(props.environmentId, [props.itemKey]);
  return (
    <BusyLabel action="retry" busy={sign?.busy === true && sign.action === "retry"}>
      {gt`Retry`}
    </BusyLabel>
  );
}

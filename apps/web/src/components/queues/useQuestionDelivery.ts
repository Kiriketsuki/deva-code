import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import type { CoordinatorNeedsYouItem, EnvironmentId } from "@deva/contracts";
import { useGT, useMessages } from "gt-react";
import { use, useState } from "react";
import { toastManager } from "~/components/ui/toast";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";

export function useQuestionDelivery(environmentId: EnvironmentId) {
  const gt = useGT();
  const messages = useMessages();
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const canRetry = useAtomValue(queues.retrySteer.permissionAtom(environmentId));
  const retrySteer = useAtomCommand(queues.retrySteer, { reportFailure: false });
  const [retrying, setRetrying] = useState(false);

  const actions = createDeliveryActions(gt, canRetry, async (id) => {
    if (!canRetry || retrying) return null;
    setRetrying(true);
    const result = await retrySteer({ environmentId, input: { targetKind: "needs_you", id } });
    setRetrying(false);
    if (result._tag === "Success") {
      return result.value.targetKind === "needs_you" ? result.value.item : null;
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Unable to retry steer`,
        description: errorDisplayMessage(squashAtomCommandFailure(result), messages),
      });
    }
    return null;
  });
  return { ...actions, canRetry, retrying };
}

function createDeliveryActions(
  gt: ReturnType<typeof useGT>,
  canRetry: boolean,
  attempt: (id: CoordinatorNeedsYouItem["id"]) => Promise<CoordinatorNeedsYouItem | null>,
) {
  async function retry(id: CoordinatorNeedsYouItem["id"]) {
    const item = await attempt(id);
    if (item) receipt(item);
  }

  function receipt(item: CoordinatorNeedsYouItem) {
    if (item.steerStatus === "failed") {
      const toastId = toastManager.add({
        type: "error",
        title: gt`Answers saved. Delivery failed.`,
        description: item.steerError,
        timeout: 0,
        actionProps: {
          children: gt`Retry`,
          disabled: !canRetry,
          onClick: () => {
            toastManager.close(toastId);
            void retry(item.id);
          },
        },
      });
      return;
    }
    const delivery = item.steerDelivery;
    toastManager.add({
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
    });
  }

  return { receipt, retry };
}

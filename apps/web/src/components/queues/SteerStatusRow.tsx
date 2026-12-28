import { queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import type {
  CoordinatorQueuesRetrySteerInput,
  CoordinatorSteerStatus,
  ScopedThreadRef,
} from "@deva/contracts";
import { T, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { STEER_STATUS_LABELS, steerStatusPresentation } from "./coordinatorQueues.logic";
import { BusyLabel, QueueItemStatus } from "./QueueItemStatus";
import { useQuestionDelivery } from "./useQuestionDelivery";
import { useQueueItemSign } from "./useQueueItemSign";

/** The delivery of a closed item to the agent, with its "Retry steer". */
export function SteerStatusRow({
  threadRef,
  target,
  status,
  error,
  disabled = false,
}: {
  threadRef: ScopedThreadRef;
  target: CoordinatorQueuesRetrySteerInput;
  status: CoordinatorSteerStatus;
  error: string | null;
  disabled?: boolean;
}) {
  const messages = useMessages();
  const { retry, canRetry } = useQuestionDelivery(threadRef);
  const itemKeys = [queueItemKey(threadRef.environmentId, target)];
  const sign = useQueueItemSign(threadRef.environmentId, itemKeys);
  const info = steerStatusPresentation(status);
  if (!info.showBadge) return null;
  const retrying = sign?.locked === true && sign.action === "retry";
  return (
    <div className="border-t border-border/60 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge size="sm" variant={info.variant}>
            {messages(STEER_STATUS_LABELS[status])}
          </Badge>
          {error ? (
            <span className="truncate text-destructive-foreground text-xs">{error}</span>
          ) : null}
        </div>
        {info.canRetry || retrying ? (
          <Button
            size="xs"
            variant="outline"
            disabled={!canRetry || disabled || sign?.locked === true}
            onClick={() => void retry(target)}
          >
            <BusyLabel action="retry" busy={retrying && sign.busy}>
              <RefreshCwIcon aria-hidden="true" />
              <T>Retry steer</T>
            </BusyLabel>
          </Button>
        ) : null}
      </div>
      <QueueItemStatus itemKeys={itemKeys} sign={sign} retry className="pt-2" />
    </div>
  );
}

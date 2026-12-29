import { readableErrorReason } from "@deva/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { DIRECT_DELIVERY_COPY } from "@deva/client-runtime/state/thread-workflows";
import type { ScopedThreadRef } from "@deva/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

/** The menu of the thread has the same choice, for a thread without a waiting message. */
export function DirectDeliverySwitch(props: {
  readonly threadRef: ScopedThreadRef;
  readonly checked: boolean;
  readonly takesNextTurnOnly: boolean;
  readonly disabled: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const update = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const change = async (directDelivery: boolean) => {
    setBusy(true);
    const result = await update({
      environmentId: props.threadRef.environmentId,
      input: { threadId: props.threadRef.threadId, directDelivery },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: m(DIRECT_DELIVERY_COPY.failure),
        description:
          readableErrorReason(squashAtomCommandFailure(result), props.threadRef.threadId, m) ??
          m(msg("An error occurred.")),
      });
    }
  };
  return (
    <SharedTooltipTrigger
      render={<label className="flex min-w-0 items-center gap-2 text-muted-foreground" />}
      label={gt`They go into the running turn. Off: they wait for the next turn. For this thread only.`}
    >
      <span className="min-w-0">
        {m(DIRECT_DELIVERY_COPY.label)}
        {props.takesNextTurnOnly ? ` · ${m(DIRECT_DELIVERY_COPY.nextTurnOnly)}` : null}
      </span>
      <Switch
        size="sm"
        checked={props.checked}
        disabled={props.disabled || busy}
        onCheckedChange={(checked) => void change(checked)}
      />
    </SharedTooltipTrigger>
  );
}

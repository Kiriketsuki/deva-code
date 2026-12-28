import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  DIRECT_DELIVERY_COPY,
  type ThreadQueueWorkflowState,
} from "@deva/client-runtime/state/thread-workflows";
import type { EnvironmentId, RunId, ThreadId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { queueConnectedAtom } from "../../state/coordinatorQueues";
import { useEnvironmentServerConfig } from "../../state/entities";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSendAllQueued } from "./useSendAllQueued";

type QueueTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** What "Send all" and the switch can do now, and the one line that tells about it. */
export function useQueueDelivery(input: {
  readonly target: QueueTarget;
  readonly runIds: ReadonlyArray<RunId>;
  readonly editing: boolean;
  readonly canOperate: boolean;
  readonly workspaceMissing: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = input.target;
  const serverEnvironment = useEnvironmentServerConfig(environmentId)?.environment;
  const connected = useAtomValue(queueConnectedAtom(environmentId));
  const { sending, result, sendAll } = useSendAllQueued(input.target);
  const available = serverEnvironment?.capabilities.queueDelivery === true;
  const offReason = !connected
    ? serverEnvironment === undefined
      ? gt`This environment is not connected.`
      : gt`Not connected to ${{ environment: serverEnvironment.label }}`
    : !input.canOperate
      ? gt`This connection cannot change threads.`
      : null;
  const sendAllBlocked =
    offReason ??
    (input.workspaceMissing
      ? gt`Workspace folder missing`
      : input.editing
        ? gt`Save or cancel the edit before you send all.`
        : null);
  const left = sending === null ? 0 : input.runIds.filter((id) => sending.has(id)).length;
  const statusLine = !available
    ? null
    : (sendAllBlocked ??
      (sending !== null
        ? gt`Sent ${{ done: sending.size - left }} of ${{ total: sending.size }}. You can close this sheet.`
        : result === null
          ? null
          : m(result)));
  return {
    available,
    offReason,
    statusLine,
    sending: sending !== null,
    canSendAll: sendAllBlocked === null,
    sendAll: () => sendAll(input.runIds),
  };
}

export function SendAllButton(props: {
  readonly sending: boolean;
  readonly disabled: boolean;
  readonly fullWidth?: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <Button
      label={gt`Send all`}
      accessibilityHint={gt`Sends every message that waits now, also those below the screen`}
      icon="arrow.up"
      tone="primary"
      loading={props.sending}
      disabled={props.disabled}
      fullWidth={props.fullWidth}
      onPress={props.onPress}
    />
  );
}

/** The switch shows a tap at once, and the server's value again after a failure. */
function useDirectDelivery(target: QueueTarget) {
  const m = useMessages();
  const update = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const saved = useAtomValue(
    environmentThreadDetails.quietThreadAtom(target),
    (thread) => thread?.projection.thread.directDelivery !== false,
  );
  const sequence = useAtomValue(environmentThreadDetails.sequenceAtom(target));
  const [tap, setTap] = useState<{ on: boolean; sequence: number | null } | null>(null);
  // The tap counts until this device has the state of its own command, or a later one.
  const pending = tap !== null && (tap.sequence === null || sequence < tap.sequence) ? tap : null;
  const change = async (on: boolean) => {
    setTap({ on, sequence: null });
    const result = await update({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, directDelivery: on },
    });
    setTap(result._tag === "Success" ? { on, sequence: result.value.sequence } : null);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(
      m(DIRECT_DELIVERY_COPY.failure),
      errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("Try again.")),
    );
  };
  return { on: pending?.on ?? saved, saving: tap !== null && tap.sequence === null, change };
}

export function DirectDeliveryCard(props: {
  readonly target: QueueTarget;
  readonly workflow: Pick<ThreadQueueWorkflowState, "agentKnown" | "takesNextTurnOnly"> | null;
  readonly disabled: boolean;
  readonly statusLine: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { on, saving, change } = useDirectDelivery(props.target);
  const label = m(DIRECT_DELIVERY_COPY.label);
  const description =
    props.workflow?.takesNextTurnOnly === true
      ? gt`This agent takes them in the next turn. For this thread only.`
      : props.workflow?.agentKnown === true
        ? gt`They go into the running turn. Off: they wait for the next turn. For this thread only.`
        : gt`They go into the running turn if the agent can take them. Off: they wait for the next turn. For this thread only.`;
  return (
    <>
      <View className="mx-5 my-2 flex-row items-center gap-3 rounded-2xl bg-secondary px-4 py-3">
        <View
          className="min-w-0 flex-1 gap-1"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Text className="font-t3-semibold text-sm text-foreground">{label}</Text>
          <Text className="text-xs text-foreground-muted">{description}</Text>
        </View>
        <ThemedSwitch
          accessibilityLabel={label}
          accessibilityHint={description}
          value={on}
          disabled={props.disabled || saving}
          onValueChange={(value) => void change(value)}
        />
      </View>
      {props.statusLine === null ? null : (
        <Text accessibilityLiveRegion="polite" className="px-5 pb-2 text-sm text-foreground-muted">
          {props.statusLine}
        </Text>
      )}
    </>
  );
}

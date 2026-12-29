import { QUEUE_ACTION_BUSY_LABELS } from "@deva/client-runtime/state/queue-item-command";
import {
  STEER_STATUS_LABELS,
  steerStatusPresentation,
} from "@deva/client-runtime/state/coordinator-queue-items";
import type { CoordinatorSteerStatus, ScopedThreadRef } from "@deva/contracts";
import { agentPlainText } from "@deva/shared/agentMarkdown";
import { useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { PillAction } from "../../components/ui/PillAction";
import { cn } from "../../lib/cn";
import { useQuietThreadShell } from "../../state/entities";
import { QueueCommandSign } from "./QueueCommandSign";
import type { QueueItemSign } from "./useQueueItemCommand";

const BADGE_TONES = {
  muted: "bg-subtle-strong text-foreground-muted",
  warning: "bg-warning text-warning-foreground",
  danger: "bg-danger text-danger-foreground",
  success: "bg-update text-update-foreground",
} as const;

export function QueueBadge(props: {
  readonly label: string;
  readonly tone?: keyof typeof BADGE_TONES;
}) {
  return (
    <Text
      className={cn(
        "overflow-hidden rounded-md px-1.5 py-0.5 text-xs",
        BADGE_TONES[props.tone ?? "muted"],
      )}
    >
      {props.label}
    </Text>
  );
}

export type OpenQueueThread = (thread: ScopedThreadRef) => void;

export function QueueThreadLink(props: {
  readonly thread: ScopedThreadRef;
  readonly onOpen: OpenQueueThread;
}) {
  const gt = useGT();
  const title = useQuietThreadShell(props.thread)?.title.trim();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title ? gt`Open thread, ${{ title }}` : gt`Open thread`}
      className="min-h-[44px] flex-row items-center gap-1 active:opacity-70"
      onPress={() => props.onOpen(props.thread)}
    >
      <Text
        numberOfLines={1}
        textRole="footnote"
        className="min-w-0 shrink font-t3-medium text-primary-text"
      >
        {title || gt`Open thread`}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-primary-text" />
    </Pressable>
  );
}

/** The shared frame of a queue item. `onOpenThread` is null where every item is in one thread. */
export function QueueCard(props: {
  readonly thread: ScopedThreadRef;
  readonly onOpenThread: OpenQueueThread | null;
  readonly offline?: boolean;
  readonly badges: ReactNode;
  /** Null where the content below already shows it. */
  readonly title: string | null;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <View className="mb-3 gap-2 rounded-[20px] border border-border bg-card px-3 py-3">
      {props.onOpenThread ? (
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <QueueThreadLink thread={props.thread} onOpen={props.onOpenThread} />
          </View>
          {props.offline ? (
            <Text
              numberOfLines={1}
              textRole="footnote"
              className="shrink text-foreground-secondary"
            >
              {gt`Not connected`}
            </Text>
          ) : null}
        </View>
      ) : props.offline ? (
        <Text
          numberOfLines={1}
          textRole="caption"
          className="absolute -top-2.5 right-4 rounded-full bg-card px-1.5 text-foreground-secondary"
        >
          {gt`Not connected`}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-1.5">{props.badges}</View>
      {props.title !== null ? (
        <Text className="font-t3-semibold">{agentPlainText(props.title)}</Text>
      ) : null}
      {props.children}
    </View>
  );
}

export function QueueSteerStatus(props: {
  readonly status: CoordinatorSteerStatus;
  readonly error: string | null;
  readonly allowRetry: boolean;
  readonly pending: boolean;
  readonly sign: QueueItemSign | null;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const presentation = steerStatusPresentation(props.status);
  if (!presentation.showBadge) return null;
  const sign = props.sign?.action === "retry" ? props.sign : null;
  const showRetry = presentation.canRetry && props.allowRetry;
  const tone =
    presentation.variant === "error"
      ? "danger"
      : presentation.variant === "success"
        ? "success"
        : "muted";
  return (
    <View className="flex-row flex-wrap items-center gap-2 border-t border-border pt-2">
      <QueueBadge label={m(STEER_STATUS_LABELS[props.status])} tone={tone} />
      {props.error ? (
        <Text numberOfLines={3} className="min-w-0 flex-1 text-xs text-danger-foreground">
          {props.error}
        </Text>
      ) : null}
      {showRetry ? (
        <PillAction
          icon="arrow.clockwise"
          label={gt`Retry steer`}
          busyLabel={m(QUEUE_ACTION_BUSY_LABELS.retry)}
          busy={sign?.busy === true}
          disabled={props.pending}
          onPress={props.onRetry}
        />
      ) : null}
      {sign ? (
        <View className="w-full">
          <QueueCommandSign sign={sign} showBusy={!showRetry} />
        </View>
      ) : null}
    </View>
  );
}

import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import type {
  DelegatedTaskItem,
  DelegatedTaskStatusBucket,
} from "@deva/client-runtime/state/thread-topology";
import { part, plural, useGT } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  THREAD_LIST_ROW_DIVIDERS,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "./thread-list-row-appearance";
import type { ThreadListDelegatedTaskPill } from "./threadList";

type TaskTone = "attention" | "running" | "done";

const TONE_CLASS_NAMES: Record<TaskTone, { readonly bg: string; readonly text: string }> = {
  attention: { bg: "bg-warning-foreground/15", text: "text-warning-foreground" },
  running: { bg: "bg-adaptive-sky-600-400/15", text: "text-adaptive-sky-600-400" },
  done: { bg: "bg-foreground-muted/15", text: "text-foreground-muted" },
};

const DOT_CLASS_NAMES: Record<TaskTone, string> = {
  attention: "bg-warning-foreground",
  running: "bg-adaptive-sky-600-400",
  done: "bg-foreground-muted",
};

const BUCKET_TONES: Record<DelegatedTaskStatusBucket, TaskTone> = {
  needs_attention: "attention",
  working: "running",
  waiting: "running",
  done: "done",
  idle: "done",
};

/** Each level of nesting moves a row right by this much. */
const NESTED_INDENT = 14;

export function delegatedTasksPillLabel(count: number, gt: ReturnType<typeof useGT>): string {
  return gt`${plural(
    { count },
    { one: part`${{ count }} task`, other: part`${{ count }} tasks` },
  )}`;
}

/** The task count pill on a parent row. It is static: no timer and no looping animation. */
export function ThreadDelegatedTasksPill(props: {
  readonly pill: ThreadListDelegatedTaskPill;
  readonly selected?: boolean;
  /** Shows the count without its word. The accessible name keeps both. */
  readonly countOnly?: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { summary, expanded } = props.pill;
  const tone: TaskTone =
    summary.attentionCount > 0 ? "attention" : summary.runningCount > 0 ? "running" : "done";
  const label = delegatedTasksPillLabel(summary.totalCount, gt);
  const colors = TONE_CLASS_NAMES[tone];
  return (
    <Pressable
      testID="thread-delegated-tasks-pill"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={expanded ? gt`Hides the tasks.` : gt`Shows the tasks.`}
      accessibilityState={{ expanded }}
      hitSlop={8}
      onPress={props.onToggle}
      className={cn(
        "max-w-[132px] flex-row items-center gap-1 rounded-md px-1.5 py-0.5",
        !props.countOnly && "shrink",
        props.selected ? "bg-user-bubble-foreground/15" : colors.bg,
      )}
    >
      <SymbolView
        name="chevron.right"
        size={10}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
        weight="semibold"
        style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}
      />
      <Text
        className={cn("shrink text-3xs font-t3-semibold tabular-nums", colors.text)}
        numberOfLines={1}
      >
        {props.countOnly ? summary.totalCount : label}
      </Text>
    </Pressable>
  );
}

/** A delegated task listed under its parent. It opens the task thread when pressed. */
export const ThreadListDelegatedTaskRow = memo(function ThreadListDelegatedTaskRow(props: {
  readonly item: DelegatedTaskItem<EnvironmentThreadShell>;
  readonly depth: number;
  readonly subTasks: ThreadListDelegatedTaskPill | undefined;
  readonly selected: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly inGroupCard?: boolean;
  readonly showTrailingDivider: boolean;
  readonly onOpen: (thread: EnvironmentThreadShell) => void;
  readonly onToggleSubTasks: (threadKey: string) => void;
}) {
  const gt = useGT();
  const { item } = props;
  const thread = item.thread;
  const sidebarPane = props.pane === "sidebar";
  const tone = BUCKET_TONES[item.bucket];
  const statusLabel = bucketLabel(item.bucket, gt);
  const title = thread.title || gt`Untitled thread`;
  const threadKey = scopedThreadKey(thread.environmentId, thread.id);
  const colors = TONE_CLASS_NAMES[tone];
  const paddingLeft =
    (props.inGroupCard ? 12 : sidebarPane ? THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal : 16) +
    props.depth * NESTED_INDENT;
  return (
    <View className={props.inGroupCard ? "bg-card" : undefined}>
      <View
        testID="thread-delegated-task-row"
        className={cn("min-h-[40px] flex-row items-center", props.inGroupCard ? "pr-3" : "pr-2")}
        style={{ paddingLeft }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${{ title }}, ${{ status: statusLabel }}`}
          accessibilityState={{ selected: props.selected }}
          className="min-h-[40px] min-w-0 flex-1 flex-row items-center gap-2"
          onPress={() => props.onOpen(thread)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <View className={cn("h-1.5 w-1.5 shrink-0 rounded-full", DOT_CLASS_NAMES[tone])} />
          <Text
            className={cn(
              "min-w-0 flex-1 text-sm",
              props.selected ? "font-t3-semibold" : "font-t3-medium",
              sidebarPane ? "text-drawer-foreground" : "text-foreground",
            )}
            numberOfLines={1}
          >
            {title}
          </Text>
          <View
            testID="thread-delegated-task-status"
            className={cn("max-w-[96px] shrink-0 rounded-md px-1.5 py-0.5", colors.bg)}
          >
            <Text className={cn("text-3xs font-t3-semibold", colors.text)} numberOfLines={1}>
              {statusLabel}
            </Text>
          </View>
        </Pressable>
        {props.subTasks !== undefined ? (
          <View className="ml-2 shrink-0">
            <ThreadDelegatedTasksPill
              pill={props.subTasks}
              onToggle={() => props.onToggleSubTasks(threadKey)}
            />
          </View>
        ) : null}
      </View>
      {THREAD_LIST_ROW_DIVIDERS && props.showTrailingDivider ? (
        <View className="ml-5 h-px bg-border-subtle" />
      ) : null}
    </View>
  );
});

function bucketLabel(bucket: DelegatedTaskStatusBucket, gt: ReturnType<typeof useGT>): string {
  switch (bucket) {
    case "needs_attention":
      return gt({ context: "delegated task status" })`Needs you`;
    case "working":
      return gt({ context: "delegated task status" })`Working`;
    case "waiting":
      return gt({ context: "delegated task status" })`Waiting`;
    case "done":
      return gt({ context: "delegated task status" })`Done`;
    case "idle":
      return gt({ context: "delegated task status" })`Idle`;
  }
}

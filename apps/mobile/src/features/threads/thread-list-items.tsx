import { LongPressable } from "../../components/ui/LongPressable";
import { descendantActivityCount, descendantActivityLabel } from "./descendantActivity";
import {
  priorityChoices,
  priorityLabel,
  priorityFromAction,
} from "@deva/client-runtime/state/priority-quota";
import { ThreadPriorityBadge, useChangePriority } from "./PriorityQuota";
import {
  threadGroupCardPart,
  type ThreadGroupCardPart,
  type ThreadGroupThreadState,
} from "@deva/client-runtime/state/thread-group-rollup";
import type { ThreadGroupRow } from "@deva/client-runtime/state/thread-groups";
import {
  coordinationOwnStatusThread,
  delegatedTasksCoverCoordination,
  formatGroupBreadcrumb,
  hidesOwnWaitingStatus,
  resolveCoordinationBadge,
  type ThreadCoordinationState,
} from "@deva/client-runtime/state/thread-topology";
import { useAtomValue } from "@effect/atom-react";
import * as Dialog from "../../components/ui/Dialog";
import type { ThreadRowProviderInstance } from "./thread-provider-instance";
import {
  THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_FOLDER_ROW_INDENT,
  THREAD_LIST_ROW_INSET,
  THREAD_LIST_GROUP_INSETS,
  THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_ROW_DIVIDERS,
  THREAD_LIST_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
  selectedThreadRowColors,
  getThreadListNewBranchMenuTitle,
  getThreadListRowAppearance,
} from "./thread-list-row-appearance";
import { RowPressable } from "../../components/ui/RowPressable";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { appAtomRegistry } from "../../state/atom-registry";
import { openQuestionCountsAtom } from "../../state/coordinatorQueues";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { threadArrangementOpenAtom } from "../../state/thread-order";
import { staleThreadRowEnvironmentIdsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import type { ThreadMoveDestination } from "./threadOrder";
import type { EnvironmentProject, EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import type { EnvironmentThreadSearchMatch } from "@deva/client-runtime/state/thread-search";
import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
  workingDurationShownMs,
} from "@deva/client-runtime/state/models";
import {
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ThreadGroup,
  type ThreadSettlePolicy,
} from "@deva/contracts";
import { toServerClock } from "@deva/client-runtime/clock";
import type { SnoozePresetSetting } from "@deva/contracts/settings";
import { canMarkThreadUnread } from "@deva/client-runtime/state/thread-selection";
import { canSnooze, type SnoozePreset } from "@deva/client-runtime/state/thread-settled";
import { shouldRecedeThreadListRow } from "@deva/client-runtime/state/thread-status";
import { threadChipCopyTarget } from "@deva/client-runtime/thread-reference";
import type { MenuAction } from "@react-native-menu/menu";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  type M,
  mSource,
  msg,
  T,
  useGT,
  useMessages,
  plural,
  part,
  select,
  type Msg,
} from "gt-react-native";
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  Platform,
  Pressable,
  Text as RNText,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type TextLayoutEvent,
} from "react-native";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { ThreadGroupTint } from "./ThreadGroupEditSheet";
import {
  buildSettlePolicyMenuAction,
  selectedThreadSettlePolicy,
  settlePolicyFromMenuEvent,
} from "./threadSettlePolicyMenu";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { groupIconFallbacks } from "@deva/client-runtime/state/project-grouping";
import type {
  ProjectFolderDot,
  ThreadListProjectFolderListItem,
  ThreadListProjectFolderMoreListItem,
  ThreadListVariant,
} from "@deva/client-runtime/state/thread-list";
import type { HomeProjectScope } from "../home/homeThreadList";
import {
  ProviderIcon,
  ProviderInstanceIcon,
  providerInstanceNameLabel,
} from "../../components/ProviderIcon";
import { useDeadlinePassed, useNowAfter } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useControlTheme } from "../../components/ui/useControlTheme";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  pendingDraftBranchNeedsRefs,
  resolvePendingDraftBranch,
} from "../../state/pending-new-tasks-model";
import { useBranches } from "../../state/queries";
import { useNewTaskProjectDefaults } from "./use-new-task-project-defaults";
import {
  presentThreadLinkedPullRequests,
  resolveThreadPrBadgeAction,
  type ThreadPrPresentation,
} from "../../state/thread-pr-presentation";
import { useThreadPr } from "../../state/use-thread-pr";
import { useSwipeRowDormant } from "../home/swipe-row-activation";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { buildThreadTitleRegenerationMenuItems } from "./thread-title-regeneration-menu";
import { useCanMoveThreadWorkspace } from "./useThreadWorkspace";
import { canTurnThreadIntoProject, turnThreadIntoProject } from "./turnThreadIntoProject";
import {
  addThreadToNewGroup,
  joinThreadGroup,
  removeThreadFromGroup,
  setThreadGroupPinned,
} from "./threadGroupActions";
import {
  resolveThreadListSwipeActions,
  resolveThreadSwipeButtons,
  type ThreadSwipePreferences,
} from "@deva/client-runtime/state/thread-list";
import { threadCanArchive } from "../home/threadArchive";
import { threadCanStartHandoff } from "@deva/client-runtime/state/peerLinks";
import {
  THREAD_LIST_SETTLED_PAGE_COUNT,
  threadListShowMoreAccessibilityLabel,
  resolveThreadListSnoozeGateExpiryMs,
  resolveThreadListSnoozeMenuSelection,
  resolveThreadListSnoozePresets,
  threadHasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  resolveThreadListProviderStack,
  layoutThreadListRowMenuActions,
  threadListRowAccessibilityLabel,
  type ThreadListDelegatedTaskPill,
  type ThreadListStatus,
} from "./threadList";
import { delegatedTasksPillLabel, ThreadDelegatedTasksPill } from "./thread-list-delegated-tasks";
import { fitThreadRowTrailing, HOUR_MS, widestDurationMs } from "./thread-row-fit";
import { QueuedMessageIcon } from "./queued-message-icon";
import { groupCardRowLook, phoneRowStatusLook, threadRowActivityLabel } from "./phone-thread-row";
import {
  resolveThreadRowActivity,
  resolveThreadRowState,
  threadRowStateInput,
} from "@deva/client-runtime/state/thread-row-state";
import { shouldFadeThreadRow } from "./thread-row-emphasis";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import {
  ThreadHostPressureIcon,
  showThreadHostPressureNote,
  useThreadHostPressureNote,
} from "./ThreadHostPressureIcon";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { changeRequestTermKind } from "../../lib/changeRequestTerm";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";
import {
  isDefaultMobileRowLayout,
  resolveSidebarRowLines,
  type SidebarRowLayout,
  type SidebarRowToken,
} from "@deva/client-runtime/thread-row-layout";

interface StatusLabel {
  // Null when the icon and timer carry the status on their own.
  readonly label: string | Msg | null;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}
const STATUS_LABEL_BY_STATUS: Partial<Record<ThreadListStatus, StatusLabel>> = {
  connecting: {
    label: msg({ context: "connection status" })`Connecting`,
    icon: "wifi.slash",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  reconnecting: {
    label: msg({ context: "connection status" })`Reconnecting`,
    icon: "wifi.slash",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  offline: {
    label: msg({ context: "connection status" })`Offline`,
    icon: "wifi.slash",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  approval: {
    label: msg({ context: "thread status, waiting for approval" })`Approval`,
    icon: "exclamationmark.shield.fill",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status, waiting for user input" })`Input`,
    icon: "questionmark.circle.fill",
    className: "text-adaptive-indigo-600-300",
    iconTintClassName: "accent-adaptive-indigo-600-300",
  },
  action: {
    label: msg({
      context: "thread status, the agent waits until the user does something outside the thread",
    })`Needs you`,
    icon: "person.crop.circle.badge.exclamationmark.fill",
    className: "text-adaptive-indigo-600-300",
    iconTintClassName: "accent-adaptive-indigo-600-300",
  },
  preparing: {
    label: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
    icon: "circle.dashed",
    className: "text-adaptive-sky-600-400",
    iconTintClassName: "accent-adaptive-sky-600-400",
  },
  working: {
    label: msg({ context: "thread status" })`Working`,
    icon: "circle.dashed",
    className: "text-adaptive-sky-600-400",
    iconTintClassName: "accent-adaptive-sky-600-400",
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    icon: "circle.dashed.inset.filled",
    className: "text-foreground-muted",
    iconTintClassName: "accent-foreground-muted",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    icon: "exclamationmark.circle.fill",
    className: "text-danger-foreground",
    iconTintClassName: "accent-danger-foreground",
  },
  limited: {
    label: msg({ context: "thread status, usage limit reached" })`Limited`,
    icon: "exclamationmark.circle.fill",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
};
// Android's Tabler glyphs fill 20 of their 24 units (the filled alarm only 18); SF Symbols and
// Nitro's Pierre icons fill the whole box, so Android draws a size up to match them.
const STATUS_ICON_SIZE = Platform.OS === "android" ? (13 * 24) / 20 : 13;
const WOKE_ICON_SIZE = Platform.OS === "android" ? (13 * 24) / 18 : 13;
/** A row whose environment is checking in, so its content can be out of date. */
const SYNC_DIMMED_STYLE = { opacity: 0.76 } as const;
const FADED_CARD_STYLE = { opacity: 0.55 } as const;
const DONE_STATUS_LABEL: StatusLabel = {
  label: msg({ context: "thread status, turn finished" })`Done`,
  icon: "checkmark.circle.fill",
  className: "text-adaptive-emerald-700-300",
  iconTintClassName: "accent-adaptive-emerald-700-300",
};

// DM Sans has no tabular figures, so a ticking timer in it reflows the row every second.
const TABULAR_DURATION_STYLE = {
  fontFamily: Platform.OS === "ios" ? "System" : "sans-serif",
  fontWeight: "700",
  fontVariant: ["tabular-nums"],
} as const;

function ThreadListDuration(props: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: string | null;
}) {
  const messages = useMessages();
  const startedAtMs = Date.parse(props.startedAt ?? "");
  const active = Number.isFinite(startedAtMs);
  const shownMs = useVisibleSecondClock(active, (nowMs) =>
    active ? workingDurationShownMs(toServerClock(props.environmentId, nowMs) - startedAtMs) : 0,
  );
  if (!active) return null;
  return (
    <RNText style={TABULAR_DURATION_STYLE}>{formatWorkingDurationLabel(shownMs, messages)}</RNText>
  );
}

/** The status a row with `status` shows, or undefined when it shows none. */
export function threadRowStatusLabel(
  status: ThreadListStatus,
  options: { readonly goalActive: boolean; readonly unread: boolean },
): StatusLabel | undefined {
  const label = STATUS_LABEL_BY_STATUS[status];
  if (label && status === "working" && options.goalActive) {
    return { ...label, label: msg({ context: "thread status, working toward a goal" })`Goal` };
  }
  return label ?? (options.unread ? DONE_STATUS_LABEL : undefined);
}

/** The one text that ends a row's top line, for the estimate of its width. */
function resolveShownRowStatus(input: {
  readonly pendingLabel: string | null;
  readonly wakeLabel: string | null;
  readonly wokeLabel: string | null;
  readonly look: { readonly label: string | Msg | null } | undefined;
  readonly timeLabel: string | null;
  readonly showsStatus: boolean;
}): { readonly icon: boolean; readonly text: string | Msg; readonly run: boolean } | null {
  if (input.showsStatus) {
    if (input.pendingLabel !== null) return { icon: false, text: input.pendingLabel, run: false };
    if (input.wokeLabel !== null) return { icon: true, text: input.wokeLabel, run: false };
    if (input.look) return { icon: true, text: input.look.label ?? "", run: true };
  }
  if (input.wakeLabel !== null) return { icon: true, text: input.wakeLabel, run: false };
  return input.timeLabel === null ? null : { icon: false, text: input.timeLabel, run: false };
}

export type ThreadRowStatusValue =
  | { readonly kind: "woke"; readonly onDismiss: () => void }
  | {
      readonly kind: "run";
      readonly label: StatusLabel;
      /** When the timer after the label started, or null for no timer. */
      readonly timerStartedAt: string | null;
    };

/** A thread row's run status, shared by the thread list and the Thread rows preview. */
export function ThreadRowStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  /**
   * Its text ends early when the line is too narrow. Off while something beside it shrinks: Yoga
   * shrinks nothing more in a line once one item meets its minimum.
   */
  readonly shrinks: boolean;
  /** Group card rows draw their state icon at the left, so the right side omits it. */
  readonly hideIcon?: boolean;
  readonly value: ThreadRowStatusValue;
}) {
  const gt = useGT();
  const m = useMessages();
  const { selected, value, hideIcon = false } = props;
  if (value.kind === "woke") {
    return (
      <LongPressable
        className={cn("-m-2.5 flex-row items-center gap-1 p-2.5", props.shrinks && "shrink")}
        accessibilityRole="button"
        accessibilityLabel={gt`Dismiss Woke notification`}
        onPress={value.onDismiss}
        onLongPress={() => undefined}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        {hideIcon ? null : (
          <SymbolView
            name="alarm.fill"
            size={WOKE_ICON_SIZE}
            tintColorClassName={
              selected ? selectedThreadRowColors.iconTintClassName : "accent-adaptive-sky-600-400"
            }
            type="monochrome"
            weight="semibold"
          />
        )}
        <Text
          className={cn(
            "shrink text-xs font-t3-bold",
            selected
              ? selectedThreadRowColors.foregroundClassName
              : hideIcon
                ? "text-adaptive-sky-700-400"
                : "text-adaptive-sky-600-400",
          )}
          numberOfLines={1}
        >
          {gt({ context: "thread came back from snooze" })`Woke`}
        </Text>
      </LongPressable>
    );
  }
  const { label } = value;
  const textClassName = cn(
    "text-xs font-t3-bold",
    selected ? selectedThreadRowColors.foregroundClassName : label.className,
  );
  return (
    <View className={cn("flex-row items-center gap-1", props.shrinks && "shrink")}>
      {hideIcon ? null : (
        <SymbolView
          name={label.icon}
          size={STATUS_ICON_SIZE}
          tintColorClassName={
            selected ? selectedThreadRowColors.iconTintClassName : label.iconTintClassName
          }
          type="monochrome"
          weight="semibold"
        />
      )}
      {label.label === null ? null : (
        <Text className={cn("shrink", textClassName)} numberOfLines={1}>
          {m(label.label)}
        </Text>
      )}
      {value.timerStartedAt === null ? null : (
        <Text className={cn(label.label === null && "shrink", textClassName)} numberOfLines={1}>
          <ThreadListDuration
            environmentId={props.environmentId}
            startedAt={value.timerStartedAt}
          />
        </Text>
      )}
    </View>
  );
}

/** A menu action as a table holds it: its `title` is a `msg()` message until the menu opens. */
type UnresolvedMenuAction = Omit<MenuAction, "title"> & { readonly title: string | Msg };

const CARD_MENU_ACTIONS: UnresolvedMenuAction[] = [
  { id: "settle", title: msg({ context: "verb, thread action" })`Settle`, image: "checkmark" },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const SLIM_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "unsettle",
    title: msg({ context: "verb, thread action" })`Un-settle`,
    image: "arrow.uturn.backward",
  },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const SNOOZED_MENU_ACTIONS: UnresolvedMenuAction[] = [
  { id: "unsnooze", title: msg("Wake thread"), image: "clock" },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const LEGACY_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "archive",
    title: msg({ context: "verb, thread action" })`Archive`,
    image: "archivebox",
  },
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

function ThreadListSection(props: {
  readonly label: string;
  readonly pane?: "screen" | "sidebar";
}) {
  const sidebarPane = props.pane === "sidebar";
  return (
    <View
      className={cn("mb-1.5 mt-4 flex-row items-center gap-2.5", sidebarPane ? "px-3" : "px-5")}
    >
      <Text
        className={cn(
          "text-xs font-t3-medium",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-tertiary",
        )}
      >
        {props.label}
      </Text>
      <View className={cn("h-px flex-1", sidebarPane ? "bg-drawer-border" : "bg-border")} />
    </View>
  );
}

const ThreadListSectionDivider = memo(function ThreadListSectionDivider(props: {
  readonly label: string;
  readonly pane?: "screen" | "sidebar";
}) {
  return <ThreadListSection {...props} />;
});

type ThreadListShelfHeaderProps = {
  readonly count: number;
  readonly disabled?: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly pane?: "screen" | "sidebar";
};

const TRIAGE_MENU_ACTION_IDS = new Set(["select", "settle", "snooze", "unsettle", "unsnooze"]);
/** These only show something, so a connection that may change nothing keeps them. */
const VIEW_MENU_ACTION_IDS = new Set(["open-pull-requests", "toggle-tasks"]);

const SHELF_COPY = {
  working: {
    label: msg({ context: "thread list section" })`Working`,
    count: ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} working thread`,
          other: part`${{ count }} working threads`,
        },
      )}`,
    collapse: msg("Collapses the working threads."),
    expand: msg("Expands the working threads."),
  },
  snoozed: {
    label: msg({ context: "thread list section" })`Snoozed`,
    count: ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} snoozed thread`,
          other: part`${{ count }} snoozed threads`,
        },
      )}`,
    collapse: msg("Collapses the snoozed threads."),
    expand: msg("Expands the snoozed threads."),
  },
  settled: {
    label: msg({ context: "thread list section" })`Settled`,
    count: ({ count }: { count: number }) =>
      msg`${plural(
        { count },
        {
          one: part`${{ count }} settled thread`,
          other: part`${{ count }} settled threads`,
        },
      )}`,
    collapse: msg("Collapses the settled threads."),
    expand: msg("Expands the settled threads."),
  },
} as const;

function ThreadListShelfHeader(
  props: ThreadListShelfHeaderProps & { readonly kind: keyof typeof SHELF_COPY },
) {
  const m = useMessages();
  const copy = SHELF_COPY[props.kind];
  const sidebarPane = props.pane === "sidebar";
  const textToneClassName = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <Pressable
      accessibilityHint={m(props.expanded ? copy.collapse : copy.expand)}
      accessibilityLabel={m(copy.count({ count: props.count }))}
      accessibilityRole="button"
      accessibilityState={{
        disabled: props.disabled,
        expanded: props.expanded,
      }}
      className={cn("min-h-8 flex-row items-center gap-2", sidebarPane ? "px-3" : "px-5")}
      disabled={props.disabled}
      onPress={props.onToggle}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Text
        className={cn("min-w-0 flex-1 text-xs font-t3-medium", textToneClassName)}
        numberOfLines={1}
      >
        {m(copy.label)}
      </Text>
      <Text className={cn("shrink-0 text-xs tabular-nums", textToneClassName)}>{props.count}</Text>
      <SymbolView
        name="chevron.down"
        size={12}
        tintColorClassName={
          sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
        }
        type="monochrome"
        style={{ transform: [{ rotate: props.expanded ? "0deg" : "-90deg" }] }}
      />
    </Pressable>
  );
}

export const ThreadListWorkingShelfHeader = memo(function ThreadListWorkingShelfHeader(
  props: ThreadListShelfHeaderProps,
) {
  return <ThreadListShelfHeader {...props} kind="working" />;
});

export const ThreadListSnoozedShelfHeader = memo(function ThreadListSnoozedShelfHeader(
  props: ThreadListShelfHeaderProps,
) {
  return <ThreadListShelfHeader {...props} kind="snoozed" />;
});

export const ThreadListSettledShelfHeader = memo(function ThreadListSettledShelfHeader(
  props: ThreadListShelfHeaderProps,
) {
  return <ThreadListShelfHeader {...props} kind="settled" />;
});

export const FOLDER_DOT_CLASS_NAME: Record<ProjectFolderDot, string> = {
  attention: "bg-warning-foreground",
  failed: "bg-danger-foreground",
  unread: "bg-adaptive-emerald-600-400",
  working: "bg-adaptive-sky-600-400",
};

const ThreadListProjectFolderHeader = memo(function ThreadListProjectFolderHeader(props: {
  readonly scope: HomeProjectScope;
  readonly collapsed: boolean;
  readonly hiddenCount: number;
  readonly dot: ProjectFolderDot | null;
  readonly disabled?: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: (folderKey: string) => void;
  readonly targetProject?: EnvironmentProject | undefined;
  readonly onNewThreadInProject?: ((project: EnvironmentProject) => void) | undefined;
}) {
  const gt = useGT();
  const { scope, targetProject, onNewThreadInProject } = props;
  const project = scope.representative;
  const sidebarPane = props.pane === "sidebar";
  const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const folderLabel =
    props.dot === "attention"
      ? gt`${{ project: scope.title }}, needs you`
      : props.dot === "failed"
        ? gt`${{ project: scope.title }}, failed`
        : props.dot === "unread"
          ? gt`${{ project: scope.title }}, done`
          : props.dot === "working"
            ? gt`${{ project: scope.title }}, working`
            : scope.title;
  return (
    <View className={cn("mt-2 flex-row items-center", sidebarPane ? "pl-3 pr-1" : "pl-5 pr-3")}>
      <Pressable
        accessibilityLabel={folderLabel}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.disabled, expanded: !props.collapsed }}
        className="min-h-10 flex-1 flex-row items-center gap-2 pr-2"
        disabled={props.disabled}
        onPress={() => props.onToggle(scope.key)}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <ProjectFavicon
          environmentId={project.environmentId}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          size={20}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          fallbackProjects={groupIconFallbacks(scope.projects, project)}
        />
        <Text
          className={cn(
            "min-w-0 flex-1 text-base font-t3-medium",
            sidebarPane ? "text-drawer-foreground" : "text-foreground",
          )}
          numberOfLines={1}
        >
          {scope.title}
        </Text>
        {props.dot ? (
          <View className={cn("h-1.5 w-1.5 rounded-full", FOLDER_DOT_CLASS_NAME[props.dot])} />
        ) : null}
        {props.collapsed && props.hiddenCount > 0 ? (
          <Text className={cn("shrink-0 text-xs tabular-nums", mutedText)}>
            {props.hiddenCount}
          </Text>
        ) : null}
      </Pressable>
      {targetProject && onNewThreadInProject ? (
        <Pressable
          accessibilityLabel={gt`New thread in ${{ project: scope.title }}`}
          accessibilityRole="button"
          className="h-10 w-8 items-center justify-center"
          onPress={() => onNewThreadInProject(targetProject)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <SymbolView name="plus" size={14} tintColorClassName={mutedTint} type="monochrome" />
        </Pressable>
      ) : null}
      <Pressable
        accessibilityElementsHidden
        importantForAccessibility="no"
        className="h-10 w-7 items-center justify-center"
        disabled={props.disabled}
        onPress={() => props.onToggle(scope.key)}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <SymbolView
          name="chevron.down"
          size={12}
          tintColorClassName={mutedTint}
          type="monochrome"
          style={{ transform: [{ rotate: props.collapsed ? "-90deg" : "0deg" }] }}
        />
      </Pressable>
    </View>
  );
});

const GROUP_RAIL_ELBOW_WIDTH = 8;
const GROUP_RAIL_RADIUS = 4;

/**
 * The web sidebar's group connector: a line under the heading's chevron that branches into the
 * middle of each row with a rounded elbow and ends at the last row's elbow.
 */
function ThreadGroupRail(props: {
  readonly end: boolean;
  readonly active: boolean;
  readonly sidebarPane: boolean;
}) {
  const color = props.sidebarPane ? "border-drawer-foreground" : "border-foreground";
  const opacity =
    useControlTheme().colorScheme === "dark"
      ? { idle: 0.2, active: 0.4 }
      : THREAD_LIST_GROUP_RAIL_LIGHT_OPACITY;
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      className={props.sidebarPane ? undefined : THREAD_LIST_GROUP_INSETS.railClassName}
      style={{
        position: "absolute",
        ...(props.sidebarPane ? { left: THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal } : {}),
        marginLeft: 6,
        top: 0,
        bottom: 0,
        width: GROUP_RAIL_ELBOW_WIDTH,
        opacity: props.active ? opacity.active : opacity.idle,
      }}
    >
      {props.end ? null : (
        <View
          className={color}
          style={{
            position: "absolute",
            left: 0,
            top: "50%",
            marginTop: -GROUP_RAIL_RADIUS,
            bottom: 0,
            borderLeftWidth: 1,
          }}
        />
      )}
      <View
        className={color}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: GROUP_RAIL_ELBOW_WIDTH,
          height: "50%",
          borderLeftWidth: 1,
          borderBottomWidth: 1,
          borderBottomLeftRadius: GROUP_RAIL_RADIUS,
        }}
      />
    </View>
  );
}

const ThreadListProjectFolderMoreRow = memo(function ThreadListProjectFolderMoreRow(props: {
  readonly folderKey: string;
  readonly hiddenCount: number;
  readonly pane?: "screen" | "sidebar";
  readonly onPress: (folderKey: string) => void;
}) {
  const gt = useGT();
  const sidebarPane = props.pane === "sidebar";
  const count = props.hiddenCount;
  const label =
    count > 0
      ? gt`${plural({ count }, { one: part`Show ${{ count }} more`, other: part`Show ${{ count }} more` })}`
      : gt`Show less`;
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={() => props.onPress(props.folderKey)}
      className={cn(
        "min-h-9 flex-row items-center gap-2",
        sidebarPane ? "pl-[38px] pr-3" : "pl-[45px] pr-5",
      )}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name="chevron.down"
        size={13}
        tintColorClassName={
          sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
        }
        type="monochrome"
        style={{ transform: [{ rotate: count === 0 ? "180deg" : "0deg" }] }}
      />
      <Text
        className={cn(
          "text-sm",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
});

export function renderThreadListProjectFolderRow(input: {
  readonly item: ThreadListProjectFolderListItem | ThreadListProjectFolderMoreListItem;
  readonly scopeByKey: ReadonlyMap<string, HomeProjectScope>;
  readonly resolveNewThreadProject: (scope: HomeProjectScope) => EnvironmentProject | undefined;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
  readonly onToggle: (folderKey: string) => void;
  readonly onToggleShowAll: (folderKey: string) => void;
  readonly pane: "screen" | "sidebar";
}) {
  if (input.item.type === "list-project-folder-more") {
    return (
      <ThreadListProjectFolderMoreRow
        folderKey={input.item.folderKey}
        hiddenCount={input.item.hiddenCount}
        onPress={input.onToggleShowAll}
        pane={input.pane}
      />
    );
  }
  const scope = input.scopeByKey.get(input.item.folderKey);
  if (scope === undefined) return null;
  const targetProject = input.resolveNewThreadProject(scope);
  return (
    <ThreadListProjectFolderHeader
      scope={scope}
      collapsed={input.item.collapsed}
      hiddenCount={input.item.hiddenCount}
      dot={input.item.dot}
      disabled={input.item.disabled}
      onToggle={input.onToggle}
      targetProject={targetProject}
      onNewThreadInProject={input.onNewThreadInProject}
      pane={input.pane}
    />
  );
}

export const ThreadListShowMoreRow = memo(function ThreadListShowMoreRow(props: {
  readonly pane?: "screen" | "sidebar";
  readonly hiddenCount: number;
  /** Older settled threads are loading, or their last read failed. */
  readonly state?: "loading" | "failed";
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const sidebarPane = props.pane === "sidebar";
  const nextPageCount = Math.min(props.hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT);
  const label =
    props.state === "loading"
      ? gt({ context: "older threads are loading" })`Loading`
      : props.state === "failed"
        ? gt`Could not load older threads. Retry`
        : gt`${plural(
            { count: nextPageCount },
            {
              one: part`Show ${{ count: nextPageCount }} more`,
              other: part`Show ${{ count: nextPageCount }} more`,
            },
          )}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.state === undefined
          ? threadListShowMoreAccessibilityLabel(props.hiddenCount, messages)
          : label
      }
      disabled={props.state === "loading"}
      onPress={props.onPress}
      className={cn("min-h-9 flex-row items-center gap-2.5", sidebarPane ? "px-3" : "px-5")}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name="chevron.down"
        size={14}
        tintColorClassName={
          sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
        }
        type="monochrome"
      />
      <Text
        className={cn(
          "min-w-0 flex-1 text-sm",
          sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted",
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
});

const PENDING_TASK_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Delete`,
    image: "trash",
    attributes: { destructive: true },
  },
];

const DRAFT_TASK_MENU_ACTIONS: UnresolvedMenuAction[] = [
  {
    id: "delete",
    title: msg({ context: "verb, thread action" })`Discard`,
    image: "trash",
    attributes: { destructive: true },
  },
];

export const ThreadListPendingRow = memo(function ThreadListPendingRow(props: {
  readonly pendingTask: PendingNewTask;
  readonly rowLayout: SidebarRowLayout;
  readonly selected?: boolean;
  readonly project: EnvironmentProject | null;
  /** Projects whose icons the row tries, in order, when its own checkout has none. */
  readonly projectIconFallbacks: ReadonlyArray<EnvironmentProject> | undefined;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly pane?: "screen" | "sidebar";
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider?: boolean;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly fullSwipeWidth?: number;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
}) {
  const { pendingTask, rowLayout, onSelectPendingTask, onDeletePendingTask } = props;
  const { width: windowWidth } = useWindowDimensions();
  const metrics = useThreadRowMetrics();
  const dormant = useSwipeRowDormant(props.activationKey);
  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const selected = props.selected ?? false;
  const rowAppearance = getThreadListRowAppearance(theme, sidebarPane, selected);
  const gt = useGT();
  const m = useMessages();
  const isDraft = pendingTask.kind === "draft";
  const deleteLabel = isDraft
    ? gt({ context: "verb, thread action" })`Discard`
    : gt({ context: "verb, thread action" })`Delete`;
  const handleDelete = useCallback(
    () => onDeletePendingTask(pendingTask),
    [onDeletePendingTask, pendingTask],
  );
  const deleteAction = useMemo(
    () => ({
      accessibilityLabel: isDraft
        ? gt`Discard ${{ title: pendingTask.title }}`
        : gt`Delete ${{ title: pendingTask.title }}`,
      destructive: true,
      icon: "trash" as const,
      label: deleteLabel,
      onPress: handleDelete,
    }),
    [deleteLabel, gt, handleDelete, isDraft, pendingTask.title],
  );
  const projectCwd = props.project?.workspaceRoot || null;
  // Drafts only; the reads are shared per-project atoms, and queued rows skip them.
  const projectDefaults = useNewTaskProjectDefaults(isDraft ? props.project : null);
  const draftDefaults = {
    canChooseWorkspace: !projectDefaults.isScratch,
    defaultMode: projectDefaults.defaultWorkspaceMode,
    defaultModeSettled: projectDefaults.defaultWorkspaceModeSettled,
  };
  const draftBranchRefs = useBranches({
    environmentId: pendingTask.environmentId,
    cwd:
      isDraft && pendingDraftBranchNeedsRefs(pendingTask.draft, draftDefaults) ? projectCwd : null,
  });
  const branch = isDraft
    ? resolvePendingDraftBranch({
        draft: pendingTask.draft,
        defaults: draftDefaults,
        isGitRepo: draftBranchRefs.data?.isRepo ?? true,
        branches: draftBranchRefs.data?.refs ?? [],
        projectCwd,
      })
    : pendingTask.branch;

  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      if (nativeEvent.event === "delete") onDeletePendingTask(pendingTask);
    },
    [onDeletePendingTask, pendingTask],
  );

  const rowItemContent: ThreadRowItemContent = {
    environmentId: pendingTask.environmentId,
    title: pendingTask.title,
    titleClassName: cn(
      "text-base font-t3-medium",
      selected ? selectedThreadRowColors.foregroundClassName : rowAppearance.foregroundClassName,
    ),
    project: props.project,
    projectIconFallbacks: props.projectIconFallbacks,
    branch: branch ?? null,
    isWorktree: false,
    issues: undefined,
    pr: null,
    environmentLabel: props.environmentLabel,
    environmentMachine: props.environmentMachine,
    agents: null,
    subagents: 0,
    timeLabel: "",
    metrics,
    tone: {
      text: selected
        ? selectedThreadRowColors.mutedForegroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      icon: selected
        ? selectedThreadRowColors.mutedIconTintClassName
        : rowAppearance.tertiaryIconTintClassName,
      mutedIcon: rowAppearance.mutedIconTintClassName,
      time: selected
        ? selectedThreadRowColors.foregroundClassName
        : rowAppearance.tertiaryForegroundClassName,
      providerSurfaceColor: rowAppearance.providerIconSurfaceColor,
    },
  };
  const draftStatus = isDraft ? (
    <View className="flex-row items-center gap-1" style={{ minHeight: metrics.titleLineHeight }}>
      <SymbolView
        name="square.and.pencil"
        size={13}
        tintColorClassName={
          selected ? selectedThreadRowColors.iconTintClassName : "accent-adaptive-amber-700-300"
        }
        type="monochrome"
        weight="semibold"
      />
      <Text
        className={cn(
          "text-xs font-t3-bold",
          selected ? selectedThreadRowColors.foregroundClassName : "text-adaptive-amber-700-300",
        )}
      >
        <T>Draft</T>
      </Text>
    </View>
  ) : undefined;
  const rowContent = (
    <ThreadRowLines
      content={rowItemContent}
      layout={rowLayout}
      status={draftStatus}
      belowTitle={
        !isDraft ? (
          <Text
            className={cn(
              "text-xs",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : rowAppearance.tertiaryForegroundClassName,
            )}
          >
            <T>Sends on reconnect</T>
          </Text>
        ) : null
      }
    />
  );

  return (
    <>
      {props.showPendingDivider ? (
        <ThreadListSectionDivider
          label={gt({ context: "section of tasks not yet sent" })`Unsent`}
          pane={props.pane}
        />
      ) : null}
      <ThreadSwipeable
        dormant={dormant}
        threadKey={pendingTask.key}
        backgroundColor={rowAppearance.swipeBackgroundColor}
        containerStyle={rowAppearance.swipeContainerStyle}
        enableTrackpadSwipe
        fullSwipeAction="primary"
        fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
        listAnimatesLayout
        onDelete={handleDelete}
        onSwipeableClose={props.onSwipeableClose}
        onSwipeableWillOpen={props.onSwipeableWillOpen}
        primaryAction={deleteAction}
        secondaryAction={null}
        resetKey={pendingTask.key}
        simultaneousWith={props.simultaneousSwipeGesture}
        threadTitle={pendingTask.title}
      >
        {() => (
          <Menu
            actions={(isDraft ? DRAFT_TASK_MENU_ACTIONS : PENDING_TASK_MENU_ACTIONS).map(
              (action) => ({
                ...action,
                title: m(action.title),
              }),
            )}
            onPressAction={handleMenuAction}
            shouldOpenOnLongPress
          >
            <RowPressable
              accessibilityHint={
                isDraft
                  ? gt`Opens the draft in the new task composer. Swipe left to discard.`
                  : gt`Sends when the environment reconnects. Opens the task for editing. Swipe left to delete.`
              }
              accessibilityLabel={pendingTask.title}
              accessibilityRole="button"
              accessibilityState={{ selected: props.selected ?? false }}
              key={pendingTask.key}
              className={rowAppearance.className}
              interactionClassName={rowAppearance.interactionClassName}
              interactionOpacity={rowAppearance.interactionOpacity}
              onPress={() => onSelectPendingTask(pendingTask)}
              style={rowAppearance.cardStyle}
            >
              {sidebarPane ? (
                rowContent
              ) : (
                <View>
                  <View className={THREAD_LIST_ROW_CONTENT_CLASS_NAME}>{rowContent}</View>
                  {THREAD_LIST_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
                    <View className="ml-5 h-px bg-border-subtle" />
                  ) : null}
                </View>
              )}
            </RowPressable>
          </Menu>
        )}
      </ThreadSwipeable>
    </>
  );
});

/** Static coordination badge for parent rows (no looping animations). */
function ThreadCoordinationBadge(props: {
  readonly status: "child_needs_attention" | "waiting_on_children" | "waiting_on_pr" | "working";
  readonly label: string;
  /** Only the icon and the count are left, and they stay whole. */
  readonly countOnly: boolean;
  readonly selected: boolean;
}) {
  const { status, label, selected } = props;
  const icon: AppSymbolName =
    status === "child_needs_attention"
      ? "exclamationmark.circle.fill"
      : status === "waiting_on_children"
        ? "clock"
        : status === "working"
          ? "arrow.triangle.branch"
          : PullRequestGlyph.pullRequest;
  const bgClassName = selected
    ? "bg-user-bubble-foreground/15"
    : status === "child_needs_attention"
      ? "bg-warning-foreground/15"
      : status === "waiting_on_children" || status === "working"
        ? "bg-adaptive-sky-600-400/15"
        : "bg-foreground-muted/15";
  const textClassName = selected
    ? selectedThreadRowColors.foregroundClassName
    : status === "child_needs_attention"
      ? "text-warning-foreground"
      : status === "waiting_on_children" || status === "working"
        ? "text-adaptive-sky-600-400"
        : "text-foreground-muted";
  const tintClassName = selected
    ? selectedThreadRowColors.iconTintClassName
    : status === "child_needs_attention"
      ? "accent-warning-foreground"
      : status === "waiting_on_children" || status === "working"
        ? "accent-adaptive-sky-600-400"
        : "accent-foreground-muted";
  return (
    <View
      testID={`thread-coordination-badge-${status}`}
      className={cn(
        "max-w-[148px] flex-row items-center gap-1 rounded-md px-1.5 py-0.5",
        !props.countOnly && "shrink",
        bgClassName,
      )}
    >
      <SymbolView
        name={icon}
        size={11}
        tintColorClassName={tintClassName}
        type="monochrome"
        weight="semibold"
      />
      {label ? (
        <Text
          className={cn("shrink text-3xs font-t3-semibold tabular-nums", textClassName)}
          numberOfLines={1}
        >
          {label}
        </Text>
      ) : null}
    </View>
  );
}

function SnoozeWakeLabel(props: { readonly label: string; readonly selected: boolean }) {
  return (
    <View className="flex-row items-center gap-1">
      <SymbolView
        name="alarm"
        size={12}
        tintColorClassName={
          props.selected
            ? selectedThreadRowColors.mutedIconTintClassName
            : "accent-adaptive-sky-600-400"
        }
        type="monochrome"
      />
      <Text
        className={cn(
          "font-mono text-sm tabular-nums",
          props.selected
            ? selectedThreadRowColors.mutedForegroundClassName
            : "text-adaptive-sky-600-400",
        )}
      >
        {props.label}
      </Text>
    </View>
  );
}

export const ThreadListRow = memo(function ThreadListRow(props: {
  readonly outline?: ThreadGroupRow | undefined;
  /** The last row under its group's heading: the connector ends here. */
  readonly groupEnd?: boolean;
  /** The group holds the selected thread, which brightens its connector. */
  readonly groupActive?: boolean;
  readonly coordination?: ThreadCoordinationState | undefined;
  /** The row's delegated tasks, when it has any. Pressing the pill lists or hides them. */
  readonly delegatedTasks?: ThreadListDelegatedTaskPill | undefined;
  readonly onToggleDelegatedTasks?: (threadKey: string) => void;
  readonly thread: EnvironmentThreadShell;
  readonly variant: ThreadListVariant;
  readonly hasQueuedMessages?: boolean;
  readonly snoozed?: boolean;
  readonly pinned?: boolean;
  readonly wokeAt: string | null;
  readonly snoozeWakeLabelText?: string;
  readonly timeLabel: string;
  readonly snoozePresetMinute: string | undefined;
  readonly resolvedSnoozePresets: ReadonlyArray<SnoozePreset> | undefined;
  readonly project: EnvironmentProject | null;
  /** Projects whose icons the row tries, in order, when its own checkout has none. */
  readonly projectIconFallbacks: ReadonlyArray<EnvironmentProject> | undefined;
  readonly providers: ReadonlyArray<ThreadListProvider> | undefined;
  readonly providerInstance: ThreadRowProviderInstance | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind;
  readonly rowLayout: SidebarRowLayout;
  readonly threadSwipes?: ThreadSwipePreferences;
  readonly pane?: "screen" | "sidebar";
  /** The width of the list, from which a row works out what it has space for. */
  readonly paneWidth: number;
  readonly showTrailingDivider?: boolean;
  readonly selected?: boolean;
  readonly selectionMode?: boolean;
  readonly multiSelected?: boolean;
  readonly onStartMultiSelect?: (thread: EnvironmentThreadShell) => void;
  readonly onToggleMultiSelect?: (thread: EnvironmentThreadShell) => void;
  readonly fullSwipeWidth?: number;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onOpenThreadPullRequests: (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (thread: EnvironmentThreadShell, snoozedUntil: string) => void;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => void;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => void;
  readonly onSetThreadSettlePolicy: (
    thread: EnvironmentThreadShell,
    settlePolicy: ThreadSettlePolicy,
  ) => void;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozePresets: ReadonlyArray<SnoozePresetSetting> | undefined;
  readonly pinningSupported: boolean;
  readonly settlePolicySupported: boolean;
  readonly titleRegenerationSupported: boolean;
  readonly canOperateThread: boolean;
  readonly triageOnly: boolean;
  readonly canMoveThreads: boolean;
  /** The thread's machine has Thread groups on and this connection may change its threads. */
  readonly canGroupThreads?: boolean;
  /** The listed groups by name, for Add to group. */
  readonly threadGroups?: ReadonlyArray<ThreadGroup>;
  readonly reorderSupported?: boolean;
  readonly onMoveThread?: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => void;
  readonly canMoveUp?: boolean;
  readonly canMoveDown?: boolean;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods) => void;
  readonly activationKey?: string;
  readonly searchMatch?: EnvironmentThreadSearchMatch;
  readonly searchQuery?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
  /** A sample row in the layout editor: no swipe actions, context menu, or live lookups. */
  readonly preview?: boolean;
  /** One status at the right and the rest on line two: every row outside the tablet sidebar. */
  readonly oneStatus?: boolean;
  /** Draws the row inside a group screen card with its part's left icon and compact right side. */
  readonly groupCardPart?: ThreadGroupCardPart | "lead" | undefined;
  readonly groupCardState?: ThreadGroupThreadState | undefined;
  readonly groupCardHideMachine?: boolean | undefined;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const metrics = useThreadRowMetrics();
  const gt = useGT();
  const m = useMessages();
  const {
    thread,
    variant,
    rowLayout,
    onSelectThread,
    onOpenThreadPullRequests,
    onDeleteThread,
    onRenameThread,
    onRegenerateThreadTitle,
    onNewThreadOnBranch,
    onSettleThread,
    onSnoozeThread,
    onUnsnoozeThread,
    onUnsettleThread,
    onArchiveThread,
    onPinThread,
    onUnpinThread,
    onSetThreadSettlePolicy,
    onMoveThread,
    onStartMultiSelect,
    onToggleMultiSelect,
  } = props;
  const inFolder = variant === "folder";
  const snoozedRow = props.snoozed === true;
  const pinnedRow = props.pinned === true;
  const showPinIndicator =
    pinnedRow || (!inFolder && thread.group != null && thread.groupPinnedAt != null);
  const selectionMode = props.selectionMode === true;
  const multiSelected = selectionMode && props.multiSelected === true;
  const dormant = useSwipeRowDormant(props.activationKey);

  const { providerStack, providerIconUrl } = useMemo(() => {
    const provider = props.providers?.find(
      (candidate) =>
        candidate.instanceId ===
        (thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId),
    );
    return {
      providerStack: resolveThreadListProviderStack(thread, props.providers),
      providerIconUrl: provider?.iconUrl,
    };
  }, [thread, props.providers]);

  const providerInstance = props.providerInstance;
  const providerNameLabel = providerInstance
    ? providerInstanceNameLabel({
        provider: providerInstance.driverKind,
        iconUrl: providerIconUrl,
        displayName: providerInstance.displayName,
        showBadge: providerInstance.showBadge,
      })
    : null;
  const livePr = useThreadPr(props.preview ? null : thread);
  const pr = props.preview ? presentThreadLinkedPullRequests(thread.pullRequests, m) : livePr;
  const prBadgeLabel = pr ? resolveThreadPrBadgeAction(pr, m).accessibilityLabel : null;
  const handleOpenPullRequests = useCallback(() => {
    if (pr) onOpenThreadPullRequests(thread, pr);
  }, [onOpenThreadPullRequests, pr, thread]);

  const theme = useUniwindTheme();
  const sidebarPane = props.pane === "sidebar";
  const phoneRow = props.oneStatus ?? !sidebarPane;
  const phoneDefault = useMemo(
    () => phoneRow && isDefaultMobileRowLayout(rowLayout, "phone"),
    [phoneRow, rowLayout],
  );
  const inGroupCard = props.groupCardPart !== undefined && props.groupCardState !== undefined;
  const statePart =
    props.groupCardState !== undefined ? threadGroupCardPart(props.groupCardState) : undefined;
  const compactGroupCard = inGroupCard && phoneDefault;
  const selected = props.selected === true;
  const grouped = props.outline !== undefined;
  // A folder's one-line row has no room for line two, so the phone draws it as a card.
  const cardRow = variant === "card" || grouped || (phoneDefault && inFolder);
  const rowAppearance = getThreadListRowAppearance(theme, sidebarPane, selected);

  const swipeContainerStyle = inGroupCard
    ? ({ overflow: "hidden" } as const)
    : grouped && rowAppearance.swipeContainerStyle
      ? { ...rowAppearance.swipeContainerStyle, marginVertical: 0 }
      : rowAppearance.swipeContainerStyle;

  const rawStatus = resolveThreadListStatus(thread);
  const status = resolveThreadListRowStatus(thread);
  const isUnread = status === "ready" && threadHasUnseenCompletion(thread);
  const showsWoke = status === "ready" && props.wokeAt !== null;
  const liveSyncing = useAtomValue(staleThreadRowEnvironmentIdsAtom, (ids) =>
    ids.has(thread.environmentId),
  );
  const syncing = !props.preview && liveSyncing;
  const coordination = props.coordination;
  // The shell copies a child's request and remote work onto this row; its badge shows them.
  const ownStatusThread = coordinationOwnStatusThread(thread, coordination);
  const ownStatus =
    ownStatusThread === thread ? status : resolveThreadListRowStatus(ownStatusThread);
  const coordinationBadgeKind = resolveCoordinationBadge(coordination, ownStatus);
  // The task pill already says what a waiting badge says when its tasks cover every active child.
  const coveredByTasks = delegatedTasksCoverCoordination(
    coordination,
    props.delegatedTasks?.summary,
  );
  const coordinationStatus =
    coveredByTasks &&
    (coordinationBadgeKind === "working" || coordinationBadgeKind === "waiting_on_children")
      ? null
      : coordinationBadgeKind;
  const hideDuplicateWaitingStatus = hidesOwnWaitingStatus(coordinationStatus, ownStatus);
  const statusEntry = hideDuplicateWaitingStatus
    ? null
    : threadRowStatusLabel(ownStatus, {
        goalActive: thread.goal?.status === "active",
        // A completion read from rows that are still checking in can be old news.
        unread: ownStatus === "ready" && threadHasUnseenCompletion(thread) && !syncing,
      });
  const statusLabel = statusEntry && {
    ...statusEntry,
    label: statusEntry.label === null ? null : m(statusEntry.label),
  };
  const recede = shouldRecedeThreadListRow({
    status,
    isUnread,
    isWoke: showsWoke,
    isActive: false,
    isSelected: selected,
  });
  const busy = shouldFadeThreadRow({ status, selected });
  // The sidebar fades a busy row. The phone gives its texts a quieter color instead, which stays
  // readable, and full contrast on the background of a multi-selected row. Inside a group card,
  // working threads keep full foreground contrast so they never look weaker than finished ones.
  const fadeCard = busy && !phoneRow;
  const busyTone =
    busy && phoneRow && !inGroupCard
      ? multiSelected
        ? { text: "text-foreground", icon: "accent-foreground" }
        : { text: "text-foreground-busy", icon: "accent-foreground-busy" }
      : null;
  const livePendingSync = useAtomValue(
    threadEnvironment.pendingSyncAtom(thread.environmentId),
    (threads) => threads.has(thread.id),
  );
  const pendingSync = !props.preview && livePendingSync;
  // Busy rows already fade, and rows that ask for something or wait to send stay clear.
  const syncDimmed = syncing && status === "ready" && !pendingSync;
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const pendingLabel = gt({ context: "thread waiting to sync with its environment" })`Pending`;
  const timeLabel = pendingSync ? pendingLabel : props.timeLabel;
  const { snoozeWakeLabelText } = props;
  const liveHostPressure = useThreadHostPressureNote(thread.environmentId, thread.id);
  const hostPressure = props.preview ? null : liveHostPressure;
  const firstIssue = thread.issues?.[0];
  const issueCount = thread.issues?.length ?? 0;
  const issueBadgeLabel =
    issueCount === 1 && firstIssue
      ? gt`Open issue ${{ key: firstIssue.displayKey }}`
      : issueCount > 1
        ? gt`${plural(
            { count: issueCount },
            {
              one: part`${{ count: issueCount }} linked issue`,
              other: part`${{ count: issueCount }} linked issues`,
            },
          )}`
        : null;
  const coordinationBadgeLabel =
    coordinationStatus === "waiting_on_pr"
      ? gt`Waiting on PR`
      : coordinationStatus === null
        ? null
        : descendantActivityLabel(coordination, gt);
  const breakdown =
    coordinationStatus !== null && coordination && coordination.totalActiveChildCount > 0
      ? coordination.nestedActiveCount > 0
        ? gt`${{ direct: coordination.directActiveCount }} direct · ${{ nested: coordination.nestedActiveCount }} nested`
        : gt`${{ direct: coordination.directActiveCount }} direct`
      : null;
  const questionCount = useAtomValue(
    openQuestionCountsAtom,
    (counts) => counts.get(scopedThreadKey(thread.environmentId, thread.id)) ?? 0,
  );
  const questionLabel =
    questionCount && !props.preview ? gt`Needs you · ${{ count: questionCount }}` : null;
  const rowState = phoneRow
    ? resolveThreadRowState({
        ...threadRowStateInput({
          thread,
          coordination,
          openQuestionCount: props.preview ? 0 : questionCount,
          pendingSync,
          syncing,
        }),
        snoozed: snoozedRow && snoozeWakeLabelText !== undefined,
        woke: showsWoke,
      })
    : null;
  const activity = phoneRow ? resolveThreadRowActivity(coordination, ownStatus) : null;
  const activityLabel = threadRowActivityLabel(activity, gt);
  // A settled row keeps its time, unless something in it needs a word.
  const showsSlimPhoneStatus = inFolder || (rowState !== null && rowState.kind !== "done");
  const workingStartedAt =
    status === "preparing" || status === "working" ? resolveThreadWorkingStartedAt(thread) : null;
  const phoneLook =
    rowState === null
      ? undefined
      : phoneRowStatusLook(rowState, statusEntry ?? undefined, workingStartedAt !== null);
  const cardLook = compactGroupCard
    ? groupCardRowLook({
        part: statePart!,
        rollupState: props.groupCardState!,
        rowState,
        rawStatus: status,
        ownStatus,
        goalActive: thread.goal?.status === "active",
        hasTimer: workingStartedAt !== null,
      })
    : null;
  const statusTimerStartedAt = cardLook
    ? cardLook.showsTimer
      ? workingStartedAt
      : null
    : phoneRow
      ? rowState?.kind === "working"
        ? workingStartedAt
        : null
      : (workingStartedAt ??
        (status === "waiting" ? (thread.latestRun?.completedAt ?? null) : null));
  const coordinationCount = descendantActivityCount(coordination);
  const lineLayout = phoneDefault ? rowLayout : (props.outline?.differences.layout ?? rowLayout);
  const titleLine = cardRow
    ? VISIBLE_ROW_LINES.find((line) => lineLayout[line].some((token) => token.id === "title"))
    : undefined;
  // The status and the badges end the top line of a card, and the only line of the other rows.
  const topItems = new Set(cardRow ? lineLayout.top.map((token) => token.id) : []);
  const statusTimerMs = Date.parse(statusTimerStartedAt ?? "");
  const statusTimed = Number.isFinite(statusTimerMs);
  // Deadlines and not the ticking clock, which would draw each row on a focus or app state change.
  const timerStartMs = statusTimed ? statusTimerMs - toServerClock(thread.environmentId, 0) : null;
  const reservedTimerMs = widestDurationMs({
    hour: useDeadlinePassed(timerStartMs === null ? null : timerStartMs + HOUR_MS),
    tenHours: useDeadlinePassed(timerStartMs === null ? null : timerStartMs + 10 * HOUR_MS),
  });
  const showsStatus = cardRow || (phoneRow ? showsSlimPhoneStatus : inFolder);
  // The status takes the place of the time. A layout without a time shows it on the top line.
  const statusOnTitleLine =
    !cardRow ||
    topItems.has("time") ||
    !VISIBLE_ROW_LINES.some((line) => lineLayout[line].some((token) => token.id === "time"));
  const shownStatus = cardLook
    ? statePart === "quiet" && rowState?.kind === "woke"
      ? {
          icon: false,
          text: gt({ context: "thread came back from snooze" })`Woke`,
          run: false,
        }
      : cardLook.rightLabel !== null || cardLook.showsTimer
        ? { icon: false, text: cardLook.rightLabel ?? "", run: cardLook.showsTimer }
        : null
    : resolveShownRowStatus({
        pendingLabel: (phoneRow ? rowState?.kind === "pending" : pendingSync) ? pendingLabel : null,
        wakeLabel:
          !pendingSync && snoozedRow && (phoneRow ? rowState?.kind === "snoozed" : !cardRow)
            ? (snoozeWakeLabelText ?? null)
            : null,
        wokeLabel: (phoneRow ? rowState?.kind === "woke" : showsWoke)
          ? gt({ context: "thread came back from snooze" })`Woke`
          : null,
        look: phoneRow ? phoneLook : (statusEntry ?? undefined),
        timeLabel: (cardRow ? !phoneRow && topItems.has("time") : !(phoneRow && inFolder))
          ? timeLabel
          : null,
        showsStatus,
      });
  const paneInset = inGroupCard ? 24 : THREAD_LIST_ROW_INSET[sidebarPane ? "sidebar" : "screen"];
  const folderIndent = THREAD_LIST_FOLDER_ROW_INDENT[sidebarPane ? "sidebar" : "screen"];
  const iconBeforeTitle =
    Boolean(props.project) && (cardRow ? topItems.has("projectIcon") : !inFolder);
  const fit = fitThreadRowTrailing({
    available:
      props.paneWidth -
      paneInset -
      (compactGroupCard ? 26 : 0) -
      (inFolder && !grouped ? folderIndent : 0) -
      (grouped ? metrics.projectIconSize + 7 : 0) -
      (iconBeforeTitle ? metrics.projectIconSize + 7 : 0) -
      (selectionMode ? 33 : 0),
    holdsTitle: !cardRow || titleLine === "top",
    titleFontSize: metrics.projectIconSize / 1.25,
    labelFontSize: metrics.machineIconSize,
    status:
      !statusOnTitleLine || shownStatus === null
        ? null
        : {
            icon: shownStatus.icon,
            text: typeof shownStatus.text === "string" ? shownStatus.text : m(shownStatus.text),
            timer:
              statusTimed && shownStatus.run
                ? formatWorkingDurationLabel(reservedTimerMs, m)
                : null,
            // "Setting up" and "Goal" draw the ring of "Working", so only their words tell them apart.
            wordCanYield:
              !phoneRow &&
              shownStatus.run &&
              statusTimed &&
              ownStatus === "working" &&
              thread.goal?.status !== "active",
          },
    badges: phoneRow
      ? []
      : [
          ...(questionLabel ? [{ label: questionLabel, count: String(questionCount) }] : []),
          ...(!pendingSync && coordinationBadgeLabel !== null
            ? [{ label: coordinationBadgeLabel, count: coordinationCount }]
            : []),
          ...(props.delegatedTasks !== undefined && props.onToggleDelegatedTasks !== undefined
            ? [
                {
                  label: delegatedTasksPillLabel(props.delegatedTasks.summary.totalCount, gt),
                  count: String(props.delegatedTasks.summary.totalCount),
                },
              ]
            : []),
        ],
    pin: !phoneRow && showPinIndicator,
    icons: (props.hasQueuedMessages && !phoneRow ? 1 : 0) + (hostPressure ? 1 : 0),
    pullRequest: pr !== null && topItems.has("pullRequest") ? pr.label : null,
    items: [
      ...(topItems.has("agents") && providerInstance ? [providerNameLabel ?? ""] : []),
      ...(firstIssue &&
      (cardRow ? topItems.has("issues") : !rowLayout.hidden.some((token) => token.id === "issues"))
        ? [issueCount === 1 ? firstIssue.displayKey : `+${issueCount}`]
        : []),
      ...(topItems.has("subagents") && thread.runningSubagentCount
        ? [String(thread.runningSubagentCount)]
        : []),
      // The badge of an inherited priority loads by itself, so the row knows only its own.
      ...(!cardRow && !props.preview && thread.priority ? [m(priorityLabel(thread.priority))] : []),
    ],
    shrunkItems:
      (topItems.has("projectName") && props.project ? 7 : 0) +
      (topItems.has("branch") && thread.branch ? metrics.machineIconSize + 7 : 0) +
      (topItems.has("environment") && props.environmentLabel ? metrics.machineIconSize + 7 : 0),
  });
  const showsError =
    (rawStatus === "failed" || rawStatus === "limited") && Boolean(thread.runtime?.lastError);
  const fallbackCardStatusLabel =
    cardLook?.fallbackStatusLabel != null ? m(cardLook.fallbackStatusLabel) : undefined;
  const overriddenOwnErrorStatusLabel =
    inGroupCard &&
    fallbackCardStatusLabel !== undefined &&
    statusLabel?.label != null &&
    statusLabel.label !== fallbackCardStatusLabel &&
    (ownStatus === "failed" || ownStatus === "limited" || ownStatus === "offline")
      ? statusLabel.label
      : null;
  const groupCardErrorDetail =
    showsError || ownStatus === "failed" || ownStatus === "limited"
      ? (thread.runtime?.lastError ?? null)
      : null;
  const baseAccessibilityLabel = threadListRowAccessibilityLabel(
    {
      title: thread.title,
      variant,
      woke: phoneRow ? rowState?.kind === "woke" : !pendingSync && showsWoke,
      statusLabel: pendingSync
        ? undefined
        : (fallbackCardStatusLabel ?? statusLabel?.label ?? undefined),
      slimStatusLabel:
        phoneRow && showsSlimPhoneStatus && !pendingSync
          ? (fallbackCardStatusLabel ?? statusLabel?.label ?? undefined)
          : undefined,
      timeLabel,
      snoozeWakeLabel: snoozedRow && !pendingSync ? snoozeWakeLabelText : undefined,
      providerNameLabel,
      hasQueuedMessages: props.hasQueuedMessages === true,
      regeneratingTitle: isRegeneratingTitle,
    },
    m,
  );
  const rowAccessibilityLabel = [
    baseAccessibilityLabel,
    props.groupCardPart === "lead" &&
    statePart === "quiet" &&
    rowState === null &&
    ownStatus !== "waiting"
      ? gt({ context: "thread state" })`Quiet`
      : null,
    questionLabel,
    coordinationBadgeLabel,
    breakdown,
    hostPressure?.title ?? null,
    // The phone row leaves these out, or shows them only as a status that another one can replace.
    ...(phoneRow
      ? [
          coordinationBadgeLabel === null ? activityLabel : null,
          showsWoke && rowState?.kind !== "woke"
            ? gt({ context: "thread came back from snooze" })`Woke`
            : null,
          snoozedRow && variant !== "slim" ? snoozeWakeLabelText : null,
        ]
      : []),
    ...(inGroupCard
      ? [props.environmentLabel, overriddenOwnErrorStatusLabel, groupCardErrorDetail]
      : []),
    // A row that leaves out the pin or the pull request still names it.
    showPinIndicator && (phoneRow || !fit.pin)
      ? gt({ context: "thread state, pinned to the top" })`Pinned`
      : null,
    phoneRow || !fit.pullRequest ? (pr?.accessibilityLabel ?? null) : null,
  ]
    .filter(Boolean)
    .join(", ");

  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const markThreadUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  const handleAcknowledgeWoke = useCallback(() => {
    if (selectionMode) {
      onToggleMultiSelect?.(thread);
      return;
    }
    if (props.preview || props.wokeAt === null) return;
    void visitThread({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, visitedAt: props.wokeAt },
    });
  }, [onToggleMultiSelect, props.preview, props.wokeAt, selectionMode, thread, visitThread]);
  const onToggleDelegatedTasksProp = props.onToggleDelegatedTasks;
  const delegatedTaskCount = props.delegatedTasks?.summary.totalCount ?? 0;
  const toggleDelegatedTasksLabel =
    props.delegatedTasks !== undefined && onToggleDelegatedTasksProp !== undefined && !props.preview
      ? props.delegatedTasks.expanded
        ? gt`${plural(
            { count: delegatedTaskCount },
            {
              "=1": part`Hide ${{ count: delegatedTaskCount }} task`,
              other: part`Hide ${{ count: delegatedTaskCount }} tasks`,
            },
          )}`
        : gt`${plural(
            { count: delegatedTaskCount },
            {
              "=1": part`Show ${{ count: delegatedTaskCount }} task`,
              other: part`Show ${{ count: delegatedTaskCount }} tasks`,
            },
          )}`
      : null;
  const handleToggleDelegatedTasks = useCallback(() => {
    onToggleDelegatedTasksProp?.(`${thread.environmentId}:${thread.id}`);
  }, [onToggleDelegatedTasksProp, thread.environmentId, thread.id]);
  // VoiceOver cannot focus buttons inside the accessible row.
  const rowAccessibilityActions = useMemo(
    () => [
      ...(toggleDelegatedTasksLabel !== null
        ? [{ name: "toggleDelegatedTasks", label: toggleDelegatedTasksLabel }]
        : []),
      ...(prBadgeLabel && !props.preview
        ? [{ name: "openPullRequests", label: prBadgeLabel }]
        : []),
      ...(issueBadgeLabel && !props.preview
        ? [{ name: "openIssues", label: issueBadgeLabel }]
        : []),
      ...(showsWoke && !pendingSync && !props.preview
        ? [{ name: "dismissWoke", label: gt`Dismiss Woke notification` }]
        : []),
      ...(hostPressure ? [{ name: "hostPressure", label: hostPressure.title }] : []),
    ],
    [
      gt,
      hostPressure,
      issueBadgeLabel,
      pendingSync,
      prBadgeLabel,
      props.preview,
      showsWoke,
      toggleDelegatedTasksLabel,
    ],
  );

  const handleDelete = useCallback(() => onDeleteThread(thread), [onDeleteThread, thread]);
  const handleRename = useCallback(() => onRenameThread(thread), [onRenameThread, thread]);
  const { canOperateThread, triageOnly } = props;
  const { canChange, changePriority } = useChangePriority(thread.environmentId);
  const canContinueElsewhere = props.canMoveThreads && threadCanStartHandoff(thread.handoff);
  const canMoveWorkspace =
    useCanMoveThreadWorkspace(thread.environmentId) &&
    thread.lineage.relationshipToParent !== "subagent" &&
    threadCanStartHandoff(thread.handoff) &&
    thread.archivedAt === null;
  const navigation = useNavigation();
  const handleOpenIssues = useCallback(() => {
    if (issueCount === 1 && firstIssue) {
      navigation.dispatch(
        StackActions.push("Issue", {
          environmentId: String(thread.environmentId),
          projectId: String(firstIssue.projectId),
          tracker: firstIssue.tracker,
          host: firstIssue.host,
          scope: firstIssue.scope,
          issueKey: firstIssue.key,
        }),
      );
      return;
    }
    onSelectThread(thread);
  }, [firstIssue, issueCount, navigation, onSelectThread, thread]);
  const handleRegenerateTitle = useCallback(
    () => onRegenerateThreadTitle(thread),
    [onRegenerateThreadTitle, thread],
  );
  const handleSettle = useCallback(() => onSettleThread(thread), [onSettleThread, thread]);
  const [customSnoozeOpen, setCustomSnoozeOpen] = useState(false);
  // Recycling changes identity without remounting; clear local UI directly because equality may skip the render closure.
  const rowIdentity = `${thread.environmentId}:${thread.id}`;
  const [boundIdentity, setBoundIdentity] = useState(rowIdentity);
  if (boundIdentity !== rowIdentity) {
    setBoundIdentity(rowIdentity);
    setCustomSnoozeOpen(false);
  }
  const handleSnooze = useCallback(
    (snoozedUntil: string) => onSnoozeThread(thread, snoozedUntil),
    [onSnoozeThread, thread],
  );
  const handleUnsnooze = useCallback(() => onUnsnoozeThread(thread), [onUnsnoozeThread, thread]);
  const handleUnsettle = useCallback(() => onUnsettleThread(thread), [onUnsettleThread, thread]);
  const handlePin = useCallback(() => onPinThread(thread), [onPinThread, thread]);
  const handleUnpin = useCallback(() => onUnpinThread(thread), [onUnpinThread, thread]);
  const handleSetSettlePolicy = useCallback(
    (settlePolicy: ThreadSettlePolicy) => onSetThreadSettlePolicy(thread, settlePolicy),
    [onSetThreadSettlePolicy, thread],
  );
  const handleMoveUp = useCallback(() => onMoveThread?.(thread, "up"), [onMoveThread, thread]);
  const handleMoveDown = useCallback(() => onMoveThread?.(thread, "down"), [onMoveThread, thread]);
  const handleArchive = useCallback(() => onArchiveThread(thread), [onArchiveThread, thread]);

  const canUnsettle = variant === "slim";
  // The gate's only time-dependent edge is the queued-turn grace window, so its
  // expiry is known without a clock: evaluate at the message's own timestamp.
  // A gate held by runtime status has no expiry, and no clock tick opens it.
  const snoozeGateExpiryMs = props.snoozeSupported
    ? resolveThreadListSnoozeGateExpiryMs(thread, { now: thread.latestUserMessageAt ?? "" })
    : null;
  // The window is inclusive, so wake just past it.
  const snoozeGateNowMs = useNowAfter(snoozeGateExpiryMs === null ? null : snoozeGateExpiryMs + 1);
  const snoozeGateNow = new Date(snoozeGateNowMs).toISOString();
  const swipeActions = resolveThreadListSwipeActions({
    variant,
    settlementSupported: props.settlementSupported,
    snoozeSupported: props.snoozeSupported,
    snoozable: canSnooze(thread, { now: snoozeGateNow }),
    snoozed: snoozedRow,
  });
  const snoozePresets =
    swipeActions.secondary === "snooze" && props.snoozePresetMinute && props.resolvedSnoozePresets
      ? props.resolvedSnoozePresets
      : resolveThreadListSnoozePresets(
          {
            secondary: swipeActions.secondary,
            now: props.snoozePresetMinute ?? snoozeGateNow,
            presets: props.snoozePresets,
          },
          m,
        );
  const snoozePresetActions = useMemo(
    () => [
      ...snoozePresets.map((preset) => ({
        id: `snooze:${preset.id}`,
        title: preset.label,
        subtitle: preset.whenLabel,
      })),
      { id: "snooze:custom", title: gt({ context: "custom snooze time" })`Custom…`, subtitle: "" },
    ],
    [gt, snoozePresets],
  );
  const reorderMenuItems = useMemo<MenuAction[]>(
    () =>
      props.reorderSupported === true
        ? [
            { id: "arrange", title: gt`Arrange threads…`, image: "line.3.horizontal" },
            {
              id: "move-up",
              title: gt`Move up`,
              image: "arrow.up",
              attributes: { disabled: props.canMoveUp !== true },
            } satisfies MenuAction,
            {
              id: "move-down",
              title: gt`Move down`,
              image: "arrow.down",
              attributes: { disabled: props.canMoveDown !== true },
            } satisfies MenuAction,
          ]
        : props.pinningSupported
          ? [{ id: "arrange", title: gt`Arrange threads…`, image: "line.3.horizontal" }]
          : [],
    [gt, props.canMoveDown, props.canMoveUp, props.pinningSupported, props.reorderSupported],
  );
  const pinMenuItems = useMemo<MenuAction[]>(() => {
    const items: MenuAction[] = [];
    if (props.pinningSupported) {
      items.push(
        thread.pinnedAt != null
          ? {
              id: "unpin",
              title: gt({ context: "verb, thread action" })`Unpin`,
              image: "pin.slash",
            }
          : { id: "pin", title: gt({ context: "verb, thread action" })`Pin`, image: "pin" },
      );
    }
    if (props.canGroupThreads === true && thread.group != null) {
      const inSubgroup = thread.group.parentGroupId != null;
      items.push(
        thread.groupPinnedAt != null
          ? {
              id: "unpin-in-group",
              title: inSubgroup ? gt`Unpin from sub-group` : gt`Unpin from group`,
              image: "pin.slash",
            }
          : {
              id: "pin-in-group",
              title: inSubgroup ? gt`Pin to top of sub-group` : gt`Pin to top of group`,
              image: "pin",
            },
      );
    }
    return items;
  }, [
    gt,
    props.canGroupThreads,
    props.pinningSupported,
    thread.group,
    thread.groupPinnedAt,
    thread.pinnedAt,
  ]);
  const autoSettleMenuItems = useMemo<MenuAction[]>(
    () =>
      props.settlePolicySupported
        ? [
            buildSettlePolicyMenuAction(
              gt,
              selectedThreadSettlePolicy(thread),
              thread.hierarchyRole,
            ),
          ]
        : [],
    [gt, props.settlePolicySupported, thread],
  );
  const canTurnIntoProject = canTurnThreadIntoProject(thread);
  const groupMenuItems = useMemo<MenuAction[]>(() => {
    if (props.canGroupThreads !== true) return [];
    const allGroups = props.threadGroups ?? [];
    const joinable = allGroups.filter((group) => group.id !== thread.group?.id);
    const groupLabel = (group: ThreadGroup) =>
      formatGroupBreadcrumb(group.id, allGroups) || group.name;
    const grouped = thread.group != null;
    // iOS menus hold three levels, so a grouped thread's moves and removal share one submenu.
    if (grouped && Platform.OS === "ios") {
      return [
        {
          id: "group-menu",
          title: gt({ context: "submenu, a thread's group actions" })`Group`,
          image: "list.bullet.indent",
          subactions: [
            ...joinable.map((group) => ({
              id: `group:join:${group.id}`,
              title: groupLabel(group),
            })),
            { id: "group:new", title: gt`New group…`, image: "plus" },
            { id: "group:remove", title: gt`Remove from group`, image: "minus" },
          ],
        },
      ];
    }
    const title = grouped
      ? gt({ context: "submenu, moves a thread into another thread group" })`Move to group`
      : gt({ context: "submenu, adds a thread to a thread group" })`Add to group`;
    return [
      joinable.length === 0
        ? { id: "group:new", title: `${title}…`, image: "list.bullet.indent" }
        : {
            id: "group-menu",
            title,
            image: "list.bullet.indent",
            subactions: [
              ...joinable.map((group) => ({
                id: `group:join:${group.id}`,
                title: groupLabel(group),
              })),
              { id: "group:new", title: gt`New group…`, image: "plus" },
            ],
          },
      ...(grouped ? [{ id: "group:remove", title: gt`Remove from group`, image: "minus" }] : []),
    ];
  }, [gt, props.canGroupThreads, props.threadGroups, thread.group]);
  // The phone row has no pull request badge and no task count to tap, so its menu holds both.
  const showsPullRequestAction = (phoneRow || !fit.pullRequest) && pr !== null;
  const opensPullRequestList = pr !== null && resolveThreadPrBadgeAction(pr, m).kind === "list";
  const pullRequestTerm = pr === null ? "pr" : changeRequestTermKind(pr.changeRequest);
  const viewMenuItems = useMemo<MenuAction[]>(
    () => [
      ...(showsPullRequestAction
        ? [
            {
              id: "open-pull-requests",
              title: opensPullRequestList
                ? gt`${select(
                    { term: pullRequestTerm },
                    {
                      mr: "Open merge requests",
                      cr: "Open change requests",
                      other: "Open pull requests",
                    },
                  )}`
                : gt`${select(
                    { term: pullRequestTerm },
                    {
                      mr: "Open merge request",
                      cr: "Open change request",
                      other: "Open pull request",
                    },
                  )}`,
              image: PullRequestGlyph.pullRequest,
            },
          ]
        : []),
      ...(phoneRow && toggleDelegatedTasksLabel !== null
        ? [
            {
              id: "toggle-tasks",
              title: toggleDelegatedTasksLabel,
              image: "list.bullet.indent",
            },
          ]
        : []),
    ],
    [
      gt,
      opensPullRequestList,
      phoneRow,
      pullRequestTerm,
      showsPullRequestAction,
      toggleDelegatedTasksLabel,
    ],
  );
  const canMarkUnread = canMarkThreadUnread(thread);
  const secondaryMetaItems = useMemo<MenuAction[]>(
    () => [
      ...(canMarkUnread
        ? [{ id: "mark-unread", title: gt`Mark unread`, image: "envelope.badge" }]
        : []),
      ...buildThreadTitleRegenerationMenuItems(
        {
          supported: props.titleRegenerationSupported,
          isRegenerating: isRegeneratingTitle,
        },
        m,
      ),
    ],
    [canMarkUnread, gt, m, props.titleRegenerationSupported, isRegeneratingTitle],
  );
  const menuActions = useMemo<MenuAction[]>(() => {
    const localized = (action: UnresolvedMenuAction): MenuAction => ({
      ...action,
      title: m(action.title),
    });
    const quickTail: MenuAction[] = [
      ...viewMenuItems,
      ...(onStartMultiSelect
        ? [
            {
              id: "select",
              title: gt({ context: "verb, enters multi-select mode for threads" })`Select`,
              image: "checkmark.circle",
            },
          ]
        : []),
      {
        id: "rename",
        title: gt({ context: "verb, thread action" })`Rename`,
        image: "square.and.pencil",
      },
    ];
    // iOS MenuView encodes only three menu levels, so More > Organize > group
    // submenu would lose its children there.
    const groupsUnderMore = Platform.OS === "ios";
    const organizeBase: MenuAction[] = [
      ...(groupsUnderMore ? [] : groupMenuItems),
      ...(canMoveWorkspace
        ? [
            {
              id: "move-workspace",
              title: gt`Move to project…`,
              image: "folder",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(canTurnIntoProject
        ? [
            {
              id: "turn-into-project",
              title: gt`Turn into project`,
              image: "folder.badge.plus",
              attributes: { disabled: !threadCanArchive(thread.runtime) },
            } satisfies MenuAction,
          ]
        : []),
      ...(thread.branch
        ? [
            {
              id: "new-thread-on-branch",
              title: getThreadListNewBranchMenuTitle(thread.branch, m),
              image: "square.and.pencil",
            },
          ]
        : []),
    ];
    const handOffActions: MenuAction[] = canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere",
            title: gt`Continue on another machine`,
            image: "arrow.up.right",
            // The server refuses a move while a turn runs.
            attributes: { disabled: !threadCanArchive(thread.runtime) },
          } satisfies MenuAction,
        ]
      : [];
    const copyActions: MenuAction[] = [
      ...(canOperateThread && canChange
        ? [
            {
              id: "priority",
              title: gt`Set priority`,
              subactions: priorityChoices.map((value) => ({
                id: "priority:" + (value ?? "clear"),
                title: m(priorityLabel(value)),
              })),
            },
          ]
        : []),
      { id: "copy-thread", title: gt`Copy thread`, image: "text.bubble" },
      { id: "copy-thread-id", title: gt`Copy thread ID`, image: "doc.on.doc" },
    ];
    const archiveAction = localized(LEGACY_MENU_ACTIONS[0]!);
    const shared = {
      secondary: groupsUnderMore ? [...secondaryMetaItems, ...groupMenuItems] : secondaryMetaItems,
      handOff: handOffActions,
    };
    const trailingWithArchive = [...copyActions, ...autoSettleMenuItems, archiveAction];
    if (snoozedRow) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [localized(SNOOZED_MENU_ACTIONS[0]!), ...quickTail],
          organize: organizeBase,
          trailing: trailingWithArchive,
          destructive: [localized(SNOOZED_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    if (!props.settlementSupported) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [archiveAction, ...pinMenuItems, ...quickTail],
          organize: [...organizeBase, ...reorderMenuItems],
          trailing: copyActions,
          destructive: [localized(LEGACY_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    if (canUnsettle) {
      return layoutThreadListRowMenuActions(
        {
          ...shared,
          direct: [localized(SLIM_MENU_ACTIONS[0]!), ...pinMenuItems, ...quickTail],
          organize: [
            ...organizeBase,
            ...reorderMenuItems.filter(
              (action) => action.id !== "move-up" && action.id !== "move-down",
            ),
          ],
          trailing: trailingWithArchive,
          destructive: [localized(SLIM_MENU_ACTIONS[1]!)],
        },
        m,
      );
    }
    return layoutThreadListRowMenuActions(
      {
        ...shared,
        direct: [
          localized(CARD_MENU_ACTIONS[0]!),
          ...(swipeActions.secondary === "snooze"
            ? [
                {
                  id: "snooze",
                  title: gt({ context: "verb, thread action" })`Snooze`,
                  image: "clock",
                  subactions: snoozePresetActions,
                },
              ]
            : []),
          ...pinMenuItems,
          ...quickTail,
        ],
        organize: [...organizeBase, ...reorderMenuItems],
        trailing: trailingWithArchive,
        destructive: [localized(CARD_MENU_ACTIONS[1]!)],
      },
      m,
    );
  }, [
    autoSettleMenuItems,
    canOperateThread,
    canChange,
    canContinueElsewhere,
    canMoveWorkspace,
    canTurnIntoProject,
    groupMenuItems,
    onStartMultiSelect,
    thread.runtime,
    canUnsettle,
    pinMenuItems,
    props.settlementSupported,
    reorderMenuItems,
    secondaryMetaItems,
    viewMenuItems,
    snoozePresetActions,
    snoozedRow,
    gt,
    m,
    swipeActions.secondary,
    thread.branch,
  ]);
  const handleMenuAction = useCallback(
    ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) => {
      const priority = priorityFromAction(nativeEvent.event);
      if (priority !== undefined) {
        void changePriority(thread.id, priority);
        return;
      }
      if (nativeEvent.event === "select") {
        onStartMultiSelect?.(thread);
        return;
      }
      if (nativeEvent.event === "open-pull-requests") handleOpenPullRequests();
      if (nativeEvent.event === "toggle-tasks") handleToggleDelegatedTasks();
      if (nativeEvent.event === "new-thread-on-branch") onNewThreadOnBranch(thread);
      if (nativeEvent.event === "group:new") addThreadToNewGroup(thread, m);
      if (nativeEvent.event === "group:remove") removeThreadFromGroup(thread, m);
      if (nativeEvent.event.startsWith("group:join:")) {
        const id = nativeEvent.event.slice("group:join:".length);
        joinThreadGroup(thread, id, m);
      }
      if (nativeEvent.event === "settle") handleSettle();
      if (nativeEvent.event === "unsettle") handleUnsettle();
      if (nativeEvent.event === "unsnooze") handleUnsnooze();
      if (nativeEvent.event === "pin") handlePin();
      if (nativeEvent.event === "unpin") handleUnpin();
      if (nativeEvent.event === "pin-in-group") setThreadGroupPinned(thread, true, m);
      if (nativeEvent.event === "unpin-in-group") setThreadGroupPinned(thread, false, m);
      const settlePolicy = settlePolicyFromMenuEvent(nativeEvent.event);
      if (settlePolicy !== null) handleSetSettlePolicy(settlePolicy);
      if (nativeEvent.event === "arrange") appAtomRegistry.set(threadArrangementOpenAtom, true);
      if (nativeEvent.event === "move-up") handleMoveUp();
      if (nativeEvent.event === "move-down") handleMoveDown();
      if (nativeEvent.event === "archive") handleArchive();
      if (nativeEvent.event === "rename") handleRename();
      if (nativeEvent.event === "regenerate-title") handleRegenerateTitle();
      if (nativeEvent.event === "turn-into-project") void turnThreadIntoProject(thread);
      if (nativeEvent.event === "mark-unread") {
        void markThreadUnread({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
      }
      if (nativeEvent.event === "copy-thread") {
        const target = threadChipCopyTarget(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.title,
          undefined,
          m,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (!didCopy) Dialog.alert(target.failureTitle, gt`Try copying this thread again.`);
        });
      }
      if (nativeEvent.event === "copy-thread-id") {
        copyTextWithHaptic(thread.id, { target: "thread-id" });
      }
      if (nativeEvent.event === "move-workspace") {
        navigation.navigate("ThreadWorkspace", {
          environmentId: thread.environmentId,
          threadId: thread.id,
          mode: "project",
        });
      }
      if (nativeEvent.event === "continue-elsewhere") {
        navigation.navigate("ThreadHandoff", {
          environmentId: thread.environmentId,
          threadId: thread.id,
        });
      }
      if (nativeEvent.event === "delete") handleDelete();
      if (nativeEvent.event === "snooze:custom") {
        setCustomSnoozeOpen(true);
        return;
      }
      const snoozeSelection = resolveThreadListSnoozeMenuSelection(
        {
          event: nativeEvent.event,
          displayedPresets: snoozePresets,
          now: new Date(),
          presets: props.snoozePresets,
        },
        m,
      );
      if (snoozeSelection._tag === "selected") {
        handleSnooze(snoozeSelection.preset.snoozedUntil);
      } else if (snoozeSelection._tag === "expired") {
        Dialog.alert(
          gt`Could not snooze thread`,
          gt`That snooze time has passed. Choose another time.`,
        );
      }
    },
    [
      gt,
      m,
      onNewThreadOnBranch,
      onStartMultiSelect,
      thread,
      navigation,
      handleOpenPullRequests,
      handleToggleDelegatedTasks,
      handleArchive,
      handleDelete,
      handleRegenerateTitle,
      handleRename,
      handleMoveDown,
      handleMoveUp,
      handlePin,
      handleSettle,
      handleSnooze,
      handleSetSettlePolicy,
      handleUnpin,
      handleUnsettle,
      handleUnsnooze,
      changePriority,
      markThreadUnread,
      setCustomSnoozeOpen,
      snoozePresets,
      props.snoozePresets,
    ],
  );
  const defaultAction = useMemo(() => {
    if (swipeActions.primary === "archive") {
      return {
        accessibilityLabel: gt`Archive ${{ title: thread.title }}`,
        icon: "archivebox" as const,
        label: gt({ context: "verb, thread action" })`Archive`,
        swipeHint: gt`Opens the thread. Swipe left to archive.`,
        swipeSnoozeHint: gt`Opens the thread. Swipe left for archive and snooze actions.`,
        onPress: handleArchive,
      };
    }
    if (swipeActions.primary === "unsnooze") {
      return {
        accessibilityLabel: gt`Wake ${{ title: thread.title }} now`,
        icon: "clock" as const,
        label: gt({ context: "verb, thread action" })`Wake`,
        swipeHint: gt`Opens the thread. Swipe left to wake.`,
        swipeSnoozeHint: gt`Opens the thread. Swipe left for wake and snooze actions.`,
        onPress: handleUnsnooze,
      };
    }
    return swipeActions.primary === "unsettle"
      ? {
          accessibilityLabel: gt`Un-settle ${{ title: thread.title }}`,
          icon: "arrow.uturn.backward" as const,
          label: gt({ context: "verb, thread action" })`Un-settle`,
          swipeHint: gt`Opens the thread. Swipe left to un-settle.`,
          swipeSnoozeHint: gt`Opens the thread. Swipe left for un-settle and snooze actions.`,
          onPress: handleUnsettle,
        }
      : {
          accessibilityLabel: gt`Settle ${{ title: thread.title }}`,
          icon: "checkmark" as const,
          label: gt({ context: "verb, thread action" })`Settle`,
          swipeHint: gt`Opens the thread. Swipe left to settle.`,
          swipeSnoozeHint: gt`Opens the thread. Swipe left for settle and snooze actions.`,
          onPress: handleSettle,
        };
  }, [
    gt,
    handleArchive,
    handleSettle,
    handleUnsettle,
    handleUnsnooze,
    swipeActions.primary,
    thread.title,
  ]);
  const buttons = resolveThreadSwipeButtons(
    swipeActions,
    props.threadSwipes,
    thread,
    canOperateThread,
    props.pinningSupported,
  );
  function swipeButton(id: typeof buttons.primary) {
    if (id === null) return null;
    if (id === swipeActions.primary) return defaultAction;
    if (id === "snooze") {
      const title = gt`Snooze until`;
      return {
        accessibilityLabel: gt`Choose when to snooze ${{ title: thread.title }}`,
        icon: "clock" as const,
        label: gt({ context: "verb, thread action" })`Snooze`,
        menu: { actions: snoozePresetActions, onPressAction: handleMenuAction, title },
        onPress: () =>
          Dialog.choose(
            title,
            snoozePresetActions.map((item) => ({
              text: [item.title, item.subtitle].filter(Boolean).join(" · "),
              onPress: () => handleMenuAction({ nativeEvent: { event: item.id } }),
            })),
          ),
      };
    }
    const [label, icon] =
      id === "pin"
        ? ([gt({ context: "verb, thread action" })`Pin`, "pin"] as const)
        : id === "unpin"
          ? ([gt({ context: "verb, thread action" })`Unpin`, "pin.slash"] as const)
          : id === "copy-thread"
            ? ([gt`Copy`, "text.bubble"] as const)
            : ([
                gt({ context: "short swipe button to mark a thread unread" })`Unread`,
                "envelope.badge",
              ] as const);
    const name =
      id === "copy-thread" ? gt`Copy thread` : id === "mark-unread" ? gt`Mark unread` : label;
    return {
      label,
      icon,
      accessibilityLabel: `${name}, ${thread.title}`,
      onPress: () => handleMenuAction({ nativeEvent: { event: id } }),
    };
  }
  const primaryAction = swipeButton(buttons.primary ?? buttons.secondary);
  const secondaryAction = buttons.primary === null ? null : swipeButton(buttons.secondary);
  const canUseMenu =
    canOperateThread || (triageOnly && TRIAGE_MENU_ACTION_IDS.has(swipeActions.primary));
  const swipeAccessibilityHint =
    !canUseMenu || !primaryAction
      ? gt`Opens the thread`
      : primaryAction === defaultAction &&
          (secondaryAction === null || buttons.secondary === "snooze")
        ? secondaryAction === null
          ? defaultAction.swipeHint
          : defaultAction.swipeSnoozeHint
        : gt`Opens the thread. Swipe left for ${{ actions: [primaryAction.label, secondaryAction?.label].filter(Boolean).join(", ") }}.`;

  const projectIconFallbacks = props.projectIconFallbacks ?? [];
  const muteTitle =
    status === "ready" &&
    recede &&
    !multiSelected &&
    !syncing &&
    !pendingSync &&
    !isRegeneratingTitle;
  const titleColor = selected
    ? selectedThreadRowColors.foregroundClassName
    : inGroupCard
      ? statePart === "quiet"
        ? "text-foreground-muted"
        : "text-foreground"
      : muteTitle
        ? rowAppearance.mutedForegroundClassName
        : (busyTone?.text ?? rowAppearance.foregroundClassName);
  const visibleEnvironmentLabel =
    compactGroupCard && props.groupCardHideMachine === true ? null : props.environmentLabel;
  const secondaryToneText = inGroupCard
    ? "text-foreground-muted"
    : rowAppearance.tertiaryForegroundClassName;
  const secondaryToneIcon = inGroupCard
    ? "accent-foreground-muted"
    : rowAppearance.tertiaryIconTintClassName;
  const rowItemContent: ThreadRowItemContent = {
    environmentId: thread.environmentId,
    title: thread.title,
    priorityBadge: props.preview ? null : <ThreadPriorityBadge thread={thread} />,
    titleClassName: cn(
      "text-base",
      (inGroupCard ? statePart !== "quiet" : !recede) && "font-t3-medium",
      titleColor,
      isRegeneratingTitle && !busyTone && "opacity-55",
    ),
    project: props.project,
    projectIconFallbacks,
    branch: thread.branch,
    isWorktree: Boolean(thread.worktreePath?.trim()),
    issues: thread.issues,
    issueAction:
      !props.preview && !selectionMode && issueBadgeLabel
        ? { label: issueBadgeLabel, onPress: handleOpenIssues }
        : null,
    pr: fit.pullRequest ? pr : null,
    pullRequestAction:
      !props.preview && !selectionMode && prBadgeLabel
        ? { label: prBadgeLabel, onPress: handleOpenPullRequests }
        : null,
    environmentLabel: visibleEnvironmentLabel,
    environmentMachine: props.environmentMachine,
    agents: providerInstance
      ? {
          instance: providerInstance,
          iconUrl: providerIconUrl,
          nameLabel: providerNameLabel,
          earlier: props.outline ? [] : providerStack.slice(0, -1),
        }
      : null,
    subagents: thread.runningSubagentCount ?? 0,
    timeLabel,
    metrics,
    tone: {
      text: selected
        ? selectedThreadRowColors.mutedForegroundClassName
        : (busyTone?.text ?? secondaryToneText),
      icon: selected
        ? selectedThreadRowColors.mutedIconTintClassName
        : (busyTone?.icon ?? secondaryToneIcon),
      mutedIcon: rowAppearance.mutedIconTintClassName,
      time: selected
        ? selectedThreadRowColors.foregroundClassName
        : (busyTone?.text ?? secondaryToneText),
      providerSurfaceColor: inGroupCard
        ? theme["--color-card"]
        : rowAppearance.providerIconSurfaceColor,
    },
  };
  const questionBadge = questionLabel ? (
    <ThreadCoordinationBadge
      status="child_needs_attention"
      label={fit.badgeWords ? questionLabel : String(questionCount)}
      countOnly={!fit.badgeWords}
      selected={selected}
    />
  ) : null;
  const coordinationBadge =
    !pendingSync && coordinationStatus !== null && coordinationBadgeLabel !== null ? (
      <ThreadCoordinationBadge
        status={coordinationStatus}
        label={fit.badgeWords ? coordinationBadgeLabel : coordinationCount}
        countOnly={!fit.badgeWords}
        selected={selected}
      />
    ) : null;
  const onToggleDelegatedTasks = props.onToggleDelegatedTasks;
  const delegatedTasksPill =
    props.delegatedTasks !== undefined && onToggleDelegatedTasks !== undefined ? (
      <ThreadDelegatedTasksPill
        pill={props.delegatedTasks}
        selected={selected}
        countOnly={!fit.badgeWords}
        onToggle={() => onToggleDelegatedTasks(`${thread.environmentId}:${thread.id}`)}
      />
    ) : null;
  const pinIndicator =
    showPinIndicator && fit.pin ? (
      <SymbolView
        name="pin"
        size={11}
        tintColorClassName={
          selected
            ? selectedThreadRowColors.mutedIconTintClassName
            : rowAppearance.mutedIconTintClassName
        }
        type="monochrome"
      />
    ) : null;
  const hostPressureIcon = hostPressure ? (
    <ThreadHostPressureIcon
      note={hostPressure}
      tintColorClassName={
        selected ? selectedThreadRowColors.iconTintClassName : "accent-warning-foreground"
      }
    />
  ) : null;
  const hasTopTrailing =
    !phoneRow &&
    Boolean(
      questionBadge ||
      coordinationBadge ||
      delegatedTasksPill ||
      props.hasQueuedMessages ||
      pinIndicator ||
      hostPressureIcon,
    );
  const hasBadges = Boolean(questionBadge || coordinationBadge || delegatedTasksPill);
  const statusShrinks = phoneRow || !hasBadges || !fit.badgeWords;
  const phoneStatusNode =
    rowState?.kind === "pending" ? (
      <Text className={cn("text-xs", rowItemContent.tone.time)}>{pendingLabel}</Text>
    ) : rowState?.kind === "snoozed" ? (
      <SnoozeWakeLabel label={snoozeWakeLabelText ?? ""} selected={selected} />
    ) : rowState?.kind === "woke" ? (
      <ThreadRowStatus
        environmentId={thread.environmentId}
        selected={selected}
        shrinks={statusShrinks}
        value={{ kind: "woke", onDismiss: handleAcknowledgeWoke }}
      />
    ) : phoneLook ? (
      <ThreadRowStatus
        environmentId={thread.environmentId}
        selected={selected}
        shrinks={statusShrinks}
        value={{
          kind: "run",
          label:
            busyTone && multiSelected
              ? { ...phoneLook, className: busyTone.text, iconTintClassName: busyTone.icon }
              : phoneLook,
          timerStartedAt: statusTimerStartedAt,
        }}
      />
    ) : null;
  const groupCardStatusNode = cardLook ? (
    statePart === "quiet" && rowState?.kind === "woke" ? (
      <ThreadRowStatus
        environmentId={thread.environmentId}
        selected={selected}
        shrinks={statusShrinks}
        hideIcon
        value={{ kind: "woke", onDismiss: handleAcknowledgeWoke }}
      />
    ) : cardLook.rightLabel !== null || cardLook.showsTimer ? (
      <ThreadRowStatus
        environmentId={thread.environmentId}
        selected={selected}
        shrinks={statusShrinks}
        hideIcon
        value={{
          kind: "run",
          label: {
            label: cardLook.rightLabel,
            icon: "circle.dashed",
            className: cardLook.rightClassName,
            iconTintClassName: "",
          },
          timerStartedAt: statusTimerStartedAt,
        }}
      />
    ) : null
  ) : undefined;
  const statusNode = cardLook ? (
    groupCardStatusNode
  ) : phoneRow ? (
    phoneStatusNode
  ) : pendingSync ? (
    <Text className={cn("text-xs", rowItemContent.tone.time)}>{pendingLabel}</Text>
  ) : showsWoke ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      shrinks={statusShrinks}
      value={{ kind: "woke", onDismiss: handleAcknowledgeWoke }}
    />
  ) : statusEntry ? (
    <ThreadRowStatus
      environmentId={thread.environmentId}
      selected={selected}
      shrinks={statusShrinks}
      value={{
        kind: "run",
        label: fit.statusWord ? statusEntry : { ...statusEntry, label: null },
        timerStartedAt: statusTimerStartedAt,
      }}
    />
  ) : undefined;
  const replacesProjectIcon =
    selectionMode &&
    !grouped &&
    Boolean(props.project) &&
    VISIBLE_ROW_LINES.some((line) => rowLayout[line].some((token) => token.id === "projectIcon"));
  const checkboxSize =
    replacesProjectIcon ||
    (selectionMode && variant !== "card" && !inFolder && Boolean(props.project))
      ? Math.round(metrics.projectIconSize)
      : 22;
  const selectionCheckbox = selectionMode ? (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      className="justify-center"
      style={
        (variant === "card" || (phoneDefault && inFolder)) && !replacesProjectIcon
          ? { height: metrics.titleLineHeight }
          : undefined
      }
    >
      <View
        className={cn(
          "items-center justify-center",
          multiSelected ? "border-primary bg-primary" : "border-secondary-border bg-transparent",
        )}
        style={{
          width: checkboxSize,
          height: checkboxSize,
          borderRadius: checkboxSize / 2,
          borderWidth: 1.75,
        }}
      >
        {multiSelected ? (
          <SymbolView
            name="checkmark"
            size={12}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
            weight="bold"
          />
        ) : null}
      </View>
    </View>
  ) : null;

  const cardContent = (
    <ThreadRowLines
      content={rowItemContent}
      // A grouped row shows what differs in its group, but the phone's own row is the same everywhere.
      layout={lineLayout}
      squeezed={fit.squeezed}
      hidesTime={phoneRow}
      detail={
        phoneRow && (activityLabel !== null || hostPressureIcon !== null)
          ? {
              text: activityLabel,
              besideError: activity?.kind === "children-need-you",
              trailing: hostPressureIcon,
            }
          : null
      }
      projectIconReplacement={replacesProjectIcon ? selectionCheckbox : undefined}
      error={
        showsError
          ? {
              text: thread.runtime?.lastError ?? "",
              className: selected
                ? selectedThreadRowColors.mutedForegroundClassName
                : status === "limited"
                  ? "text-warning-foreground"
                  : "text-danger-foreground",
            }
          : null
      }
      topTrailing={
        hasTopTrailing ? (
          <>
            {questionBadge}
            {coordinationBadge}
            {delegatedTasksPill}
            {props.hasQueuedMessages ? <QueuedMessageIcon selected={selected} /> : null}
            {pinIndicator}
            {hostPressureIcon}
          </>
        ) : undefined
      }
      status={statusNode}
      belowTitle={
        props.searchMatch ? (
          <ThreadSearchMatchExcerpt
            sidebar={sidebarPane}
            match={props.searchMatch}
            query={props.searchQuery ?? ""}
            selected={selected}
          />
        ) : null
      }
    />
  );

  // Keep one View around ThreadRowLines so sync/busy opacity changes do not remount its subtree mid-tap.
  const dimmedCardContent = (
    <View style={fadeCard ? FADED_CARD_STYLE : syncDimmed ? SYNC_DIMMED_STYLE : undefined}>
      {cardContent}
    </View>
  );

  const cardInnerContent = cardLook ? (
    <View className="flex-row items-center gap-2.5">
      <View
        className="w-4 items-center justify-center"
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        {cardLook.leftIcon.kind === "dot" ? (
          <View className="h-1.5 w-1.5 rounded-full bg-foreground-muted" />
        ) : (
          <SymbolView
            name={cardLook.leftIcon.name}
            size={STATUS_ICON_SIZE}
            tintColorClassName={cardLook.leftIcon.tintClassName}
            type="monochrome"
            weight="semibold"
          />
        )}
      </View>
      <View className="min-w-0 flex-1">{dimmedCardContent}</View>
    </View>
  ) : (
    dimmedCardContent
  );

  const fadedCardContent = props.outline ? (
    <View>
      <View className="pl-2" style={{ marginLeft: metrics.projectIconSize }}>
        {cardInnerContent}
        {!phoneRow && snoozedRow && snoozeWakeLabelText ? (
          <Text className={cn("text-xs", rowItemContent.tone.text)}>{snoozeWakeLabelText}</Text>
        ) : null}
      </View>
    </View>
  ) : (
    cardInnerContent
  );

  const selectableCardContent =
    selectionMode && !replacesProjectIcon ? (
      <View className="flex-row items-start gap-3">
        {selectionCheckbox}
        <View className="min-w-0 flex-1">{fadedCardContent}</View>
      </View>
    ) : (
      fadedCardContent
    );

  const showsSlimIssues =
    Boolean(firstIssue) && !rowLayout.hidden.some((token) => token.id === "issues");
  const slimAccessibilityActions = useMemo(
    () => [
      ...(toggleDelegatedTasksLabel !== null
        ? [{ name: "toggleDelegatedTasks", label: toggleDelegatedTasksLabel }]
        : []),
      ...(showsSlimIssues && issueBadgeLabel && !props.preview
        ? [{ name: "openIssues", label: issueBadgeLabel }]
        : []),
      ...(inFolder && showsWoke && !pendingSync && !props.preview
        ? [{ name: "dismissWoke", label: gt`Dismiss Woke notification` }]
        : []),
      ...(hostPressure ? [{ name: "hostPressure", label: hostPressure.title }] : []),
    ],
    [
      gt,
      hostPressure,
      inFolder,
      issueBadgeLabel,
      pendingSync,
      props.preview,
      showsSlimIssues,
      showsWoke,
      toggleDelegatedTasksLabel,
    ],
  );

  const selectionHint = multiSelected ? gt`Deselects this thread.` : gt`Selects this thread.`;
  const rowBackgroundClassName = inGroupCard ? "bg-card" : rowAppearance.className;
  const swipeBackgroundColor = inGroupCard
    ? theme["--color-card"]
    : rowAppearance.swipeBackgroundColor;
  const cardStyle = inGroupCard
    ? {
        backgroundColor:
          multiSelected && !selected ? theme["--color-thread-hover"] : theme["--color-card"],
      }
    : multiSelected && !selected
      ? { ...rowAppearance.cardStyle, backgroundColor: theme["--color-thread-hover"] }
      : rowAppearance.cardStyle;
  const slimStyle = inGroupCard
    ? {
        backgroundColor:
          multiSelected && !selected ? theme["--color-thread-hover"] : theme["--color-card"],
      }
    : multiSelected && !selected
      ? { ...rowAppearance.style, backgroundColor: theme["--color-thread-hover"] }
      : rowAppearance.style;

  // Without a swipeable, Pressable treats a drag across the row as a tap.
  const pressStartX = useRef<number | null>(null);
  const rowPress = (close: () => void) => ({
    onPressIn:
      primaryAction === null
        ? (event: GestureResponderEvent) => {
            pressStartX.current = event.nativeEvent.pageX;
          }
        : undefined,
    onPress: (event: GestureResponderEvent) => {
      if (
        primaryAction === null &&
        pressStartX.current !== null &&
        Math.abs(event.nativeEvent.pageX - pressStartX.current) > 8
      )
        return;
      close();
      if (selectionMode) onToggleMultiSelect?.(thread);
      else onSelectThread(thread);
    },
  });
  const rowContent = (close: () => void) =>
    cardRow ? (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        className={cn(
          rowBackgroundClassName,
          (grouped || phoneRow) && "min-h-[44px] justify-center android:min-h-[48px]",
        )}
        accessibilityHint={
          selectionMode ? selectionHint : props.preview ? undefined : swipeAccessibilityHint
        }
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole={selectionMode ? "checkbox" : "button"}
        accessibilityState={selectionMode ? { checked: multiSelected } : { selected }}
        accessibilityActions={selectionMode ? undefined : rowAccessibilityActions}
        onAccessibilityAction={
          selectionMode
            ? undefined
            : (event) => {
                if (event.nativeEvent.actionName === "toggleDelegatedTasks")
                  handleToggleDelegatedTasks();
                if (event.nativeEvent.actionName === "openPullRequests") handleOpenPullRequests();
                if (event.nativeEvent.actionName === "openIssues") handleOpenIssues();
                if (event.nativeEvent.actionName === "dismissWoke") handleAcknowledgeWoke();
                if (event.nativeEvent.actionName === "hostPressure" && hostPressure) {
                  showThreadHostPressureNote(hostPressure);
                }
              }
        }
        {...rowPress(close)}
        style={cardStyle}
      >
        {props.outline?.color ? (
          <ThreadGroupTint color={props.outline.color} end={props.groupEnd === true} />
        ) : null}
        {grouped ? (
          <ThreadGroupRail
            end={props.groupEnd === true}
            active={props.groupActive === true}
            sidebarPane={sidebarPane}
          />
        ) : null}
        {sidebarPane ? (
          selectableCardContent
        ) : (
          <View>
            <View
              className={
                inGroupCard
                  ? "px-3 py-1.5"
                  : inFolder && !grouped
                    ? cn("py-1.5", THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME)
                    : THREAD_LIST_ROW_CONTENT_CLASS_NAME
              }
            >
              {selectableCardContent}
            </View>
            {THREAD_LIST_ROW_DIVIDERS &&
            !inGroupCard &&
            props.showTrailingDivider !== false &&
            (!grouped || props.groupEnd) &&
            (grouped || !inFolder) ? (
              <View className="ml-5 h-px bg-border-subtle" />
            ) : null}
          </View>
        )}
      </RowPressable>
    ) : (
      <RowPressable
        key={`${thread.environmentId}:${thread.id}`}
        interactionClassName={rowAppearance.interactionClassName}
        interactionOpacity={rowAppearance.interactionOpacity}
        accessibilityHint={
          selectionMode ? selectionHint : props.preview ? undefined : swipeAccessibilityHint
        }
        accessibilityLabel={rowAccessibilityLabel}
        accessibilityRole={selectionMode ? "checkbox" : "button"}
        accessibilityState={selectionMode ? { checked: multiSelected } : { selected }}
        accessibilityActions={selectionMode ? undefined : slimAccessibilityActions}
        onAccessibilityAction={
          selectionMode
            ? undefined
            : (event) => {
                if (event.nativeEvent.actionName === "toggleDelegatedTasks")
                  handleToggleDelegatedTasks();
                if (event.nativeEvent.actionName === "openIssues") handleOpenIssues();
                if (event.nativeEvent.actionName === "dismissWoke") handleAcknowledgeWoke();
                if (event.nativeEvent.actionName === "hostPressure" && hostPressure) {
                  showThreadHostPressureNote(hostPressure);
                }
              }
        }
        className={rowBackgroundClassName}
        {...rowPress(close)}
        style={slimStyle}
      >
        <View
          style={syncDimmed ? SYNC_DIMMED_STYLE : undefined}
          className={cn(
            "flex-row items-center gap-2",
            inFolder
              ? cn(
                  "min-h-[38px] py-1.5",
                  sidebarPane
                    ? THREAD_LIST_SIDEBAR_FOLDER_ROW_CONTENT_CLASS_NAME
                    : THREAD_LIST_FOLDER_ROW_CONTENT_CLASS_NAME,
                )
              : cn("min-h-[44px] py-2", THREAD_LIST_ROW_CONTENT_CLASS_NAME, sidebarPane && "px-3"),
          )}
        >
          {selectionMode && !inFolder && props.project ? (
            selectionCheckbox
          ) : (
            <>
              {selectionCheckbox}
              {!inFolder && props.project ? (
                <View className={selected && snoozedRow ? undefined : "opacity-40"}>
                  <ProjectFavicon
                    environmentId={thread.environmentId}
                    faviconPath={props.project.faviconPath}
                    projectIcon={props.project.projectIcon}
                    size={metrics.projectIconSize}
                    projectTitle={props.project.title}
                    workspaceRoot={props.project.workspaceRoot}
                    fallbackProjects={projectIconFallbacks}
                  />
                </View>
              ) : null}
            </>
          )}
          {props.preview ? null : <ThreadPriorityBadge thread={thread} />}
          <View className="min-w-12 flex-1">
            <Text
              className={cn(
                "text-base",
                inFolder && !recede && "font-t3-medium",
                inFolder || selected ? titleColor : rowAppearance.mutedForegroundClassName,
                ((isRegeneratingTitle && !busyTone) || (inFolder && fadeCard)) && "opacity-55",
              )}
              numberOfLines={1}
            >
              {thread.title}
            </Text>
            {!inFolder && providerNameLabel ? (
              <Text
                className={cn(
                  "text-xs",
                  selected
                    ? selectedThreadRowColors.mutedForegroundClassName
                    : rowAppearance.tertiaryForegroundClassName,
                )}
                ellipsizeMode="middle"
                numberOfLines={1}
              >
                {providerNameLabel}
              </Text>
            ) : null}
            {activityLabel !== null ? (
              <Text className={cn("text-xs", rowItemContent.tone.text)} numberOfLines={1}>
                {activityLabel}
              </Text>
            ) : null}
            {props.searchMatch ? (
              <ThreadSearchMatchExcerpt
                sidebar={sidebarPane}
                match={props.searchMatch}
                query={props.searchQuery ?? ""}
                selected={selected}
              />
            ) : null}
          </View>
          {phoneRow ? null : (
            <>
              {questionBadge}
              {coordinationBadge}
              {delegatedTasksPill}
              {pinIndicator}
            </>
          )}
          {hostPressureIcon}
          {showsSlimIssues
            ? threadRowItemNode({ id: "issues", form: null, key: "issues" }, rowItemContent, m)
            : null}
          {props.hasQueuedMessages && !phoneRow ? <QueuedMessageIcon selected={selected} /> : null}
          {(phoneRow ? showsSlimPhoneStatus : inFolder) && statusNode ? (
            fadeCard ? (
              <View className={cn("flex-row opacity-55", statusShrinks && "shrink")}>
                {statusNode}
              </View>
            ) : (
              statusNode
            )
          ) : !pendingSync && snoozedRow && snoozeWakeLabelText !== undefined ? (
            <SnoozeWakeLabel label={snoozeWakeLabelText} selected={selected} />
          ) : phoneRow && inFolder ? null : (
            <Text
              className={cn(
                inFolder ? "text-xs tabular-nums" : "font-mono text-sm tabular-nums",
                selected
                  ? selectedThreadRowColors.mutedForegroundClassName
                  : rowAppearance.tertiaryForegroundClassName,
              )}
            >
              {timeLabel}
            </Text>
          )}
        </View>
      </RowPressable>
    );

  if (props.preview || selectionMode || (!canUseMenu && viewMenuItems.length === 0))
    return <View style={swipeContainerStyle}>{rowContent(() => {})}</View>;

  const withMenu = (close: () => void) => (
    <Menu
      accessibilityLabel={rowAccessibilityLabel}
      actions={
        !canUseMenu
          ? viewMenuItems
          : triageOnly
            ? menuActions.filter(
                ({ id = "" }) => TRIAGE_MENU_ACTION_IDS.has(id) || VIEW_MENU_ACTION_IDS.has(id),
              )
            : menuActions
      }
      onPressAction={handleMenuAction}
      shouldOpenOnLongPress
    >
      {rowContent(close)}
    </Menu>
  );
  return (
    <View collapsable={false}>
      {customSnoozeOpen && (
        <CustomSnoozeSheet onClose={() => setCustomSnoozeOpen(false)} onSnooze={handleSnooze} />
      )}
      {!primaryAction || !canUseMenu ? (
        <View style={swipeContainerStyle}>{withMenu(() => {})}</View>
      ) : (
        <ThreadSwipeable
          dormant={dormant}
          threadKey={`${thread.environmentId}:${thread.id}`}
          backgroundColor={swipeBackgroundColor}
          compactActions={variant !== "card"}
          containerStyle={swipeContainerStyle}
          enableTrackpadSwipe
          fullSwipeAction={buttons.primary === null ? "none" : "primary"}
          fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
          listAnimatesLayout
          onDelete={handleDelete}
          onSwipeableClose={props.onSwipeableClose}
          onSwipeableWillOpen={props.onSwipeableWillOpen}
          primaryAction={primaryAction}
          secondaryAction={secondaryAction}
          resetKey={`${thread.environmentId}:${thread.id}:${variant}:${snoozedRow}:${thread.settledAt}:${thread.unsettledAt}:${thread.snoozedUntil}:${thread.pinnedAt}:${buttons.primary}:${buttons.secondary}`}
          simultaneousWith={props.simultaneousSwipeGesture}
          threadTitle={thread.title}
        >
          {withMenu}
        </ThreadSwipeable>
      )}
    </View>
  );
});

export type ThreadRowMetrics = ReturnType<typeof useThreadRowMetrics>;

export function useThreadRowMetrics() {
  const { fontScale } = useWindowDimensions();
  const titleTypography = useScaledTextRole("body");
  const metadataTypography = useScaledTextRole("label");
  // Android's nonlinear system text scaling can differ from the fontScale estimate.
  const [androidTitleLineHeight, setTitleLineHeight] = useState(
    titleTypography.lineHeight * fontScale,
  );
  const titleLineHeight =
    Platform.OS === "android" ? androidTitleLineHeight : titleTypography.lineHeight * fontScale;
  return {
    titleLineHeight,
    metadataLineHeight: metadataTypography.lineHeight * fontScale,
    projectIconSize: titleTypography.fontSize * 1.25 * fontScale,
    machineIconSize: metadataTypography.fontSize * fontScale,
    onTitleTextLayout:
      Platform.OS === "android"
        ? ({ nativeEvent }: TextLayoutEvent) => {
            const firstLine = nativeEvent.lines[0];
            if (firstLine && Math.abs(firstLine.height - titleLineHeight) > 0.5) {
              setTitleLineHeight(firstLine.height);
            }
          }
        : undefined,
  };
}

/** What a thread row shows for each layout item, so the list and the settings preview match. */
export interface ThreadRowItemContent {
  readonly priorityBadge?: ReactNode;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly titleClassName: string;
  readonly project:
    | (Pick<
        ComponentProps<typeof ProjectFavicon>,
        "faviconPath" | "projectIcon" | "workspaceRoot"
      > & {
        readonly title: string;
      })
    | null;
  readonly projectIconFallbacks?: ComponentProps<typeof ProjectFavicon>["fallbackProjects"];
  readonly branch: string | null;
  readonly isWorktree?: boolean;
  readonly issues: ReadonlyArray<{ readonly displayKey: string }> | undefined;
  /** Makes the linked issue badge a button; the settings preview leaves it inert. */
  readonly issueAction?: { readonly label: string; readonly onPress: () => void } | null;
  readonly pr: ThreadPrPresentation | null;
  /** Makes the pull request badge a button; the settings preview leaves it inert. */
  readonly pullRequestAction?: { readonly label: string; readonly onPress: () => void } | null;
  readonly environmentLabel: string | null;
  readonly environmentMachine?: EnvironmentMachineKind | undefined;
  readonly agents: {
    readonly instance: ThreadRowProviderInstance;
    readonly iconUrl: string | null | undefined;
    readonly nameLabel: string | null;
    /** Providers the thread was handed off from, oldest first. */
    readonly earlier?: ReadonlyArray<ThreadListProvider>;
  } | null;
  /** Subagents the thread is running. */
  readonly subagents: number;
  readonly timeLabel: string;
  readonly metrics: ThreadRowMetrics;
  readonly tone: {
    readonly text: string;
    readonly icon: string;
    readonly mutedIcon: string;
    readonly time: string;
    readonly providerSurfaceColor: string | undefined;
  };
}

function ThreadWorktreeSymbol(props: {
  readonly size: number;
  readonly tintColorClassName: string;
}) {
  const badgeSize = Math.max(7, Math.round((9 * props.size) / 16));
  return (
    <View style={{ width: props.size, height: props.size }}>
      <SymbolView
        name="folder"
        size={props.size}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
      />
      <View
        className="absolute"
        style={{ right: -Math.round(props.size / 6), bottom: -Math.round(props.size / 6) }}
      >
        <SymbolView
          name="arrow.triangle.branch"
          size={badgeSize}
          tintColorClassName={props.tintColorClassName}
          type="monochrome"
        />
      </View>
    </View>
  );
}

/** Null when the thread has nothing to show for the item. */
export function threadRowItemNode(
  token: SidebarRowToken,
  content: ThreadRowItemContent,
  m: M = mSource,
): ReactNode {
  const { metrics, tone, project, pr, agents } = content;
  switch (token.id) {
    case "title":
      return (
        <Text
          className={content.titleClassName}
          numberOfLines={token.form === "truncate" ? 1 : 2}
          onTextLayout={metrics.onTitleTextLayout}
        >
          {content.priorityBadge}
          {content.title}
        </Text>
      );
    case "projectIcon":
      return project ? (
        <ProjectFavicon
          environmentId={content.environmentId}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          size={metrics.projectIconSize}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          fallbackProjects={content.projectIconFallbacks ?? []}
        />
      ) : null;
    case "projectName":
      return project ? (
        <Text className={cn("text-xs", tone.text)} numberOfLines={1}>
          {project.title}
        </Text>
      ) : null;
    case "environment":
      return content.environmentLabel ? (
        <View className="min-w-0 flex-row items-center gap-1">
          {content.environmentMachine ? (
            <EnvironmentMachineSymbol
              kind={content.environmentMachine}
              size={metrics.machineIconSize}
              tintColorClassName={tone.icon}
            />
          ) : null}
          {/* Icon only needs an icon: a machine of unknown kind shows its name instead. */}
          {token.form === "compact" && content.environmentMachine ? null : (
            <Text className={cn("shrink text-xs", tone.text)} numberOfLines={1}>
              {content.environmentLabel}
            </Text>
          )}
        </View>
      ) : null;
    case "branch":
      return content.branch ? (
        <View className="min-w-0 flex-row items-center gap-1">
          {content.isWorktree ? (
            <ThreadWorktreeSymbol size={metrics.machineIconSize} tintColorClassName={tone.icon} />
          ) : (
            <SymbolView
              name="arrow.triangle.branch"
              size={metrics.machineIconSize}
              tintColorClassName={tone.icon}
            />
          )}
          {token.form === "compact" ? null : (
            <Text
              className={cn("shrink text-xs", tone.text)}
              ellipsizeMode="middle"
              numberOfLines={1}
            >
              {content.branch}
            </Text>
          )}
        </View>
      ) : null;
    case "issues": {
      if (!content.issues?.[0]) return null;
      const badge = (
        <>
          <SymbolView name="git.issue" size={12} tintColorClassName={tone.icon} />
          <Text className={cn("font-mono text-xs", tone.text)}>
            {content.issues.length === 1
              ? content.issues[0].displayKey.replace(/^#/, "")
              : `+${content.issues.length}`}
          </Text>
        </>
      );
      return content.issueAction ? (
        <LongPressable
          className="-m-2.5 flex-row items-center gap-1 p-2.5"
          accessibilityRole="button"
          accessibilityLabel={content.issueAction.label}
          onPress={content.issueAction.onPress}
          onLongPress={() => undefined}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          {badge}
        </LongPressable>
      ) : (
        <View className="flex-row items-center gap-1">{badge}</View>
      );
    }
    case "pullRequest": {
      if (!pr) return null;
      const badge = (
        <>
          <SymbolView
            name={
              pr.kind === "stack"
                ? PullRequestGlyph.stack
                : pr.state === null
                  ? PullRequestGlyph.pullRequest
                  : pullRequestStatus({ state: pr.state, isDraft: pr.isDraft }, m).icon
            }
            size={12}
            tintColorClassName={
              pr.state === null || pr.isDraft
                ? tone.mutedIcon
                : pr.state === "open"
                  ? "accent-adaptive-emerald-600-400"
                  : pr.state === "closed"
                    ? "accent-adaptive-rose-600-400"
                    : "accent-adaptive-violet-600-400"
            }
          />
          <Text
            accessibilityLabel={pr.accessibilityLabel}
            className={cn("font-mono text-xs", pr.textClassName)}
          >
            {pr.label}
          </Text>
        </>
      );
      return content.pullRequestAction ? (
        <LongPressable
          // Padding cancelled by negative margin grows the touch target into
          // the row padding without moving the badge.
          className="-m-2.5 flex-row items-center gap-1 p-2.5"
          accessibilityRole="button"
          accessibilityLabel={content.pullRequestAction.label}
          onPress={content.pullRequestAction.onPress}
          // Handle long-press so opening the iOS row menu cannot also open the PR on release.
          onLongPress={() => undefined}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          {badge}
        </LongPressable>
      ) : (
        <View className="flex-row items-center gap-1">{badge}</View>
      );
    }
    case "agents":
      return agents ? (
        <View className="flex-row items-center">
          {agents.earlier?.map((provider) => (
            // Clipped, not covered: the next logo starts 6px in, and a clip holds on any row
            // background, including the hover one.
            <View key={provider.instanceId} className="mr-px w-[5px] overflow-hidden opacity-30">
              <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={12} />
            </View>
          ))}
          <ProviderInstanceIcon
            iconUrl={agents.iconUrl}
            provider={agents.instance.driverKind}
            size={14}
            displayName={agents.instance.displayName}
            accentColor={agents.instance.accentColor}
            showBadge={agents.instance.showBadge}
            surfaceColor={tone.providerSurfaceColor}
          />
          {agents.nameLabel ? (
            <Text
              className={cn("ml-1.5 text-xs", tone.text)}
              ellipsizeMode="middle"
              numberOfLines={1}
              style={{ maxWidth: 140 }}
            >
              {agents.nameLabel}
            </Text>
          ) : null}
        </View>
      ) : null;
    case "subagents":
      return content.subagents > 0 ? (
        <View className="flex-row items-center gap-1">
          <SymbolView name="robot" size={12} tintColorClassName={tone.icon} />
          <Text className={cn("font-mono text-xs", tone.text)}>{content.subagents}</Text>
        </View>
      ) : null;
    case "time":
      return content.timeLabel ? (
        <Text className={cn("text-xs tabular-nums", tone.time)}>{content.timeLabel}</Text>
      ) : null;
    case "spacer":
      return <View className="flex-1" />;
    case "terminals":
      return null;
  }
}

const isTextItem = (token: SidebarRowToken) =>
  token.id === "title" ||
  token.id === "projectName" ||
  ((token.id === "branch" || token.id === "environment") && token.form !== "compact");

const VISIBLE_ROW_LINES = ["top", "middle", "bottom"] as const;

/** The lines of a thread card, laid out as `layout` says. */
export function ThreadRowLines(props: {
  readonly content: ThreadRowItemContent;
  readonly layout: SidebarRowLayout;
  /** Replaces the project icon in place (e.g. multi-select checkbox without shifting titles). */
  readonly projectIconReplacement?: ReactNode;
  /** A failed run's error, shown on the line under the title. */
  readonly error?: { readonly text: string; readonly className: string } | null;
  /** Follows the machine on the line under the title. A failed run's error takes its place. */
  readonly detail?: {
    readonly text: string | null;
    /** The text asks for the user, so it stands before an error instead of giving way to it. */
    readonly besideError?: boolean;
    readonly trailing: ReactNode;
  } | null;
  /** The row shows a status or nothing where the time goes. */
  readonly hidesTime?: boolean;
  /** The run status. It takes the Time item's place, or ends the top line when Time is hidden. */
  readonly status?: ReactNode;
  readonly topTrailing?: ReactNode;
  readonly belowTitle?: ReactNode;
  /** The top line has no space for its status, even with the least of each other item. */
  readonly squeezed?: boolean;
}) {
  const m = useMessages();
  const { content, layout } = props;
  const { metrics } = content;
  const status = props.status ?? null;
  const titleLine =
    VISIBLE_ROW_LINES.find((line) => layout[line].some((token) => token.id === "title")) ?? "top";
  const titleLineIndex = VISIBLE_ROW_LINES.indexOf(titleLine);
  const nodes = new Map<SidebarRowToken, ReactNode>();
  const itemNode = (token: SidebarRowToken) => {
    if (nodes.has(token)) return nodes.get(token);
    const node =
      token.id === "time" && (status !== null || props.hidesTime)
        ? status
        : token.id === "projectIcon" &&
            props.projectIconReplacement !== undefined &&
            content.project
          ? props.projectIconReplacement
          : threadRowItemNode(token, content, m);
    nodes.set(token, node);
    return node;
  };
  // A failed run's error takes the line under the title, as it always has, even when that line
  // would fold. It replaces the line's text items and keeps its badges.
  const underTitle = titleLine === "bottom" ? "middle" : "bottom";
  const detailLine = props.error || props.detail ? underTitle : null;
  const resolvedLines = resolveSidebarRowLines({
    lines: layout,
    titleLine,
    keepLines: detailLine ? [...layout.keepLines, detailLine] : layout.keepLines,
    hasContent: (token) => itemNode(token) !== null,
  });
  // A line with no items still folds, so the error gets an empty one.
  const lines =
    detailLine && resolvedLines[detailLine] === null
      ? { ...resolvedLines, [detailLine]: [] }
      : resolvedLines;
  // A time that ends the top line sits in the trailing slot. Agents from a folded line join
  // after it, so the slot reads the layout, not the resolved line.
  const slotTime = layout.top.at(-1)?.id === "time" ? layout.top.at(-1) : undefined;
  // A hidden time leaves the status in the trailing slot, so a status is never lost.
  const timeShown = VISIBLE_ROW_LINES.some((line) =>
    layout[line].some((token) => token.id === "time"),
  );
  const trailing = slotTime ? itemNode(slotTime) : timeShown ? null : status;
  const showsTopTrailing = trailing !== null || Boolean(props.topTrailing);
  // Lines under the title start where the title text does.
  const titleTextInset = layout[titleLine]
    .slice(
      0,
      layout[titleLine].findIndex((token) => token.id === "title"),
    )
    .some((token) => token.id === "projectIcon" && content.project)
    ? metrics.projectIconSize + 8
    : 0;
  const renderDetail = (tokens: ReadonlyArray<SidebarRowToken>) => {
    if (!props.detail) return renderItems(tokens, false);
    const { text, trailing } = props.detail;
    const machine = tokens.findIndex((token) => token.id === "environment");
    const followsMachine = machine >= 0 && itemNode(tokens[machine]!) !== null;
    return (
      <>
        {renderItems(tokens.slice(0, machine + 1), false)}
        {text !== null ? (
          // The machine name gives way first, so large text does not cut the count.
          <Text className={cn("max-w-[80%] shrink-0 text-xs", content.tone.text)} numberOfLines={1}>
            {followsMachine ? `· ${text}` : text}
          </Text>
        ) : null}
        {trailing}
        {renderItems(tokens.slice(machine + 1), false)}
      </>
    );
  };
  const renderItems = (
    tokens: ReadonlyArray<SidebarRowToken>,
    onTitleLine: boolean,
    squeezed = false,
  ) =>
    tokens.map((token) => {
      const node = itemNode(token);
      if (node === null) return null;
      const grows =
        token.id === "spacer" ||
        (token.id === "title" && (squeezed || !tokens.some((other) => other.id === "spacer")));
      // Only the icon of a text item is left on a squeezed line.
      const hasIcon = token.id === "branch" || token.id === "environment";
      const iconOnly = squeezed && !grows && isTextItem(token);
      if (iconOnly && !hasIcon) return null;
      // Title lines use items-start so wrapped titles stay anchored; center sibling items on line 1.
      const alignToTitleFirstLine = onTitleLine && token.id !== "title" && token.id !== "spacer";
      return (
        <View
          key={token.key}
          className={cn(
            token.id === "title" ? "min-w-12" : "min-w-0",
            grows
              ? "flex-1"
              : iconOnly
                ? "shrink-0 overflow-hidden"
                : isTextItem(token) || (squeezed && token.id === "time")
                  ? "shrink"
                  : "shrink-0",
            alignToTitleFirstLine && "justify-center",
          )}
          style={[
            alignToTitleFirstLine && { minHeight: metrics.titleLineHeight },
            hasIcon && { minWidth: metrics.machineIconSize },
            iconOnly && { width: metrics.machineIconSize },
          ]}
        >
          {node}
        </View>
      );
    });
  const visibleLines = VISIBLE_ROW_LINES.filter((line) => lines[line] !== null);
  return (
    <>
      {visibleLines.map((line, visibleIndex) => {
        const tokens = lines[line]!;
        const isTitleLine = line === titleLine;
        const lineIndex = VISIBLE_ROW_LINES.indexOf(line);
        const shown =
          line === "top" && slotTime ? tokens.filter((token) => token !== slotTime) : tokens;
        const squeezed = line === "top" && props.squeezed === true;
        const hasSpacer = tokens.some((token) => token.id === "spacer");
        // A text beside the title gives way before the status does.
        const textGivesWay =
          !squeezed &&
          shown.some((token) => isTextItem(token) && (token.id !== "title" || hasSpacer));
        return (
          <View key={line}>
            <View
              className={cn(
                "flex-row gap-2",
                visibleIndex > 0 && "mt-1",
                isTitleLine ? "items-start" : "items-center",
              )}
              style={{
                // A kept line holds its height even when it has nothing to show.
                minHeight: isTitleLine ? metrics.titleLineHeight : metrics.metadataLineHeight,
                paddingLeft: lineIndex > titleLineIndex ? titleTextInset : 0,
              }}
            >
              {line === detailLine && props.error ? (
                <>
                  {props.detail?.besideError ? (
                    <Text
                      className={cn("max-w-[80%] shrink-0 text-xs", content.tone.text)}
                      numberOfLines={1}
                    >
                      {props.detail.text}
                    </Text>
                  ) : null}
                  <Text className={cn("flex-1 text-xs", props.error.className)} numberOfLines={1}>
                    {props.detail?.besideError ? `· ${props.error.text}` : props.error.text}
                  </Text>
                  {renderItems(
                    shown.filter((token) => !isTextItem(token) && token.id !== "spacer"),
                    isTitleLine,
                  )}
                  {props.detail?.trailing}
                </>
              ) : line === detailLine ? (
                renderDetail(shown)
              ) : (
                renderItems(shown, isTitleLine, squeezed)
              )}
              {line === "top" && showsTopTrailing ? (
                <View
                  className={cn("ml-auto flex-row items-center gap-1.5", !textGivesWay && "shrink")}
                  style={{
                    minHeight: isTitleLine ? metrics.titleLineHeight : metrics.metadataLineHeight,
                  }}
                >
                  {props.topTrailing}
                  {trailing}
                </View>
              ) : null}
            </View>
            {isTitleLine && props.belowTitle ? (
              <View className="mt-1" style={{ paddingLeft: titleTextInset }}>
                {props.belowTitle}
              </View>
            ) : null}
          </View>
        );
      })}
    </>
  );
}

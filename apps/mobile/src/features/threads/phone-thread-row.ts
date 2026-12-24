import type {
  ThreadGroupCardPart,
  ThreadGroupThreadState,
} from "@deva/client-runtime/state/thread-group-rollup";
import type {
  ThreadRowActivity,
  ThreadRowState,
} from "@deva/client-runtime/state/thread-row-state";
import type { ThreadListStatus } from "@deva/client-runtime/state/thread-status";
import { msg, part, plural, type Msg, type useGT } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";

const NEEDS_YOU_STATUS = {
  label: msg({
    context: "thread status, the agent waits until the user does something outside the thread",
  })`Needs you`,
  icon: "exclamationmark.circle.fill" as AppSymbolName,
  className: "text-warning-foreground",
  iconTintClassName: "accent-warning-foreground",
};

const GROUP_CARD_LABELS = {
  approval: msg({ context: "thread status, waiting for approval" })`Approval`,
  input: msg({ context: "thread status, waiting for user input" })`Input`,
  needsYou: msg({
    context: "thread status, the agent waits until the user does something outside the thread",
  })`Needs you`,
  failed: msg({ context: "thread status" })`Failed`,
  limited: msg({ context: "thread status, usage limit reached" })`Limited`,
  offline: msg({ context: "connection status" })`Offline`,
  connecting: msg({ context: "connection status" })`Connecting`,
  reconnecting: msg({ context: "connection status" })`Reconnecting`,
  preparing: msg({ context: "thread status, its workspace is being set up" })`Setting up`,
  goal: msg({ context: "thread status, working toward a goal" })`Goal`,
  working: msg({ context: "thread status" })`Working`,
  pending: msg({ context: "thread waiting to sync with its environment" })`Pending`,
} as const;

/** The sidebar's blue is too light for small text on a light screen. */
const WORKING_COLORS = {
  className: "text-adaptive-sky-700-400",
  iconTintClassName: "accent-adaptive-sky-700-400",
};

interface StatusLook {
  readonly label: string | Msg | null;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}

export interface GroupCardRowLook {
  readonly leftIcon:
    | { readonly kind: "symbol"; readonly name: AppSymbolName; readonly tintClassName: string }
    | { readonly kind: "dot" };
  /** Word at the right of the title line, or null when the part heading already tells the state. */
  readonly rightLabel: string | Msg | null;
  readonly rightClassName: string;
  readonly showsTimer: boolean;
  /** Accessible status when the row's own status was stripped (copied subagent request). */
  readonly fallbackStatusLabel: string | Msg | null;
}

/**
 * How a default phone row renders inside a group card: state icon at the left, compact word or
 * timer on the right only when the part heading does not already say it.
 */
export function groupCardRowLook(input: {
  readonly part: ThreadGroupCardPart;
  readonly rollupState: ThreadGroupThreadState;
  readonly rowState: ThreadRowState | null;
  readonly rawStatus: ThreadListStatus;
  readonly ownStatus: ThreadListStatus;
  readonly goalActive: boolean;
  readonly hasTimer: boolean;
}): GroupCardRowLook {
  if (input.part === "needs-a-look") {
    if (input.rollupState === "failed" || input.rowState?.kind === "failed") {
      return {
        leftIcon: {
          kind: "symbol",
          name: "xmark.circle",
          tintClassName: "accent-danger-foreground",
        },
        rightLabel: GROUP_CARD_LABELS.failed,
        rightClassName: "text-danger-foreground",
        showsTimer: false,
        fallbackStatusLabel: null,
      };
    }
    if (input.rollupState === "limited" || input.rowState?.kind === "limited") {
      return {
        leftIcon: {
          kind: "symbol",
          name: "exclamationmark.circle.fill",
          tintClassName: "accent-warning-foreground",
        },
        rightLabel: GROUP_CARD_LABELS.limited,
        rightClassName: "text-warning-foreground",
        showsTimer: false,
        fallbackStatusLabel: null,
      };
    }
    if (
      input.rollupState === "offline" ||
      (input.rowState?.kind === "connection" && input.rowState.status === "offline")
    ) {
      return {
        leftIcon: {
          kind: "symbol",
          name: "wifi.slash",
          tintClassName: "accent-foreground-muted",
        },
        rightLabel: GROUP_CARD_LABELS.offline,
        rightClassName: "text-foreground-muted",
        showsTimer: false,
        fallbackStatusLabel: null,
      };
    }
    const reason =
      input.rowState?.kind === "needs-you"
        ? input.rowState.reason
        : input.rawStatus === "approval" ||
            input.rawStatus === "input" ||
            input.rawStatus === "action"
          ? input.rawStatus
          : "action";
    const rightLabel =
      reason === "approval"
        ? GROUP_CARD_LABELS.approval
        : reason === "input"
          ? GROUP_CARD_LABELS.input
          : GROUP_CARD_LABELS.needsYou;
    const icon: AppSymbolName =
      reason === "input" || reason === "queue"
        ? "questionmark.circle.fill"
        : "exclamationmark.circle.fill";
    return {
      leftIcon: { kind: "symbol", name: icon, tintClassName: "accent-warning-foreground" },
      rightLabel,
      rightClassName: "text-warning-foreground",
      showsTimer: false,
      fallbackStatusLabel: input.rowState?.kind === "needs-you" ? null : rightLabel,
    };
  }
  if (input.part === "working") {
    const rightLabel =
      input.ownStatus === "preparing"
        ? GROUP_CARD_LABELS.preparing
        : input.goalActive
          ? GROUP_CARD_LABELS.goal
          : input.hasTimer
            ? null
            : GROUP_CARD_LABELS.working;
    return {
      leftIcon: {
        kind: "symbol",
        name: "circle.dashed",
        tintClassName: WORKING_COLORS.iconTintClassName,
      },
      rightLabel,
      rightClassName: WORKING_COLORS.className,
      showsTimer: input.hasTimer,
      fallbackStatusLabel: null,
    };
  }
  if (input.part === "done") {
    return {
      leftIcon: {
        kind: "symbol",
        name: "checkmark.circle.fill",
        tintClassName: "accent-adaptive-emerald-700-300",
      },
      rightLabel: null,
      rightClassName: "text-adaptive-emerald-700-300",
      showsTimer: false,
      fallbackStatusLabel: null,
    };
  }
  if (input.rowState?.kind === "pending") {
    return {
      leftIcon: { kind: "dot" },
      rightLabel: GROUP_CARD_LABELS.pending,
      rightClassName: "text-foreground-muted",
      showsTimer: false,
      fallbackStatusLabel: null,
    };
  }
  if (input.rowState?.kind === "woke") {
    return {
      leftIcon: {
        kind: "symbol",
        name: "alarm.fill",
        tintClassName: WORKING_COLORS.iconTintClassName,
      },
      rightLabel: null,
      rightClassName: WORKING_COLORS.className,
      showsTimer: false,
      fallbackStatusLabel: null,
    };
  }
  if (input.rowState?.kind === "connection") {
    return {
      leftIcon: {
        kind: "symbol",
        name: "wifi.slash",
        tintClassName: "accent-foreground-muted",
      },
      rightLabel:
        input.rowState.status === "connecting"
          ? GROUP_CARD_LABELS.connecting
          : GROUP_CARD_LABELS.reconnecting,
      rightClassName: "text-foreground-muted",
      showsTimer: false,
      fallbackStatusLabel: null,
    };
  }
  return {
    leftIcon: { kind: "dot" },
    rightLabel: null,
    rightClassName: "text-foreground-muted",
    showsTimer: false,
    fallbackStatusLabel: null,
  };
}

/**
 * How the phone row shows its one status. Every request reads "Needs you", and a running ring
 * drops its word while a time stands beside it. The accessible name keeps the exact status.
 */
export function phoneRowStatusLook<Look extends StatusLook>(
  state: ThreadRowState,
  look: Look | undefined,
  hasTimer: boolean,
): StatusLook | undefined {
  if (state.kind === "needs-you") return NEEDS_YOU_STATUS;
  if (state.kind !== "working" || !look) return look;
  return { ...look, ...WORKING_COLORS, label: hasTimer ? null : look.label };
}

/** The words on line two after the machine. */
export function threadRowActivityLabel(
  activity: ThreadRowActivity | null,
  gt: ReturnType<typeof useGT>,
) {
  switch (activity?.kind) {
    case "children-need-you": {
      const { count } = activity;
      return gt`${plural({ count }, { "=1": "Child needs you", other: part`${{ count }} children need you` })}`;
    }
    case "children-at-work": {
      const { count } = activity;
      return gt`${plural({ count }, { "=1": part`${{ count }} child at work`, other: part`${{ count }} children at work` })}`;
    }
    case "waiting-on-pr":
      return gt`Waiting on PR`;
    case "waiting":
      return gt({ context: "thread status" })`Waiting`;
    default:
      return null;
  }
}

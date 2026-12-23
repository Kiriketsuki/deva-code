import type {
  ThreadRowActivity,
  ThreadRowState,
} from "@deva/client-runtime/state/thread-row-state";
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

interface StatusLook {
  readonly label: string | Msg | null;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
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
  return state.kind === "working" && hasTimer && look ? { ...look, label: null } : look;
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

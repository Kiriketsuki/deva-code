import type { ThreadPullRequestWatch } from "@deva/contracts";
import { mSource, msg, type Msg } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import type { MessageResolver } from "../../i18n/messages";

const WATCH_HEALTH = {
  healthy: {
    label: msg({ context: "accessibility, a watched pull request" })`watching`,
    badge: null,
    icon: "eye",
    tint: "accent-foreground-muted",
  },
  degraded: {
    label: msg({ context: "accessibility, a watched pull request" })`watching, degraded`,
    badge: msg({ context: "watch health state of a pull request" })`Degraded`,
    icon: "exclamationmark.triangle",
    tint: "accent-warning-foreground",
  },
  conflicting: {
    label: msg({ context: "accessibility, a watched pull request" })`watching, conflicting`,
    badge: msg({ context: "watch health state of a pull request" })`Conflicting`,
    icon: "exclamationmark.triangle",
    tint: "accent-danger-foreground",
  },
} satisfies Record<
  NonNullable<ThreadPullRequestWatch["health"]>,
  { label: string | Msg; badge: string | Msg | null; icon: AppSymbolName; tint: string }
>;

/** A healthy watch omits `health`, so a missing value reads as healthy. */
export function pullRequestWatchHealthStatus(
  watch: Pick<ThreadPullRequestWatch, "health"> | undefined,
  resolve: MessageResolver = mSource,
) {
  const status = WATCH_HEALTH[watch?.health ?? "healthy"];
  return {
    ...status,
    label: resolve(status.label),
    badge: status.badge === null ? null : resolve(status.badge),
  };
}

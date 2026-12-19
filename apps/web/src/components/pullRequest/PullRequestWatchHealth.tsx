import { useAtomValue } from "@effect/atom-react";
import type {
  ScopedThreadRef,
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@deva/contracts";
import { TriangleAlertIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestGlyph } from "./pullRequestIcons";

type WatchState = Pick<
  ThreadPullRequestWatch,
  "health" | "lastErrorSummary" | "consecutiveErrors" | "checksTally"
>;

/** Healthy watches omit `health`, so only a degraded or conflicting one draws attention. */
export function isUnhealthyWatch(watch: WatchState | undefined): boolean {
  return watch?.health === "degraded" || watch?.health === "conflicting";
}

export function PullRequestWatchChecksTally({
  tally,
  className,
}: {
  tally: NonNullable<ThreadPullRequestWatch["checksTally"]>;
  className?: string;
}) {
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`${{ passed: tally.passed }} passed, ${{ failed: tally.failed }} failed, ${{ pending: tally.pending }} pending`}
      className={cn("inline-flex shrink-0 items-center gap-1 font-mono tabular-nums", className)}
    >
      <span aria-hidden className="text-success-foreground">
        {tally.passed}
      </span>
      <span aria-hidden>/</span>
      <span aria-hidden className={tally.failed > 0 ? "text-destructive-foreground" : undefined}>
        {tally.failed}
      </span>
      <span aria-hidden>/</span>
      <span aria-hidden>{tally.pending}</span>
    </span>
  );
}

/** Renders nothing for a healthy watch. */
export function PullRequestWatchHealthBadge({
  watch,
  focusable = false,
  className,
}: {
  watch: WatchState | undefined;
  /** Set only outside another control, so keyboard users can open the tooltip. */
  focusable?: boolean;
  className?: string;
}) {
  const gt = useGT();
  if (watch === undefined || !isUnhealthyWatch(watch)) return null;
  const conflicting = watch.health === "conflicting";
  const label = conflicting
    ? gt({ context: "watch health state of a pull request" })`Conflicting`
    : gt({ context: "watch health state of a pull request" })`Degraded`;
  const Icon = conflicting ? PullRequestGlyph.conflicting : TriangleAlertIcon;
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={focusable ? 0 : undefined}
          className="inline-flex shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={
        <span className="flex max-w-72 flex-col gap-0.5 text-left wrap-anywhere whitespace-normal">
          <span className="font-medium">{label}</span>
          {conflicting ? (
            <span>
              <T>The branch conflicts with its base, so the watch waits for a fix.</T>
            </span>
          ) : (
            <span>
              <T>The last checks of this pull request failed to load.</T>
            </span>
          )}
          {watch.lastErrorSummary ? <span>{watch.lastErrorSummary}</span> : null}
          {watch.consecutiveErrors ? (
            <span>{gt`${{ count: watch.consecutiveErrors }} errors in a row`}</span>
          ) : null}
          {watch.checksTally ? (
            <span className="flex items-center gap-1">
              <T>Checks passed / failed / pending:</T>
              <PullRequestWatchChecksTally tally={watch.checksTally} />
            </span>
          ) : null}
        </span>
      }
    >
      <Icon
        role="img"
        aria-label={label}
        className={cn(
          "size-3.5",
          conflicting ? "text-destructive-foreground" : "text-warning-foreground",
          className,
        )}
      />
    </SharedTooltipTrigger>
  );
}

/** One refresh runs at a time. The command reports a failure with a toast. */
export function useRefreshPullRequestWatch(threadRef: ScopedThreadRef) {
  const allowed = useAtomValue(
    pullRequestEnvironment.refreshWatch.permissionAtom(threadRef.environmentId),
  );
  const run = useAtomCommand(pullRequestEnvironment.refreshWatch, { reportFailure: true });
  const runningRef = useRef(false);
  const [pending, setPending] = useState(false);
  const refresh = async (link: ThreadPullRequestLink) => {
    if (!allowed || runningRef.current) return;
    runningRef.current = true;
    setPending(true);
    try {
      await run({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          host: link.host,
          repository: link.repository,
          number: link.number,
        },
      });
    } finally {
      runningRef.current = false;
      setPending(false);
    }
  };
  return { canRefresh: allowed, refreshing: pending, refresh };
}

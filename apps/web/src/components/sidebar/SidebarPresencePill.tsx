import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@deva/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import type {
  EnvironmentId,
  HumanPresenceMode,
  HumanPresenceSnapshot,
  HumanPresenceStatus,
  ServerSetHumanPresenceInput,
} from "@deva/contracts";
import { useParams } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { memo, useId, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentHumanPresenceAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";

type GT = ReturnType<typeof useGT>;

const PRESENCE_MODES: ReadonlyArray<HumanPresenceMode> = ["auto", "present", "away"];
const AUTO_AWAY_MINUTE_OPTIONS: ReadonlyArray<number> = [5, 10, 15, 20, 30, 60];

function presenceStatusLabel(gt: GT, status: HumanPresenceStatus): string {
  switch (status) {
    case "present":
      return gt({ context: "human presence status, user is active" })`Present`;
    case "away":
      return gt({ context: "human presence status, user is away" })`Away`;
  }
}

function presenceModeLabel(gt: GT, mode: HumanPresenceMode): string {
  switch (mode) {
    case "auto":
      return gt({ context: "human presence mode, switches automatically based on activity" })`Auto`;
    case "present":
      return gt({ context: "human presence mode, manually set as present" })`Present`;
    case "away":
      return gt({ context: "human presence mode, manually set as away" })`Away`;
  }
}

function autoAwayMinutesLabel(gt: GT, minutes: number): string {
  return gt`${plural(
    { count: minutes },
    {
      one: part`${{ count: minutes }} min`,
      other: part`${{ count: minutes }} min`,
    },
  )}`;
}

function autoAwayOptionsFor(currentMinutes: number): ReadonlyArray<number> {
  if (AUTO_AWAY_MINUTE_OPTIONS.includes(currentMinutes)) {
    return AUTO_AWAY_MINUTE_OPTIONS;
  }
  return [...AUTO_AWAY_MINUTE_OPTIONS, currentMinutes].sort((left, right) => left - right);
}

export const SidebarPresencePill = memo(function SidebarPresencePill() {
  const params = useParams({ strict: false });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const presences = useAtomValue(environmentHumanPresenceAtom);

  const isConnectedPresence = (environmentId: EnvironmentId | null | undefined): boolean =>
    environmentId !== null &&
    environmentId !== undefined &&
    presences.has(environmentId) &&
    presentations.get(environmentId)?.connection.phase === "connected";

  const routeEnvironmentId =
    typeof params.environmentId === "string" ? (params.environmentId as EnvironmentId) : null;

  let targetEnvironmentId: EnvironmentId | null = null;
  if (isConnectedPresence(routeEnvironmentId)) {
    targetEnvironmentId = routeEnvironmentId;
  } else if (isConnectedPresence(primaryEnvironmentId)) {
    targetEnvironmentId = primaryEnvironmentId;
  } else {
    for (const environmentId of presences.keys()) {
      if (presentations.get(environmentId)?.connection.phase === "connected") {
        targetEnvironmentId = environmentId;
        break;
      }
    }
  }

  if (targetEnvironmentId === null) return null;
  const presence = presences.get(targetEnvironmentId);
  if (presence === undefined) return null;

  let connectedPresenceCount = 0;
  for (const environmentId of presences.keys()) {
    if (presentations.get(environmentId)?.connection.phase === "connected") {
      connectedPresenceCount += 1;
    }
  }
  const environmentLabel =
    connectedPresenceCount > 1
      ? (presentations.get(targetEnvironmentId)?.entry.target.label ?? null)
      : null;

  return (
    <SidebarPresencePillControl
      environmentId={targetEnvironmentId}
      environmentLabel={environmentLabel}
      presence={presence}
    />
  );
});

function SidebarPresencePillControl({
  environmentId,
  environmentLabel,
  presence,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly presence: HumanPresenceSnapshot;
}) {
  const gt = useGT();
  const m = useMessages();
  const modeLabelId = useId();
  const autoAwayLabelId = useId();
  const canUpdate = useAtomValue(serverEnvironment.setHumanPresence.permissionAtom(environmentId));
  const setHumanPresence = useAtomCommand(serverEnvironment.setHumanPresence);
  const [pending, setPending] = useState(false);

  const statusLabel = presenceStatusLabel(gt, presence.status);
  const modeLabel = presenceModeLabel(gt, presence.mode);
  const triggerAriaLabel = gt`Presence: ${{ status: statusLabel }} (${{ mode: modeLabel }})`;
  const autoAwayOptions = autoAwayOptionsFor(presence.autoAwayMinutes);

  const handleUpdate = async (input: ServerSetHumanPresenceInput) => {
    if (!canUpdate || pending) return;
    setPending(true);
    const result = await setHumanPresence({ environmentId, input });
    setPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update presence`,
        description: thrownErrorMessage(error, m) ?? undefined,
      });
    }
  };

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            size="xs-pill"
            aria-label={triggerAriaLabel}
            data-presence-status={presence.status}
          />
        }
      >
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-full",
            presence.status === "present" ? "bg-success" : "bg-muted-foreground/50",
          )}
        />
        <span>{statusLabel}</span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" padding="compact" width="sm">
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle>
            <T>Presence</T>
          </PopoverTitle>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden
              className={cn(
                "size-2 shrink-0 rounded-full",
                presence.status === "present" ? "bg-success" : "bg-muted-foreground/50",
              )}
            />
            <span>{statusLabel}</span>
          </span>
        </div>
        {environmentLabel !== null ? (
          <p className="mt-0.5 truncate text-2xs text-muted-foreground">{environmentLabel}</p>
        ) : null}
        <PresenceLastActivity lastHumanInteractionAt={presence.lastHumanInteractionAt} />

        <div className="mt-3 flex flex-col gap-1.5">
          <p id={modeLabelId} className="text-xs font-medium text-muted-foreground">
            <T>Presence mode</T>
          </p>
          <div role="group" aria-labelledby={modeLabelId} className="grid grid-cols-3 gap-1">
            {PRESENCE_MODES.map((mode) => (
              <Button
                key={mode}
                variant={presence.mode === mode ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={presence.mode === mode}
                disabled={!canUpdate || pending}
                onClick={() => void handleUpdate({ mode })}
              >
                {presenceModeLabel(gt, mode)}
              </Button>
            ))}
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <p id={autoAwayLabelId} className="text-xs text-muted-foreground">
            <T>Auto-away after</T>
          </p>
          <div className="w-24 shrink-0">
            <Select
              value={String(presence.autoAwayMinutes)}
              disabled={!canUpdate || pending}
              onValueChange={(nextValue) => {
                if (!nextValue) return;
                const minutes = Number(nextValue);
                if (!Number.isInteger(minutes) || minutes === presence.autoAwayMinutes) return;
                void handleUpdate({ autoAwayMinutes: minutes });
              }}
            >
              <SelectTrigger size="compact" aria-labelledby={autoAwayLabelId}>
                <SelectValue>{autoAwayMinutesLabel(gt, presence.autoAwayMinutes)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {autoAwayOptions.map((minutes) => (
                  <SelectItem key={minutes} value={String(minutes)}>
                    {autoAwayMinutesLabel(gt, minutes)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function PresenceLastActivity({
  lastHumanInteractionAt,
}: {
  readonly lastHumanInteractionAt: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  if (lastHumanInteractionAt === null) {
    return <p className="mt-1 text-2xs text-muted-foreground">{gt`No recent human activity`}</p>;
  }
  const relative = formatRelativeTimeLabel(lastHumanInteractionAt, nowMs, m);
  if (relative.length === 0) {
    return <p className="mt-1 text-2xs text-muted-foreground">{gt`No recent human activity`}</p>;
  }
  return (
    <p className="mt-1 text-2xs text-muted-foreground">{gt`Last active ${{ time: relative }}`}</p>
  );
}

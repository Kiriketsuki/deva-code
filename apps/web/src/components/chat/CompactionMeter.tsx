import {
  compactionThresholdLabels,
  type CompactionProximity,
} from "@deva/client-runtime/state/compaction-proximity";
import { msg, useMessages } from "gt-react";
import { CircleHelpIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";

export function CompactionMeter({
  proximity,
  compact,
  onCompact,
}: {
  proximity: CompactionProximity;
  compact: boolean;
  onCompact?: (() => void) | undefined;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const [open, setOpen] = useState(false);
  const size = compact ? "xs" : "sm";
  if (proximity.status === "unavailable") {
    const label = m(msg("Context usage not reported by this provider"));
    return (
      <Tooltip>
        <TooltipTrigger render={<ComposerControl size={size} aria-label={label} />}>
          <CircleHelpIcon aria-hidden className="size-4 text-muted-foreground" />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
    );
  }
  const percent = proximity.percentOfThreshold;
  const label = m(msg`Context usage at ${{ percent }}% of threshold`);
  const color =
    proximity.level === "urgent"
      ? "text-destructive"
      : proximity.level === "warning"
        ? "text-warning-foreground"
        : "text-muted-foreground";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<ComposerControl size={size} />}
        aria-label={label}
        data-level={proximity.level}
      >
        <svg
          aria-hidden
          viewBox="0 0 20 20"
          className={`size-4 ${color}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
        >
          <circle cx="10" cy="10" r="8" opacity="0.2" />
          <circle
            cx="10"
            cy="10"
            r="8"
            pathLength="100"
            strokeDasharray={`${Math.min(100, percent)} 100`}
            transform="rotate(-90 10 10)"
          />
        </svg>
        {compact ? null : <span className={`text-xs tabular-nums ${color}`}>{percent}%</span>}
      </PopoverTrigger>
      <PopoverPopup side="top" width="sm" padding="compact">
        <div className="flex flex-col gap-2 text-xs">
          <strong>{label}</strong>
          <dl className="grid grid-cols-[1fr_auto] gap-1 tabular-nums">
            <dt>{m(msg("Tokens used"))}</dt>
            <dd>{proximity.usedTokens.toLocaleString(locale)}</dd>
            <dt>{m(msg("Model window"))}</dt>
            <dd>{proximity.maxTokens?.toLocaleString(locale) ?? m(msg("Unavailable"))}</dd>
            <dt>{m(msg("Threshold"))}</dt>
            <dd>{proximity.thresholdTokens.toLocaleString(locale)}</dd>
            <dt>{m(msg("Source"))}</dt>
            <dd>{m(compactionThresholdLabels[proximity.thresholdSource])}</dd>
          </dl>
          {onCompact ? (
            <Button
              size="sm"
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
            >
              {m(msg("Compact now"))}
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

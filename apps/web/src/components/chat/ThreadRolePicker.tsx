import {
  THREAD_ROLE_IDS,
  THREAD_ROLE_PRESETS,
  type ThreadRoleAuthorityLevel,
  type ThreadRoleId,
} from "@deva/contracts";
import { type M, type Msg, msg, useGT, useMessages } from "gt-react";
import { ScrollTextIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

interface ThreadRoleCopy {
  readonly label: string | Msg;
  readonly description: string | Msg;
}

const THREAD_ROLE_COPY: Readonly<Record<ThreadRoleId, ThreadRoleCopy>> = {
  none: {
    label: msg({ context: "thread role preset, no role selected" })`None`,
    description: msg("No built-in role preset applied."),
  },
  owner: {
    label: msg({ context: "thread role preset" })`Owner`,
    description: msg("Accountable owner for an area or outcome with decision and merge authority."),
  },
  orch: {
    label: msg({ context: "thread role preset" })`Orchestrator`,
    description: msg(
      "Coordinates a multi-step delivery across child threads without bloating scope.",
    ),
  },
  build: {
    label: msg({ context: "thread role preset" })`Build`,
    description: msg("Implements a scoped feature or slice with tests on the assigned branch."),
  },
  fix: {
    label: msg({ context: "thread role preset" })`Fix`,
    description: msg(
      "Reproduces a defect, applies the minimal root-cause fix, and adds a regression test.",
    ),
  },
  test: {
    label: msg({ context: "thread role preset" })`Test`,
    description: msg(
      "Verifies behavior with automated or live checks without silently shipping fixes.",
    ),
  },
  review: {
    label: msg({ context: "thread role preset" })`Review`,
    description: msg(
      "Performs independent read-only code and design review with a clear GO or NO GO verdict.",
    ),
  },
  diagnose: {
    label: msg({ context: "thread role preset" })`Diagnose`,
    description: msg(
      "Investigates incidents, flakes, or regressions read-only to isolate root cause.",
    ),
  },
  plan: {
    label: msg({ context: "thread role preset" })`Plan`,
    description: msg(
      "Designs a decision-complete architecture and execution plan without editing code.",
    ),
  },
  research: {
    label: msg({ context: "thread role preset" })`Research`,
    description: msg(
      "Gathers codebase, documentation, or external evidence to answer focused questions.",
    ),
  },
  ops: {
    label: msg({ context: "thread role preset" })`Ops`,
    description: msg(
      "Handles operational checks, deployments, and environment maintenance safely.",
    ),
  },
  scratch: {
    label: msg({ context: "thread role preset" })`Scratch`,
    description: msg("Exploratory sandbox for spikes, prototypes, and temporary experiments."),
  },
  custom: {
    label: msg({ context: "thread role preset" })`Custom`,
    description: msg("User-defined role label and custom thread constitution."),
  },
};

const THREAD_ROLE_AUTHORITY_COPY: Readonly<Record<ThreadRoleAuthorityLevel, string | Msg>> = {
  none: msg({ context: "thread role authority level" })`Default`,
  "read-only": msg({ context: "thread role authority level" })`Read-only`,
  implement: msg({ context: "thread role authority level" })`Write`,
  coordinate: msg({ context: "thread role authority level" })`Coordinate`,
  owner: msg({ context: "thread role authority level" })`Owner`,
  custom: msg({ context: "thread role authority level" })`Custom`,
};

export function resolveThreadRoleLabel(
  role: ThreadRoleId,
  m: M,
  customLabel?: string | null,
): string {
  const trimmedCustom = customLabel?.trim();
  if (role === "custom" && trimmedCustom && trimmedCustom.length > 0) {
    return trimmedCustom;
  }
  return m(THREAD_ROLE_COPY[role].label);
}

export function resolveThreadRoleDescription(role: ThreadRoleId, m: M): string {
  return m(THREAD_ROLE_COPY[role].description);
}

export function resolveThreadRoleAuthorityLabel(level: ThreadRoleAuthorityLevel, m: M): string {
  return m(THREAD_ROLE_AUTHORITY_COPY[level]);
}

function authorityBadgeVariant(level: ThreadRoleAuthorityLevel) {
  switch (level) {
    case "owner":
      return "info" as const;
    case "coordinate":
      return "secondary" as const;
    case "read-only":
      return "outline" as const;
    case "implement":
      return "success" as const;
    case "custom":
      return "warning" as const;
    case "none":
      return "outline" as const;
  }
}

export interface ThreadRolePickerProps {
  readonly value: ThreadRoleId;
  readonly onChange: (role: ThreadRoleId) => void;
  readonly disabled?: boolean | undefined;
  readonly variant?: "default" | "ghost" | undefined;
  readonly size?: "xs" | "compact" | "sm" | "default" | undefined;
  readonly customLabel?: string | null | undefined;
  readonly compactTriggerLabel?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
}

export function ThreadRolePicker({
  value,
  onChange,
  disabled = false,
  variant = "default",
  size = "sm",
  customLabel,
  compactTriggerLabel = false,
  ariaLabel,
}: ThreadRolePickerProps) {
  const gt = useGT();
  const m = useMessages();
  const selectedPreset = THREAD_ROLE_PRESETS[value];
  const selectedLabel = resolveThreadRoleLabel(value, m, customLabel);
  const resolvedAriaLabel = ariaLabel ?? gt`Thread role`;
  const triggerText = compactTriggerLabel
    ? value === "none"
      ? gt`Role: None`
      : gt`Role: ${{ role: selectedLabel }}`
    : selectedPreset.titlePrefix.length > 0
      ? gt`${{ role: selectedLabel }} (${{ prefix: selectedPreset.titlePrefix }})`
      : selectedLabel;

  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(nextValue) => {
        if (nextValue) onChange(nextValue);
      }}
    >
      <SelectTrigger variant={variant} size={size} aria-label={resolvedAriaLabel}>
        <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
          <ScrollTextIcon aria-hidden className="size-3.5 shrink-0" />
          <SelectValue>{triggerText}</SelectValue>
        </span>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false} matchTriggerWidth={false}>
        <div className="w-80 max-w-[calc(100vw-2rem)]">
          {THREAD_ROLE_IDS.map((roleId) => {
            const preset = THREAD_ROLE_PRESETS[roleId];
            const label = resolveThreadRoleLabel(roleId, m);
            const description = resolveThreadRoleDescription(roleId, m);
            const authorityLabel = resolveThreadRoleAuthorityLabel(preset.authority.level, m);
            return (
              <SelectItem key={roleId} value={roleId}>
                <div className="flex min-w-0 flex-col gap-0.5 py-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">{label}</span>
                    {preset.titlePrefix.length > 0 ? (
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                        {preset.titlePrefix}
                      </span>
                    ) : null}
                    <span className="ml-auto shrink-0">
                      <Badge size="sm" variant={authorityBadgeVariant(preset.authority.level)}>
                        {authorityLabel}
                      </Badge>
                    </span>
                  </div>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{description}</span>
                </div>
              </SelectItem>
            );
          })}
        </div>
      </SelectPopup>
    </Select>
  );
}

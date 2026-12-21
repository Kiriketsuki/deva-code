import {
  GOVERNANCE_ROLE_PRESETS,
  type GovernanceAuthority,
  type GovernanceRoleId,
  type RoleDefinition,
} from "@deva/contracts";
import {
  listSelectableRoles,
  selectableRoleKey,
} from "@deva/client-runtime/state/thread-governance";
import { type M, type Msg, msg, useGT, useMessages } from "gt-react";
import { ScrollTextIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

interface ThreadRoleCopy {
  readonly label: string | Msg;
  readonly description: string | Msg;
}

const THREAD_ROLE_COPY: Readonly<Record<GovernanceRoleId, ThreadRoleCopy>> = {
  none: {
    label: msg({ context: "thread role preset, no role selected" })`None`,
    description: msg(
      "No governance role. The thread follows workspace and user instructions only.",
    ),
  },
  answerer: {
    label: msg("Answerer"),
    description: msg("Answers questions about the paired Owner’s work without making changes."),
  },
  owner: {
    label: msg({ context: "thread role preset" })`Owner`,
    description: msg("Accountable entry point for a product, repo, or sub-product."),
  },
  orch: {
    label: msg({ context: "thread role preset" })`Orch`,
    description: msg("Coordinates workers and merges child PRs into an integration branch."),
  },
  worker: {
    label: msg({ context: "thread role preset" })`Worker`,
    description: msg("Builds one scoped task on its own branch and opens a PR. Never merges."),
  },
  reviewer: {
    label: msg({ context: "thread role preset" })`Reviewer`,
    description: msg("Reviews one PR at one head SHA and returns GO or NO GO. Never writes code."),
  },
};

type ThreadRoleAuthorityLevel = "default" | "owner" | "coordinate" | "write" | "read-only";

const THREAD_ROLE_AUTHORITY_LEVEL: Readonly<Record<GovernanceRoleId, ThreadRoleAuthorityLevel>> = {
  none: "default",
  owner: "owner",
  orch: "coordinate",
  worker: "write",
  reviewer: "read-only",
  answerer: "read-only",
};

const THREAD_ROLE_AUTHORITY_COPY: Readonly<Record<ThreadRoleAuthorityLevel, string | Msg>> = {
  default: msg({ context: "thread role authority level" })`Default`,
  "read-only": msg({ context: "thread role authority level" })`Read-only`,
  write: msg({ context: "thread role authority level" })`Write`,
  coordinate: msg({ context: "thread role authority level" })`Coordinate`,
  owner: msg({ context: "thread role authority level" })`Owner`,
};

export function resolveThreadRoleLabel(
  role: GovernanceRoleId,
  m: M,
  customRoleName?: string | null,
): string {
  const trimmedCustom = customRoleName?.trim();
  if (trimmedCustom && trimmedCustom.length > 0) return trimmedCustom;
  return m(THREAD_ROLE_COPY[role].label);
}

export function resolveThreadRoleDescription(role: GovernanceRoleId, m: M): string {
  return m(THREAD_ROLE_COPY[role].description);
}

function resolveThreadRoleAuthorityLabel(role: GovernanceRoleId, m: M): string {
  return m(THREAD_ROLE_AUTHORITY_COPY[THREAD_ROLE_AUTHORITY_LEVEL[role]]);
}

/** One line naming what the effective authority allows and denies. */
export function formatAuthoritySummary(authority: GovernanceAuthority, m: M): string {
  const state = (allowed: boolean) => (allowed ? m(msg("allowed")) : m(msg("denied")));
  return m(
    msg`Write ${{ write: state(authority.canWrite) }}, merge ${{ merge: state(authority.canMerge) }}, spawn ${{ spawn: state(authority.canSpawn) }}.`,
  );
}

function authorityBadgeVariant(level: ThreadRoleAuthorityLevel) {
  switch (level) {
    case "owner":
      return "info" as const;
    case "coordinate":
      return "secondary" as const;
    case "read-only":
      return "outline" as const;
    case "write":
      return "success" as const;
    case "default":
      return "outline" as const;
  }
}

export interface ThreadRoleSelection {
  readonly threadRole: GovernanceRoleId;
  readonly customRoleId?: string;
}

export interface ThreadRolePickerProps {
  readonly value: GovernanceRoleId;
  readonly customRoleId?: string | null | undefined;
  /** Named custom roles from Settings. A custom role runs as its base role, narrowed. */
  readonly customRoles?: ReadonlyArray<RoleDefinition> | undefined;
  readonly onChange: (selection: ThreadRoleSelection) => void;
  readonly disabled?: boolean | undefined;
  readonly variant?: "default" | "ghost" | undefined;
  readonly size?: "xs" | "compact" | "sm" | "default" | undefined;
  readonly customRoleName?: string | null | undefined;
  readonly compactTriggerLabel?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
}

export function ThreadRolePicker({
  value,
  customRoleId,
  customRoles,
  onChange,
  disabled = false,
  variant = "default",
  size = "sm",
  customRoleName,
  compactTriggerLabel = false,
  ariaLabel,
}: ThreadRolePickerProps) {
  const gt = useGT();
  const m = useMessages();
  const roles = listSelectableRoles({ threadCustomRoles: customRoles });
  const selectedKey = selectableRoleKey(value, customRoleId);
  const selectedRole = roles.find((role) => role.key === selectedKey);
  const selectedPreset = GOVERNANCE_ROLE_PRESETS[value];
  const selectedLabel = resolveThreadRoleLabel(
    value,
    m,
    selectedRole?.customRoleId === undefined ? customRoleName : selectedRole.name,
  );
  const resolvedAriaLabel = ariaLabel ?? gt`Thread role`;
  const triggerText = compactTriggerLabel
    ? value === "none" && customRoleId == null
      ? gt`Role: None`
      : gt`Role: ${{ role: selectedLabel }}`
    : selectedPreset.titlePrefix.length > 0
      ? gt`${{ role: selectedLabel }} (${{ prefix: selectedPreset.titlePrefix }})`
      : selectedLabel;

  return (
    <Select
      value={selectedKey}
      disabled={disabled}
      onValueChange={(nextValue) => {
        const next = roles.find((role) => role.key === nextValue);
        if (next === undefined) return;
        onChange(
          next.customRoleId === undefined
            ? { threadRole: next.threadRole }
            : { threadRole: next.threadRole, customRoleId: next.customRoleId },
        );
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
          {roles.map((role) => {
            const preset = GOVERNANCE_ROLE_PRESETS[role.threadRole];
            const isCustom = role.customRoleId !== undefined;
            const label = isCustom ? role.name : resolveThreadRoleLabel(role.threadRole, m);
            const description = isCustom
              ? gt`Extends ${{ role: resolveThreadRoleLabel(role.threadRole, m) }}. ${{ authority: formatAuthoritySummary(role.authority, m) }}`
              : resolveThreadRoleDescription(role.threadRole, m);
            const authorityLabel = resolveThreadRoleAuthorityLabel(role.threadRole, m);
            return (
              <SelectItem key={role.key} value={role.key}>
                <div className="flex min-w-0 flex-col gap-0.5 py-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">{label}</span>
                    {preset.titlePrefix.length > 0 ? (
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                        {preset.titlePrefix}
                      </span>
                    ) : null}
                    <span className="ml-auto flex shrink-0 items-center gap-1">
                      {isCustom ? (
                        <Badge size="sm" variant="outline">
                          {gt({ context: "badge, user-defined thread role" })`Custom`}
                        </Badge>
                      ) : null}
                      <Badge
                        size="sm"
                        variant={authorityBadgeVariant(
                          THREAD_ROLE_AUTHORITY_LEVEL[role.threadRole],
                        )}
                      >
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

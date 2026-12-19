import type { RoleDefinition, ThreadConstitutionSummary } from "@deva/contracts";
import { useGT, useMessages } from "gt-react";
import { ScrollTextIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { resolveThreadRoleLabel } from "./ThreadRolePicker";

export interface ThreadConstitutionBadgeProps {
  readonly summary: ThreadConstitutionSummary | null | undefined;
  readonly onClick: () => void;
  /** Custom roles from the thread's environment settings, to name a custom role the summary omits. */
  readonly customRoles?: ReadonlyArray<RoleDefinition> | undefined;
}

export function ThreadConstitutionBadge({
  summary,
  onClick,
  customRoles,
}: ThreadConstitutionBadgeProps) {
  const gt = useGT();
  const m = useMessages();

  const role = summary?.threadRole ?? "none";
  const hasRole = role !== "none" || summary?.customRoleId !== undefined;
  const hasDoc = summary?.hasThreadDoc === true;
  const revision = summary?.revision ?? 0;
  const customRoleName =
    summary?.customRoleName ??
    customRoles?.find((entry) => entry.id === summary?.customRoleId)?.name;
  const roleLabel = resolveThreadRoleLabel(role, m, customRoleName);

  const pillLabel = hasRole ? roleLabel : hasDoc ? "THREAD.md" : gt`Constitution`;

  const tooltipLabel =
    hasRole && hasDoc
      ? gt`Role: ${{ role: roleLabel }} · THREAD.md active · rev ${{ revision: String(revision) }}`
      : hasRole
        ? gt`Role: ${{ role: roleLabel }} · rev ${{ revision: String(revision) }}`
        : hasDoc
          ? gt`THREAD.md active · rev ${{ revision: String(revision) }}`
          : gt`Set thread role and THREAD.md constitution`;

  const ariaLabel = hasRole
    ? gt`Thread constitution: ${{ role: roleLabel }}`
    : gt`Thread constitution`;

  return (
    <div className="shrink-0 [-webkit-app-region:no-drag]">
      <SharedTooltipTrigger
        render={
          <Button
            variant={hasRole || hasDoc ? "outline" : "ghost-muted"}
            size="xs-pill"
            aria-label={ariaLabel}
            onClick={onClick}
          />
        }
        label={tooltipLabel}
      >
        <ScrollTextIcon aria-hidden />
        <span className="max-w-28 truncate">{pillLabel}</span>
        {hasDoc ? (
          <span
            aria-hidden
            data-constitution-doc-indicator="true"
            className="size-1.5 shrink-0 rounded-full bg-primary"
          />
        ) : null}
      </SharedTooltipTrigger>
    </div>
  );
}

import type { ThreadConstitutionSummary } from "@deva/contracts";
import { useGT } from "gt-react";
import { ScrollTextIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { RolePicker } from "./RolePicker";

export interface ThreadConstitutionBadgeProps {
  readonly summary: ThreadConstitutionSummary | null | undefined;
  readonly onClick: () => void;
  readonly role: Pick<RolePicker, "isSet" | "name" | "matches" | "template"> | undefined;
}

export function ThreadConstitutionBadge({ summary, onClick, role }: ThreadConstitutionBadgeProps) {
  const gt = useGT();
  const hasRole = role?.isSet === true;
  const hasDoc = summary?.hasThreadDoc === true;
  const revision = summary?.revision ?? 0;
  const roleLabel = role?.name ?? "";

  const tooltipLabel =
    hasRole && hasDoc
      ? gt`Role: ${{ role: roleLabel }} · Instructions (THREAD.md) set · rev ${{ revision: String(revision) }}`
      : hasRole
        ? gt`Role: ${{ role: roleLabel }} · rev ${{ revision: String(revision) }}`
        : hasDoc
          ? gt`Instructions (THREAD.md) set · rev ${{ revision: String(revision) }}`
          : gt`Set the role and Instructions (THREAD.md)`;

  const ariaLabel = hasRole ? gt`Constitution, ${{ role: roleLabel }}` : gt`Constitution`;

  return (
    <div className="shrink-0 [-webkit-app-region:no-drag] @max-md/chat-header:order-first">
      <SharedTooltipTrigger
        render={
          <Button
            variant={hasRole || hasDoc ? "outline" : "ghost-muted"}
            size="xs-pill"
            aria-label={ariaLabel}
            onClick={onClick}
          />
        }
        label={
          role === undefined || role.matches ? (
            tooltipLabel
          ) : (
            <>
              <div>{tooltipLabel}</div>
              <div>{gt`Tools and skills from ${{ name: role.template.name }}`}</div>
            </>
          )
        }
      >
        <ScrollTextIcon aria-hidden />
        <span className="shrink-0 @max-md/chat-header:hidden">{gt`Constitution`}</span>
        {hasRole ? (
          // A narrow header hides the role, and then the word, so the title keeps its space.
          // The accessible name and the tooltip keep both.
          <span className="max-w-28 truncate text-muted-foreground @max-xl/chat-header:hidden">
            {roleLabel}
          </span>
        ) : null}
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

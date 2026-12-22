import {
  resolveStrictestOrchMergeMode,
  type GovernanceAuthority,
  type GovernanceRoleId,
  type OwnerScope,
  type RoleDenyCapability,
  type StakeholderEdge,
} from "@deva/contracts";
import { T, useGT } from "gt-react";
import { LockIcon } from "lucide-react";

import { Badge } from "../ui/badge";

export interface ThreadConstitutionAuthoritySectionProps {
  /** `renderEffectiveAuthorityHeader` output. It reaches the agent, so it stays English. */
  readonly header: string;
  readonly threadRole: GovernanceRoleId;
  readonly authority: GovernanceAuthority;
  readonly deny: ReadonlyArray<RoleDenyCapability>;
  readonly ownerScope: OwnerScope | null;
  readonly stakeholders: ReadonlyArray<StakeholderEdge>;
}

/** The locked section. Deva Code derives it from stored fields, so the drawer never edits it. */
export function ThreadConstitutionAuthoritySection({
  header,
  threadRole,
  authority,
  deny,
  ownerScope,
  stakeholders,
}: ThreadConstitutionAuthoritySectionProps) {
  const gt = useGT();
  const capability = (key: RoleDenyCapability, allowed: boolean, label: string) => (
    <Badge
      key={key}
      size="sm"
      variant={allowed ? "success" : deny.includes(key) ? "warning" : "outline"}
      data-capability={key}
      data-allowed={allowed}
    >
      {allowed
        ? gt`${{ capability: label }} allowed by role`
        : deny.includes(key)
          ? gt`${{ capability: label }} denied by custom role`
          : gt`${{ capability: label }} denied`}
    </Badge>
  );
  const strictest = threadRole === "orch" ? resolveStrictestOrchMergeMode(stakeholders) : null;

  return (
    <section
      className="flex flex-col gap-2"
      aria-label={gt`Effective permissions`}
      data-constitution-authority-section
    >
      <div className="flex items-center gap-1.5 font-medium text-sm text-foreground">
        <LockIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <T>Effective permissions</T>
        <Badge size="sm" variant="secondary" className="ml-auto">
          <T context="badge, section cannot be edited">Enforced, read-only</T>
        </Badge>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {capability("write", authority.canWrite, gt({ context: "capability" })`Write`)}
        {capability("merge", authority.canMerge, gt({ context: "capability" })`Merge`)}
        {capability("spawn", authority.canSpawn, gt({ context: "capability" })`Spawn`)}
      </div>
      {threadRole === "owner" && ownerScope !== null ? (
        <p className="text-xs text-muted-foreground" data-owner-scope-summary>
          {gt`Owner of ${{ kind: ownerScope.kind }} ${{ target: ownerScope.target }}`}
        </p>
      ) : null}
      {strictest !== null ? (
        <p className="text-xs text-muted-foreground" data-strictest-summary>
          {strictest === "autonomous"
            ? gt`Every Stakeholder Owner allows direct integration merges. The Orch merges directly only if its role allows merges.`
            : gt`The strictest setting applies. The Orch must ask an Owner before each integration merge.`}
        </p>
      ) : null}
      <pre
        data-constitution-authority-header
        aria-readonly="true"
        className="whitespace-pre-wrap rounded-lg border border-border/70 bg-muted/30 p-3 font-mono text-xs leading-relaxed text-muted-foreground"
      >
        {header}
      </pre>
    </section>
  );
}

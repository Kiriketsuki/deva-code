import { ROLE_LABELS } from "@deva/client-runtime/state/constitution-role";
import type { GovernanceAuthority, GovernanceRoleId } from "@deva/contracts";
import { type M, msg } from "gt-react";

const THREAD_ROLE_DESCRIPTIONS: Readonly<Record<GovernanceRoleId, string>> = {
  none: msg("No role. The thread follows workspace and user instructions only."),
  answerer: msg("Answers questions about the paired Owner’s work without making changes."),
  owner: msg("Accountable entry point for a product, repo, or sub-product."),
  orch: msg("Coordinates workers and merges child PRs into an integration branch."),
  worker: msg("Builds one scoped task on its own branch and opens a PR. Never merges."),
  reviewer: msg("Reviews one PR at one head SHA and returns GO or NO GO. Never writes code."),
};

export function resolveThreadRoleLabel(
  role: GovernanceRoleId,
  m: M,
  customRoleName?: string | null,
): string {
  const trimmedCustom = customRoleName?.trim();
  if (trimmedCustom && trimmedCustom.length > 0) return trimmedCustom;
  return m(ROLE_LABELS[role]);
}

export function resolveThreadRoleDescription(role: GovernanceRoleId, m: M): string {
  return m(THREAD_ROLE_DESCRIPTIONS[role]);
}

/** One quiet line for a list of roles. It names only what a role may do. */
export function formatRoleAuthority(authority: GovernanceAuthority, m: M): string {
  const { canWrite, canMerge, canSpawn } = authority;
  if (canWrite && canMerge && canSpawn) return m(msg("Can write, merge and start threads"));
  if (canWrite && canMerge) return m(msg("Can write and merge"));
  if (canWrite && canSpawn) return m(msg("Can write and start threads"));
  if (canMerge && canSpawn) return m(msg("Can merge and start threads"));
  if (canWrite) return m(msg("Can write"));
  if (canMerge) return m(msg("Can merge"));
  return canSpawn ? m(msg("Can start threads")) : m(msg("Only reads"));
}

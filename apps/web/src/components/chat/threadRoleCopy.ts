import { ROLE_LABELS } from "@deva/client-runtime/state/constitution-role";
import type { GovernanceRoleId } from "@deva/contracts";
import type { M } from "gt-react";

export {
  formatRoleAuthority,
  resolveThreadRoleDescription,
} from "@deva/client-runtime/state/constitution-role";

export function resolveThreadRoleLabel(
  role: GovernanceRoleId,
  m: M,
  customRoleName?: string | null,
): string {
  const trimmedCustom = customRoleName?.trim();
  if (trimmedCustom && trimmedCustom.length > 0) return trimmedCustom;
  return m(ROLE_LABELS[role]);
}

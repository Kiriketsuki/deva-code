import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type EnvironmentId,
  type ServerSettings,
} from "@deva/contracts";
import { useGT } from "gt-react";

import { useManagedPolicy } from "../../state/managedPolicy";
import { useEnvironmentScope } from "../../state/session";

/** Why nobody can change the roles of a machine here. The settings page and the drawer use it. */
export function useRoleLocks(environmentId: EnvironmentId) {
  const gt = useGT();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const reasonFor = (...keys: ReadonlyArray<keyof ServerSettings>) =>
    policy !== undefined && keys.some((key) => isManagedSettingPath(policy, key))
      ? gt`Managed by ${{ organization: policy.organization }}.`
      : canWrite
        ? undefined
        : gt`This connection lacks permission to change settings on the selected environment.`;
  return {
    lockedReason: reasonFor("environmentTemplates", "threadCustomRoles"),
    promptLockedReason: reasonFor("threadRoleDefaultPrompts"),
  };
}

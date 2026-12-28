import { resolveServerPresetSupport } from "@deva/client-runtime/state/merge-rules";
import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type EnvironmentId,
  type ServerSettings,
} from "@deva/contracts";
import { useGT } from "gt-react-native";

import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

/** Why nobody can change the roles of a machine now. The list and the page of a role use it. */
export function useRoleLocks(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const { selectedProjectKey } = useSettingsEnvironmentFilter();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const label = environment?.label ?? "";
  const config = environment?.serverConfig;
  const online = environment?.connection.phase === "connected";
  const policy = config?.managedPolicy;
  // The roles need the settings that came with the thread Constitution.
  const outdated =
    resolveServerPresetSupport(config?.environment) === "unsupported"
      ? gt`The server on ${{ environment: label }} is too old for roles. Update it to change them.`
      : undefined;
  const reasonFor = (...keys: ReadonlyArray<keyof ServerSettings>) => {
    if (outdated !== undefined) return outdated;
    if (policy && keys.some((key) => isManagedSettingPath(policy, key))) {
      return gt`Managed by ${{ organization: policy.organization }}.`;
    }
    // Without a connection nobody knows the permission, and the text stays editable.
    if (online && !canWrite) {
      return gt`This connection lacks permission to change settings on the selected environment.`;
    }
    return selectedProjectKey === null
      ? undefined
      : gt`Roles belong to the machine. Select All projects to change them.`;
  };
  return {
    label,
    outdated,
    offline: online
      ? undefined
      : gt`${{ environment: label }} is not connected. You can save when the connection returns.`,
    lockedReason: reasonFor("environmentTemplates", "threadCustomRoles"),
    promptLockedReason: reasonFor("threadRoleDefaultPrompts"),
  };
}

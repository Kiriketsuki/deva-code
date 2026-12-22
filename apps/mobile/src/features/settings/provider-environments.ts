import {
  isManagedDriverAllowed,
  PROVIDER_DISPLAY_NAMES,
  resolveProviderInstanceEnabled,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@deva/contracts";

import { CLAUDE_DRIVER } from "./claude-accounts";

export interface ProviderEnvironmentInstance {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly name: string;
  readonly iconUrl?: string | undefined;
  /** Undefined for a default instance that nobody configured yet. */
  readonly instance: ProviderInstanceConfig | undefined;
}

/**
 * Every instance web Settings lists: each configured one, on, off or blocked by the policy, and each
 * default instance that is on and allowed. An allowed Codex or Claude always shows.
 */
export function providerEnvironmentInstances(
  settings: Pick<ServerSettings, "providerInstances">,
  providers: ReadonlyArray<ServerProvider>,
  policy: ManagedPolicySummary | undefined,
): ReadonlyArray<ProviderEnvironmentInstance> {
  const configured = new Map(
    Object.entries(settings.providerInstances) as Array<
      [ProviderInstanceId, ProviderInstanceConfig]
    >,
  );
  const reported = new Map(providers.map((provider) => [provider.instanceId, provider]));
  return [...new Set([...reported.keys(), ...configured.keys()])].flatMap((instanceId) => {
    const instance = configured.get(instanceId);
    const provider = reported.get(instanceId);
    const driver = instance?.driver ?? provider?.driver;
    if (driver === undefined) return [];
    if (
      instance === undefined &&
      (!isManagedDriverAllowed(policy, driver) ||
        (driver !== "codex" &&
          driver !== CLAUDE_DRIVER &&
          !resolveProviderInstanceEnabled({ driver })))
    ) {
      return [];
    }
    return [
      {
        instanceId,
        driver,
        instance,
        name:
          instance?.displayName ??
          provider?.displayName ??
          PROVIDER_DISPLAY_NAMES[driver] ??
          driver,
        iconUrl: provider?.iconUrl,
      },
    ];
  });
}

import type { ProviderInstanceConfig } from "@deva/contracts";

import { kiokuEnvAccount } from "./kiokuScope.ts";

export interface KiokuInstanceSignals {
  readonly configDir: string | null;
  readonly envAccount: string | null;
}

const CLAUDE_DRIVER = "claudeAgent";

/**
 * Account signals of one provider instance: `homePath`, else its `CLAUDE_CONFIG_DIR`, else the
 * host one for a Claude instance. An unset directory is no signal, because `scope.py` ignores
 * an unset variable. A default instance has no stored config, so its id names its driver.
 */
export const kiokuInstanceSignals = (
  instanceId: string | undefined,
  instance: ProviderInstanceConfig | undefined,
  hostEnv: Readonly<Record<string, string | undefined>>,
): KiokuInstanceSignals => {
  const instanceEnv: Record<string, string> = {};
  for (const entry of instance?.environment ?? []) {
    if (typeof entry.value === "string") instanceEnv[entry.name] = entry.value;
  }
  const homePath =
    typeof instance?.config === "object" && instance.config !== null
      ? (instance.config as { readonly homePath?: unknown }).homePath
      : undefined;
  const driver = instance === undefined ? instanceId : String(instance.driver);
  const inheritsClaudeDir = driver === CLAUDE_DRIVER;
  const configDir =
    (typeof homePath === "string" ? homePath.trim() : "") ||
    instanceEnv.CLAUDE_CONFIG_DIR?.trim() ||
    (inheritsClaudeDir ? hostEnv.CLAUDE_CONFIG_DIR?.trim() : "") ||
    "";
  return {
    configDir: configDir.length > 0 ? configDir : null,
    envAccount: kiokuEnvAccount({ ...hostEnv, ...instanceEnv }),
  };
};

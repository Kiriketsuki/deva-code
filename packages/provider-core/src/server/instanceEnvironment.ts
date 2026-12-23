import type { ProviderInstanceEnvironment } from "@deva/contracts";
import { stripAppImageRuntimeEnv } from "@deva/shared/appImageRuntimeEnv";
import * as HostProcess from "@deva/shared/HostProcess";
import { vendorCliInstallDirectories } from "@deva/shared/vendorCliInstall";
import * as Effect from "effect/Effect";

import { expandHomeVariable } from "./pathExpansion.ts";

/**
 * Appends the vendor CLI install folders after PATH's own entries, so a CLI T3 Code just installed
 * resolves by name without a restart and never shadows the user's copy. A PATH-less env stays so.
 * Only for envs that run those CLIs. `installEnv` locates the folders when `env` is an overlay.
 */
export const withVendorCliInstallPath = Effect.fnUntraced(function* (
  env: NodeJS.ProcessEnv,
  installEnv: NodeJS.ProcessEnv = env,
) {
  const platform = yield* HostProcess.Platform;
  const windows = platform === "win32";
  const key = windows
    ? Object.keys(env).findLast((name) => name.toUpperCase() === "PATH")
    : "PATH" in env
      ? "PATH"
      : undefined;
  const current = key === undefined ? undefined : env[key];
  if (key === undefined || current === undefined) return env;
  const delimiter = windows ? ";" : ":";
  const normalize = (entry: string) => {
    const trimmed = entry.replace(/[\\/]+$/u, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  const present = new Set(current.split(delimiter).map(normalize));
  const missing = vendorCliInstallDirectories({
    platform,
    home: yield* HostProcess.HomeDirectory,
    env: installEnv,
  }).filter((directory) => !present.has(normalize(directory)));
  if (missing.length === 0) return env;
  return { ...env, [key]: [current, ...missing].join(delimiter) };
});

/**
 * An idle agent CLI polls `git status`, which holds `index.lock` during its scan. A session stop ends
 * the process tree, and on Windows git then leaves the empty lock file. With "0" the poll takes no
 * lock. Commands that must write the index still do.
 */
const OPTIONAL_LOCKS = "GIT_OPTIONAL_LOCKS";

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
  /** `baseEnv` is no host environment, and the caller puts the result over the host's own values. */
  overlay = false,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const inheritedEnv = stripAppImageRuntimeEnv(baseEnv);
  const windows = (yield* HostProcess.Platform) === "win32";
  const hostSetsLocks = Object.keys(inheritedEnv).some(
    (name) => (windows ? name.toUpperCase() : name) === OPTIONAL_LOCKS,
  );
  const hostEnv: NodeJS.ProcessEnv =
    overlay || hostSetsLocks ? inheritedEnv : { ...inheritedEnv, [OPTIONAL_LOCKS]: "0" };
  if (!environment || environment.length === 0) {
    return hostEnv;
  }

  const home = yield* HostProcess.HomeDirectory;
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const variable of environment) {
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    // An unresolved secret reference carries no value (the registry resolves it for the
    // provider), and an inherited value of the same name must not stand in for it.
    if (typeof variable.value !== "string") delete next[name];
    else next[name] = expandHomeVariable(name, variable.value, home);
  }
  return next;
});

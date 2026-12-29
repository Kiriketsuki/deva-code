import type { BackgroundActivitySettings, ServerSettings } from "@deva/contracts";
import {
  normalizeBackgroundActivitySettings,
  resolveBackgroundActivitySettings,
} from "@deva/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";

const INTERVAL_MINIMUM = {
  automaticGitFetchInterval: 0,
  providerHealthRefreshInterval: 0,
  hostPowerMonitorActiveInterval: 5,
  hostPowerMonitorIdleInterval: 5,
} as const;
type IntervalKey = keyof typeof INTERVAL_MINIMUM;
export type Intervals = Partial<Record<IntervalKey, string>>;

export function readInterval(text: string, key: IntervalKey) {
  const seconds = Number(text);
  return /^\d+$/.test(text) &&
    seconds >= INTERVAL_MINIMUM[key] &&
    Number.isSafeInteger(seconds * 1000)
    ? Duration.seconds(seconds)
    : null;
}

// Older clients read the top-level fields. Derive all three from the same normalized profile.
export function activityPatch(value: BackgroundActivitySettings) {
  const backgroundActivity = normalizeBackgroundActivitySettings(value);
  const { profile, automaticGitFetchInterval, providerHealthRefreshInterval } =
    resolveBackgroundActivitySettings(backgroundActivity);
  return {
    backgroundActivity,
    backgroundActivityProfile: profile,
    automaticGitFetchInterval,
    providerHealthRefreshInterval,
  };
}

export function matchesActivity(settings: ServerSettings, patch: ReturnType<typeof activityPatch>) {
  return (
    Equal.equals(settings.backgroundActivity, patch.backgroundActivity) &&
    settings.backgroundActivityProfile === patch.backgroundActivityProfile &&
    Equal.equals(settings.automaticGitFetchInterval, patch.automaticGitFetchInterval) &&
    Equal.equals(settings.providerHealthRefreshInterval, patch.providerHealthRefreshInterval)
  );
}

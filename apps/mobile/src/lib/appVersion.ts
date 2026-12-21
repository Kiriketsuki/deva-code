const RELEASE_VERSION = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * Android installs an update only when its versionCode is not lower than the installed one.
 * Each release version maps to a larger code: 0.33.1 becomes 33001. A build with no release
 * version keeps code 1.
 */
export function androidVersionCode(version: string | undefined): number {
  const match = version === undefined ? null : RELEASE_VERSION.exec(version.trim());
  if (!match) return 1;
  const [major, minor, patch] = match.slice(1).map(Number) as [number, number, number];
  if (minor > 999 || patch > 999) {
    throw new Error(`Release version ${version} does not fit the Android versionCode scheme.`);
  }
  return major * 1_000_000 + minor * 1_000 + patch;
}

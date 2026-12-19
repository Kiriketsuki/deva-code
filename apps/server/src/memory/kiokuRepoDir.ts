// oxlint-disable effecttsgo/node-builtin-import -- Path policy needs path resolution.
import * as NodePath from "node:path";

const normalize = (value: string, platform: NodeJS.Platform): string => {
  const resolved = NodePath.resolve(value);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
};

/**
 * Refuse a Kioku directory that is relative or lives inside live runtime state.
 * Deva runs its own server from these directories, so a memory log there risks live data.
 * Returns the reason, or null when the path is acceptable.
 */
export function kiokuRepoDirRefusal(
  repoDir: string,
  home: string,
  platform: NodeJS.Platform,
): string | null {
  if (!NodePath.isAbsolute(repoDir)) {
    return "Kioku repository directory must be an absolute path.";
  }
  const target = normalize(repoDir, platform);
  const forbidden = [NodePath.join(home, ".deva-code"), NodePath.join(home, ".t3", "userdata")].map(
    (root) => normalize(root, platform),
  );
  for (const root of forbidden) {
    if (target === root || target.startsWith(root + NodePath.sep)) {
      return "Kioku repository directory must not be inside Deva runtime state.";
    }
  }
  return null;
}

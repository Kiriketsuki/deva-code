// oxlint-disable effecttsgo/node-builtin-import -- Path policy needs path resolution.
import * as NodePath from "node:path";

import { normalizeKiokuPath, realpathNearest } from "./kiokuPaths.ts";

export const botMemoryBase = (home: string) => NodePath.join(home, ".deva-bot-memory");

const isInside = (target: string, root: string): boolean =>
  target === root || target.startsWith(root.endsWith(NodePath.sep) ? root : root + NodePath.sep);

/**
 * Refuse a Kioku directory that is relative or lives inside live runtime state.
 * Deva runs its own server from these directories, so a memory log there risks live data.
 * A symlink or junction that points into a forbidden directory is refused too.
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
  const forbiddenPaths = [
    NodePath.join(home, ".deva-code"),
    NodePath.join(home, ".t3", "userdata"),
  ];
  const targets = [
    normalizeKiokuPath(repoDir, platform),
    normalizeKiokuPath(realpathNearest(repoDir), platform),
  ];
  const roots = forbiddenPaths.flatMap((root) => [
    normalizeKiokuPath(root, platform),
    normalizeKiokuPath(realpathNearest(root), platform),
  ]);
  if (targets.some((target) => roots.some((root) => isInside(target, root)))) {
    return "Kioku repository directory must not be inside Deva runtime state.";
  }
  const base = botMemoryBase(home);
  for (const candidate of [base, realpathNearest(base)]) {
    const root = normalizeKiokuPath(candidate, platform);
    if (targets.some((target) => isInside(target, root) || isInside(root, target))) {
      return "Kioku repository directory must stay separate from Bot memory.";
    }
  }
  return null;
}

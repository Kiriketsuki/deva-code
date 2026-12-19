// oxlint-disable effecttsgo/node-builtin-import -- Path policy resolves symlinks and junctions on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** Python `os.path.normcase` after `resolve`: Windows paths compare without case. */
export const normalizeKiokuPath = (value: string, platform: NodeJS.Platform): string => {
  const resolved = NodePath.resolve(value);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
};

/**
 * Resolve symlinks and junctions like Python `Path.resolve()`.
 * A leaf that does not exist yet takes the real path of its nearest existing parent,
 * so a link above a directory that a later write creates still shows its target.
 */
export const realpathNearest = (value: string): string => {
  const absolute = NodePath.resolve(value);
  const missing: Array<string> = [];
  let existing = absolute;
  for (;;) {
    try {
      return NodePath.join(NodeFS.realpathSync.native(existing), ...missing.toReversed());
    } catch {
      const parent = NodePath.dirname(existing);
      if (parent === existing) return absolute;
      missing.push(NodePath.basename(existing));
      existing = parent;
    }
  }
};

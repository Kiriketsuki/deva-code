import { collectDelegatedTaskAncestorKeysFromTasks } from "@deva/client-runtime/state/thread-topology";
import { useCallback, useMemo, useState } from "react";

import { useDelegatedTasksByParentKey } from "../../state/entities";

type TaskMap = ReturnType<typeof useDelegatedTasksByParentKey>;

/**
 * Which parent rows list their delegated tasks. A row opens by itself when the open thread is
 * one of its tasks, and a tap overrides that either way. The state lives here, not in the row,
 * because list rows recycle without a remount. Nothing is stored: a restart collapses every row.
 */
export function useDelegatedTaskExpansion(selectedThreadKey: string | null) {
  const tasksByParentKey = useDelegatedTasksByParentKey();
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const expandedKeys = useMemo(
    () => resolveExpandedKeys(selectedThreadKey, tasksByParentKey, overrides),
    [selectedThreadKey, tasksByParentKey, overrides],
  );
  const toggle = useCallback(
    (threadKey: string) =>
      setOverrides((previous) => {
        // The visible state is `override ?? auto`, so a tap flips what the row shows now.
        const shown =
          previous.get(threadKey) ??
          collectDelegatedTaskAncestorKeysFromTasks(selectedThreadKey, tasksByParentKey).includes(
            threadKey,
          );
        return new Map(previous).set(threadKey, !shown);
      }),
    [selectedThreadKey, tasksByParentKey],
  );
  return { tasksByParentKey, expandedKeys, toggle };
}

function resolveExpandedKeys(
  selectedThreadKey: string | null,
  tasksByParentKey: TaskMap,
  overrides: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const expanded = new Set(
    collectDelegatedTaskAncestorKeysFromTasks(selectedThreadKey, tasksByParentKey),
  );
  for (const [key, open] of overrides) {
    if (open) expanded.add(key);
    else expanded.delete(key);
  }
  return expanded;
}

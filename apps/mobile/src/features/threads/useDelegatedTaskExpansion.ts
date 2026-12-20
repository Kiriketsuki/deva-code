import { useCallback, useMemo, useState } from "react";

import { useDelegatedTasksByParentKey } from "../../state/entities";
import { resolveExpandedDelegatedTaskKeys } from "./delegatedTaskExpansion";

/**
 * Which parent rows list their delegated tasks. A row opens by itself when the open thread is
 * one of its tasks, and a tap overrides that either way. The state lives here, not in the row,
 * because list rows recycle without a remount. Nothing is stored: a restart collapses every row.
 */
export function useDelegatedTaskExpansion(openThreadKey: string | null) {
  const tasksByParentKey = useDelegatedTasksByParentKey();
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const expandedKeys = useMemo(
    () => resolveExpandedDelegatedTaskKeys(openThreadKey, tasksByParentKey, overrides),
    [openThreadKey, tasksByParentKey, overrides],
  );
  const toggle = useCallback(
    (threadKey: string) =>
      setOverrides((previous) => {
        // A tap flips what the row shows now, which is the override or else the automatic state.
        const shown = resolveExpandedDelegatedTaskKeys(openThreadKey, tasksByParentKey, previous);
        return new Map(previous).set(threadKey, !shown.has(threadKey));
      }),
    [openThreadKey, tasksByParentKey],
  );
  return { tasksByParentKey, expandedKeys, toggle };
}

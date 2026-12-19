import { collectDelegatedTaskAncestorKeysFromTasks } from "@deva/client-runtime/state/thread-topology";

type TaskMap = Parameters<typeof collectDelegatedTaskAncestorKeysFromTasks>[1];

/**
 * The parent rows that list their tasks. `openThreadKey` is the thread the user has open, not the
 * list row it maps to: that row is the listed root, so a task would never open its own parent.
 * A tap override wins over the automatic state in both directions.
 */
export function resolveExpandedDelegatedTaskKeys(
  openThreadKey: string | null,
  tasksByParentKey: TaskMap,
  overrides: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const expanded = new Set(
    collectDelegatedTaskAncestorKeysFromTasks(openThreadKey, tasksByParentKey),
  );
  for (const [key, open] of overrides) {
    if (open) expanded.add(key);
    else expanded.delete(key);
  }
  return expanded;
}

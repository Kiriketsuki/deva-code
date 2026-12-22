import type { ProjectCloneSnapshot, ProjectId } from "@deva/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";

export function waitForCloneSnapshot(
  atom: Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<ProjectCloneSnapshot>, unknown>>,
  projectId: ProjectId,
) {
  return new Promise<ProjectCloneSnapshot | "unknown">((resolve) => {
    let unsubscribe: (() => void) | undefined;
    let settled = false;
    const read = () => appAtomRegistry.get(atom);
    // Refresh retains the old array. After registration the server starts each subscription with a new list.
    const cached = read();
    appAtomRegistry.refresh(atom);
    const finish = (clone: ProjectCloneSnapshot | "unknown") => {
      settled = true;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(clone);
    };
    let timeout = setTimeout(() => finish("unknown"), 15_000);
    let running = false;
    const check = (result: ReturnType<typeof read>) => {
      if (settled || result._tag === "Initial") return;
      if (result._tag === "Failure") {
        if (!result.waiting) finish("unknown");
        return;
      }
      if (cached._tag === "Success" && result.value === cached.value) return;
      const clone = result.value.find((candidate) => candidate.projectId === projectId);
      if (clone?.phase !== "running") return finish(clone ?? "unknown");
      if (!result.waiting) return finish("unknown");
      if (!running) {
        running = true;
        clearTimeout(timeout);
        timeout = setTimeout(() => finish("unknown"), 30 * 60_000);
      }
    };
    unsubscribe = appAtomRegistry.subscribe(atom, check);
    if (settled) unsubscribe();
    else check(read());
  });
}

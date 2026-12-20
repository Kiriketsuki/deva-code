import { createHandheldCompactionEnvironmentAtoms } from "@deva/client-runtime/state/handheld-compaction";
import type { EnvironmentId, HandheldCompactionSession, ThreadId } from "@deva/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentQueryData } from "./query";

export const handheldCompactionEnvironment =
  createHandheldCompactionEnvironmentAtoms(connectionAtomRuntime);

/** Whether this client may start or mutate handheld compaction on `environmentId`. */
export const canRunHandheldCompactionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(handheldCompactionEnvironment.start.permissionAtom(environmentId))).pipe(
    Atom.withLabel(`handheld-compaction:available:${environmentId}`),
  ),
);

export function readCanRunHandheldCompaction(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canRunHandheldCompactionAtom(environmentId));
}

export function readHandheldCompactionSession(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): HandheldCompactionSession | null {
  return AsyncResult.getOrElse(
    appAtomRegistry.get(
      handheldCompactionEnvironment.session({
        environmentId,
        input: { threadId },
      }),
    ),
    () => null,
  );
}

export function useHandheldCompactionSession(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): HandheldCompactionSession | null {
  return useEnvironmentQueryData(
    environmentId !== null && threadId !== null
      ? handheldCompactionEnvironment.session({
          environmentId,
          input: { threadId },
        })
      : null,
  );
}

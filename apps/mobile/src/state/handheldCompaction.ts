import { createHandheldCompactionEnvironmentAtoms } from "@deva/client-runtime/state/handheld-compaction";
import type { EnvironmentId, HandheldCompactionSession, ThreadId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

export const handheldCompactionEnvironment =
  createHandheldCompactionEnvironmentAtoms(connectionAtomRuntime);

/** Whether this app may start or mutate handheld compaction on `environmentId`. */
export function useCanRunHandheldCompaction(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(handheldCompactionEnvironment.start.permissionAtom(environmentId));
}

export function useHandheldCompactionSession(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): HandheldCompactionSession | null {
  return useEnvironmentQuery(
    environmentId !== null && threadId !== null
      ? handheldCompactionEnvironment.session({
          environmentId,
          input: { threadId },
        })
      : null,
  ).data;
}

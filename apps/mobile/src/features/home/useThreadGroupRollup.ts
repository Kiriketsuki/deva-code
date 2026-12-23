import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { rollUpThreadGroups } from "@deva/client-runtime/state/thread-group-rollup";
import { useAtomValue } from "@effect/atom-react";
import { useMemo } from "react";

import { openQuestionCountsAtom } from "../../state/coordinatorQueues";
import { pendingSyncThreadKeysAtom, staleThreadRowEnvironmentIdsAtom } from "../../state/threads";
import type { ThreadListLayout } from "../threads/threadList";

/** The tiles of Home and the content of the group screens. Null while neither one shows. */
export function useThreadGroupRollup(input: {
  readonly enabled: boolean;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly layout: ThreadListLayout;
}) {
  const { enabled, threads } = input;
  const { workspaceSections, parkedThreads, coordinationByThreadKey } = input.layout;
  const openQuestionCounts = useAtomValue(openQuestionCountsAtom);
  const pendingSyncKeys = useAtomValue(pendingSyncThreadKeysAtom);
  const staleEnvironmentIds = useAtomValue(staleThreadRowEnvironmentIdsAtom);
  return useMemo(
    () =>
      enabled
        ? rollUpThreadGroups({
            threads,
            open: workspaceSections,
            snoozed: parkedThreads.snoozed,
            settled: parkedThreads.settled,
            coordination: coordinationByThreadKey,
            openQuestionCounts,
            pendingSyncKeys,
            staleEnvironmentIds,
          })
        : null,
    [
      enabled,
      threads,
      workspaceSections,
      parkedThreads,
      coordinationByThreadKey,
      openQuestionCounts,
      pendingSyncKeys,
      staleEnvironmentIds,
    ],
  );
}

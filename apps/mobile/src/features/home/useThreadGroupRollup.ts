import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { rollUpThreadGroups } from "@deva/client-runtime/state/thread-group-rollup";
import type { EnvironmentId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import { openQuestionPathsAtom, requestPathsAtom } from "../../state/coordinatorQueues";
import { pendingSyncThreadKeysAtom, staleThreadRowEnvironmentIdsAtom } from "../../state/threads";
import type { ThreadListLayout } from "../threads/threadList";

const NO_PATHS_ATOM = Atom.make((): ReadonlyArray<ReadonlyArray<string>> => []);
const NO_KEYS_ATOM = Atom.make((): ReadonlySet<string> => new Set());
const NO_ENVIRONMENTS_ATOM = Atom.make((): ReadonlySet<EnvironmentId> => new Set());

/** The tiles of Home and the content of the group screens. Null while neither one shows. */
export function useThreadGroupRollup(input: {
  readonly enabled: boolean;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly layout: ThreadListLayout;
}) {
  const { enabled, threads } = input;
  const { workspaceSections, parkedThreads, coordinationByThreadKey } = input.layout;
  // The sidebar and the list of threads show no tiles, so they subscribe to nothing here.
  const paths = useAtomValue(enabled ? openQuestionPathsAtom : NO_PATHS_ATOM);
  const requests = useAtomValue(enabled ? requestPathsAtom : NO_PATHS_ATOM);
  const pendingSyncKeys = useAtomValue(enabled ? pendingSyncThreadKeysAtom : NO_KEYS_ATOM);
  const staleEnvironmentIds = useAtomValue(
    enabled ? staleThreadRowEnvironmentIdsAtom : NO_ENVIRONMENTS_ATOM,
  );
  return useMemo(
    () =>
      enabled
        ? rollUpThreadGroups({
            threads,
            open: workspaceSections,
            snoozed: parkedThreads.snoozed,
            settled: parkedThreads.settled,
            coordination: coordinationByThreadKey,
            openQuestionPaths: paths,
            requestPaths: requests,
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
      paths,
      requests,
      pendingSyncKeys,
      staleEnvironmentIds,
    ],
  );
}

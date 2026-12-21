import { scopedThreadKey } from "@deva/client-runtime/environment";
import {
  resolveThreadCoordinationStates,
  threadCoordinationNowAtom,
  threadCoordinationStatesEqual,
} from "@deva/client-runtime/state/thread-topology";
import type { ScopedThreadRef } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { environmentThreadShells } from "./threads";

const EMPTY_THREAD_COORDINATION_ATOM = Atom.make(undefined);
const threadCoordinationByKeyAtom = Atom.family((rootKey: string) =>
  Atom.make((get) =>
    resolveThreadCoordinationStates(get(environmentThreadShells.quietThreadShellsAtom), {
      rootKey,
      now: get(threadCoordinationNowAtom),
    }).get(rootKey),
  ).pipe(
    Atom.withEquality(threadCoordinationStatesEqual),
    Atom.withLabel(`thread-coordination:${rootKey}`),
  ),
);

export function useThreadCoordination(threadRef: ScopedThreadRef | null) {
  return useAtomValue(
    threadRef === null
      ? EMPTY_THREAD_COORDINATION_ATOM
      : threadCoordinationByKeyAtom(scopedThreadKey(threadRef)),
  );
}

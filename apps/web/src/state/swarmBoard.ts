import { createSwarmBoardAtoms } from "@deva/client-runtime/state/swarm-board";
import type { EnvironmentId, ScopedThreadRef, SwarmBoardStreamEvent } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "./presentation";

export const swarmBoardAtoms = createSwarmBoardAtoms(connectionAtomRuntime);

const EMPTY_SWARM_BOARD_ATOM = Atom.make<AsyncResult.AsyncResult<SwarmBoardStreamEvent, unknown>>(
  AsyncResult.initial(false),
).pipe(Atom.withLabel("web-swarm-board:empty"));

/** The board's stream for a thread, or an idle atom so a disabled caller opens no subscription. */
export function swarmBoardStreamAtom(threadRef: ScopedThreadRef | null, enabled: boolean) {
  return threadRef === null || !enabled
    ? EMPTY_SWARM_BOARD_ATOM
    : swarmBoardAtoms.snapshotAtom({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      });
}

/** The server serves the board and this session may read it. */
export function useSwarmBoardEnabled(environmentId: EnvironmentId | null): boolean {
  const offered = useAtomValue(
    environmentPresentations.serverConfigsAtom,
    (configs) =>
      environmentId !== null &&
      configs.get(environmentId)?.environment.capabilities.swarmBoard === true,
  );
  const permitted = useAtomValue(swarmBoardAtoms.refreshCommand.permissionAtom(environmentId));
  return offered && permitted;
}

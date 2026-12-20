import { createSwarmBoardAtoms } from "@deva/client-runtime/state/swarm-board";
import type { EnvironmentId, SwarmBoardStreamEvent, ThreadId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentServerConfig } from "./entities";

export const swarmBoardAtoms = createSwarmBoardAtoms(connectionAtomRuntime);

const EMPTY_SWARM_BOARD_ATOM = Atom.make<AsyncResult.AsyncResult<SwarmBoardStreamEvent, unknown>>(
  AsyncResult.initial(false),
).pipe(Atom.withLabel("mobile-swarm-board:empty"));

type SwarmBoardTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** The board's stream for a thread, or an idle atom so a disabled caller opens no subscription. */
export function swarmBoardStreamAtom(target: SwarmBoardTarget | null, enabled: boolean) {
  return target === null || !enabled
    ? EMPTY_SWARM_BOARD_ATOM
    : swarmBoardAtoms.snapshotAtom({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
}

/** The server serves the board and this session may read it. */
export function useSwarmBoardEnabled(environmentId: EnvironmentId | null): boolean {
  const offered =
    useEnvironmentServerConfig(environmentId)?.environment.capabilities.swarmBoard === true;
  const permitted = useAtomValue(swarmBoardAtoms.refreshCommand.permissionAtom(environmentId));
  return offered && permitted;
}

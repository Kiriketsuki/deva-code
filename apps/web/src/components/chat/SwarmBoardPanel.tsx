import type { ScopedThreadRef, SwarmBoardSnapshot } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import {
  swarmBoardAtoms,
  swarmBoardStreamAtom,
  useSwarmBoardEnabled,
} from "../../state/swarmBoard";
import { useAtomCommand } from "../../state/use-atom-command";
import { SwarmBoardView } from "../swarm/SwarmBoardView";
import { resolveShownSnapshot } from "../swarm/swarmBoard.logic";

interface RefreshedSnapshot {
  readonly baseEtag: string | null;
  readonly snapshot: SwarmBoardSnapshot | null;
}

export function SwarmBoardPanel(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const enabled = useSwarmBoardEnabled(threadRef.environmentId);
  const result = useAtomValue(swarmBoardStreamAtom(threadRef, enabled));
  const live = AsyncResult.getOrElse(result, () => null)?.snapshot ?? null;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(threadRef.environmentId);
  const maximized = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).maximized === true,
  );
  const refreshBoard = useAtomCommand(swarmBoardAtoms.refreshCommand, {
    label: "Refresh swarm board",
  });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState<RefreshedSnapshot | null>(null);

  const refresh = async () => {
    if (!enabled || refreshing) return;
    const baseEtag = live?.etag ?? null;
    setRefreshing(true);
    const outcome = await refreshBoard({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    setRefreshing(false);
    if (outcome._tag === "Success") setRefreshed({ baseEtag, snapshot: outcome.value.snapshot });
  };

  return (
    <SwarmBoardView
      snapshot={resolveShownSnapshot(live, refreshed)}
      httpBaseUrl={httpBaseUrl}
      maximized={maximized}
      canRefresh={enabled}
      refreshing={refreshing}
      onRefresh={() => void refresh()}
      onToggleMaximized={() => useRightPanelStore.getState().setMaximized(threadRef, !maximized)}
    />
  );
}

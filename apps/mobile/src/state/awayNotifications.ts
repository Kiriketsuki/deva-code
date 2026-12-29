import {
  createAwayNotificationsEnvironmentAtoms,
  awayDigestCount,
} from "@deva/client-runtime/state/away-notifications";
import { enabledEnvironmentIds } from "@deva/client-runtime/state/connections";
import { AsyncResult, Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentCatalog } from "../connection/catalog";
import { coordinatorQueuesEnvironment as queues } from "./coordinatorQueues";
import { isFreshResult } from "./queueView";
import { connectedEnvironmentIdsAtom } from "./presentation";

export const away = createAwayNotificationsEnvironmentAtoms(connectionAtomRuntime);
export const selectedDigestAtom = Atom.make<string | null>(null);
export const pendingDigestsAtom = Atom.make((get) => {
  const selected = get(selectedDigestAtom);
  const connected = new Set(get(connectedEnvironmentIdsAtom));
  return Array.from(enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))).flatMap(
    (environmentId) => {
      // Keep an open sheet subscribed across a loss without adding offline digests to the home list.
      if (!connected.has(environmentId) && !selected) return [];
      const result = get(away.digestAtom(environmentId));
      const digest = AsyncResult.getOrElse(result, () => null)?.digest ?? null;
      const count = awayDigestCount(digest);
      if (!digest || !count) return [];
      const digestId = digest.digestId;
      const key = JSON.stringify([environmentId, digestId]);
      if (!connected.has(environmentId) && key !== selected) return [];
      const offline = !isFreshResult(result, get(queues.currentSessionAtom(environmentId)));
      return [
        {
          environmentId,
          digest,
          digestId,
          count,
          key,
          offline,
          canAck: !offline && get(away.ack.permissionAtom(environmentId)),
        },
      ];
    },
  );
});

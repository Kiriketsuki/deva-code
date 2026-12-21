import {
  createAwayNotificationsEnvironmentAtoms,
  awayDigestCount,
} from "@deva/client-runtime/state/away-notifications";
import { Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";
import { connectedEnvironmentIdsAtom } from "./presentation";

export const away = createAwayNotificationsEnvironmentAtoms(connectionAtomRuntime);
export const selectedDigestAtom = Atom.make<string | null>(null);
export const pendingDigestsAtom = Atom.make((get) =>
  get(connectedEnvironmentIdsAtom).flatMap((environmentId) => {
    const result = get(away.digestAtom(environmentId));
    const digest = result._tag === "Success" ? result.value.digest : null;
    const count = awayDigestCount(digest);
    if (!digest || !count) return [];
    const digestId = digest.digestId;
    return [
      {
        environmentId,
        digest,
        digestId,
        count,
        key: JSON.stringify([environmentId, digestId]),
        canAck: get(away.ack.permissionAtom(environmentId)),
      },
    ];
  }),
);

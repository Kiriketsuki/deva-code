import {
  createPriorityQuotaAtoms,
  quotaAlert,
  quotaNotice,
} from "@deva/client-runtime/state/priority-quota";
import type { EnvironmentId } from "@deva/contracts";
import { Atom } from "effect/reactivity";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

export const priorityQuota = createPriorityQuotaAtoms(
  connectionAtomRuntime,
  environmentCatalog.catalogValueAtom,
  environmentThreadShells.environmentThreadIndexAtom,
);

export const quotaNoticeAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const snapshot = get(priorityQuota.snapshotAtom(environmentId));
    if (!snapshot) return null;
    const providers = get(serverEnvironment.configValueAtom(environmentId))?.providers ?? [];
    return quotaNotice(
      snapshot,
      new Set(
        providers
          .filter((provider) => provider.usageLimits?.zeroSpendCap === true)
          .map((provider) => provider.instanceId),
      ),
    );
  }),
);

/** What the Usage badge says, or null for no badge. */
export const quotaAlertAtom = Atom.make((get) =>
  quotaAlert(get(priorityQuota.environmentIdsAtom).map((id) => get(quotaNoticeAtom(id)))),
).pipe(
  Atom.withEquality(
    (a: ReturnType<typeof quotaAlert>, b: ReturnType<typeof quotaAlert>) =>
      a?.lowestPct === b?.lowestPct,
  ),
);

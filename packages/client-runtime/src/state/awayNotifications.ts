import {
  WS_METHODS,
  type AwayAlertItem,
  type AwayDigest,
  type EnvironmentId,
} from "@deva/contracts";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createAwayNotificationsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const alerts = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:away-alerts",
    tag: WS_METHODS.awayAlertsSubscribe,
    idleTtlMs: 0,
  });
  const digest = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:away-digest",
    tag: WS_METHODS.awayDigestSubscribe,
    idleTtlMs: 0,
  });
  return {
    alertsAtom: (environmentId: EnvironmentId) => alerts({ environmentId, input: {} }),
    digestAtom: (environmentId: EnvironmentId) => digest({ environmentId, input: {} }),
    ack: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:away-digest:ack",
      tag: WS_METHODS.awayDigestAck,
    }),
  };
}

export function awayAlertText(
  item: AwayAlertItem,
  titles: Readonly<Record<AwayAlertItem["kind"], string>>,
) {
  return {
    title: item.kind === "needs-you" && item.title ? item.title : titles[item.kind],
    body: item.body,
  };
}

const priority = { low: 0, normal: 1, high: 2, urgent: 3 };
export function mostUrgentAwayAlert(items: readonly AwayAlertItem[]) {
  return items.reduce<AwayAlertItem | undefined>(
    (first, item) => (!first || priority[item.urgency] > priority[first.urgency] ? item : first),
    undefined,
  );
}

export function awayDigestCount(digest: AwayDigest | null): number {
  if (!digest) return 0;
  const omitted = Object.values(digest.truncated).reduce((total, count) => total + count, 0);
  return digest.groups.reduce(
    (total, group) =>
      total +
      group.needsYou.length +
      group.decisions.length +
      group.readyForReview.length +
      group.blockedOrFailed.length,
    omitted,
  );
}

export function isAwayDigestEmpty(digest: AwayDigest | null) {
  return awayDigestCount(digest) === 0;
}

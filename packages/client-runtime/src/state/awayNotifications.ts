import {
  WS_METHODS,
  type AwayAlertBatch,
  type AwayAlertItem,
  type AwayDigest,
  type EnvironmentId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import { queueSession } from "./queueSession.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentSubscriptionAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createAwayNotificationsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const alerts = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:away-alerts",
    tag: WS_METHODS.awayAlertsSubscribe,
    // A stream atom keeps only the last element of each chunk.
    transform: (stream) => Stream.rechunk(stream, 1),
    idleTtlMs: 0,
  });
  const digest = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:away-digest",
    subscribe: () =>
      subscribeDynamicWithSession(WS_METHODS.awayDigestSubscribe, () => Effect.succeed({})).pipe(
        Stream.map(([session, result]) => {
          queueSession(session).add(result);
          return result;
        }),
      ),
    idleTtlMs: 0,
  });
  return {
    alertsAtom: Atom.family((environmentId: EnvironmentId) =>
      liveAwayAlertsAtom(environmentId, alerts({ environmentId, input: {} })),
    ),
    digestAtom: (environmentId: EnvironmentId) => digest({ environmentId, input: {} }),
    ack: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:away-digest:ack",
      tag: WS_METHODS.awayDigestAck,
    }),
  };
}

// Each environment has a live-only stream. The atom can retain its last success across a restart.
const lastAlertKey = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<string | null>(null).pipe(Atom.keepAlive),
);

function batchKey({ emittedAt, items }: AwayAlertBatch) {
  return JSON.stringify([
    emittedAt,
    items.map((item) => [
      item.kind,
      item.threadId,
      item.createdAt,
      item.deepLink.threadId,
      item.deepLink.needsYouId,
      item.urgency,
      item.title,
      item.body,
    ]),
  ]);
}

export function liveAwayAlertsAtom(
  environmentId: EnvironmentId,
  alerts: Atom.Atom<AsyncResult.AsyncResult<AwayAlertBatch, unknown>>,
) {
  const last = lastAlertKey(environmentId);
  return Atom.make((get): AwayAlertBatch | null => {
    // Start after any cached success, including one retained by a failure.
    const cached = AsyncResult.value(get.once(alerts));
    if (Option.isSome(cached)) get.set(last, batchKey(cached.value));
    get.subscribe(alerts, (result) => {
      // Successes stay waiting for the lifetime of the stream.
      if (result._tag !== "Success") return;
      const key = batchKey(result.value);
      if (get.once(last) === key) return;
      get.set(last, key);
      get.setSelf(result.value);
    });
    return null;
  }).pipe(Atom.setIdleTTL(0));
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

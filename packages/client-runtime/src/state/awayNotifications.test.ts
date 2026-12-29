import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { Atom, AtomRegistry } from "effect/reactivity";
import { EnvironmentRegistry } from "../connection/registry.ts";
import * as rpc from "../rpc/client.ts";
import {
  EnvironmentId,
  type AwayAlertBatch,
  ThreadId,
  type AwayAlertItem,
  type AwayDigest,
} from "@deva/contracts";
import { expect, it, vi } from "vite-plus/test";
import {
  liveAwayAlertsAtom,
  createAwayNotificationsEnvironmentAtoms,
  awayAlertText,
  awayDigestCount,
  isAwayDigestEmpty,
  mostUrgentAwayAlert,
} from "./awayNotifications.ts";

const threadId = ThreadId.make("build");
const createdAt = "2026-12-18T10:00:00.000Z";

it("leads with the first urgent alert and uses client titles with server content", () => {
  const failure: AwayAlertItem = {
    kind: "failure",
    threadId,
    title: "Run failed",
    body: "Build",
    urgency: "high",
    deepLink: { threadId },
    createdAt,
  };
  const escalation: AwayAlertItem = {
    ...failure,
    kind: "sirke-escalation",
    urgency: "urgent",
    body: "Review the plan",
  };
  const first = mostUrgentAwayAlert([failure, escalation, { ...failure, urgency: "urgent" }]);
  expect(first).toBe(escalation);
  expect(
    awayAlertText(first!, {
      "needs-you": "Question",
      "sirke-escalation": "Escalation",
      failure: "Failure",
    }),
  ).toEqual({ title: "Escalation", body: "Review the plan" });
  expect(mostUrgentAwayAlert([])).toBeUndefined();
});

it("shows the text of the server as it is, because the server removes the Markdown signs", () => {
  const item: AwayAlertItem = {
    kind: "needs-you",
    threadId,
    title: "Rename _cache_?",
    body: "Use &amp; or \\.ts$",
    urgency: "high",
    deepLink: { threadId },
    createdAt,
  };
  const { title, body } = item;
  const titles = { "needs-you": "", "sirke-escalation": "", failure: "" };
  expect(awayAlertText(item, titles)).toEqual({ title, body });
});

it("counts omitted items once across groups and skips empty digests", () => {
  const empty: AwayDigest = {
    digestId: "digest",
    windowStart: createdAt,
    windowEnd: createdAt,
    groups: [],
    truncated: { needsYou: 0, decisions: 0, blockedOrFailed: 0, readyForReview: 0 },
  };
  expect(isAwayDigestEmpty(null)).toBe(true);
  expect(isAwayDigestEmpty(empty)).toBe(true);
  const digest: AwayDigest = {
    ...empty,
    groups: ["a", "b"].map((key) => ({
      key,
      name: key,
      needsYou: [],
      decisions: [],
      readyForReview: [],
      blockedOrFailed: [{ threadId, title: "Build", reason: "failed", updatedAt: createdAt }],
    })),
    truncated: { ...empty.truncated, needsYou: 2, decisions: 1 },
  };
  expect(isAwayDigestEmpty(digest)).toBe(false);
  expect(awayDigestCount(digest)).toBe(5);
});

const batch = (body: string, emittedAt = createdAt): AwayAlertBatch => ({
  emittedAt,
  items: [
    {
      threadId,
      createdAt,
      body,
      kind: "failure",
      title: "Build",
      urgency: "high",
      deepLink: { threadId },
    },
  ],
});

it("preserves both batches in one RPC chunk while the stream stays open", async () => {
  const chunk = Promise.withResolvers<readonly AwayAlertBatch[]>();
  const stream = Stream.fromEffect(Effect.promise(() => chunk.promise)).pipe(
    Stream.flatMap(Stream.fromIterable),
    Stream.concat(Stream.never),
  );
  using _rpc = vi.spyOn(rpc, "subscribe").mockReturnValue(stream);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry, {
      followStream: (_id: EnvironmentId, source: typeof stream) => source,
    } as unknown as EnvironmentRegistry["Service"]),
  );
  const alerts = createAwayNotificationsEnvironmentAtoms(runtime).alertsAtom(
    EnvironmentId.make("env"),
  );
  const registry = AtomRegistry.make();
  using stack = new DisposableStack();
  stack.defer(() => registry.dispose());
  const seen: AwayAlertBatch[] = [];
  const first = batch("one");
  const second = batch("two");
  const received = Promise.withResolvers<void>();
  stack.defer(
    registry.subscribe(alerts, (value) => {
      if (!value) return;
      seen.push(value);
      if (value === second) received.resolve();
    }),
  );
  chunk.resolve([first, second]);
  await received.promise;

  expect(seen).toEqual([first, second]);
});

function liveAlerts() {
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make("env");
  let queue: Queue.Queue<AwayAlertBatch, string | Cause.Done>;
  const alerts = Atom.make(
    Stream.callback<AwayAlertBatch, string>((next) =>
      Effect.sync(() => {
        queue = next;
      }),
    ),
  );
  const seen: AwayAlertBatch[] = [];
  registry.mount(alerts);
  const live = liveAwayAlertsAtom(environmentId, alerts);
  const subscribe = () =>
    registry.subscribe(live, (value) => {
      if (value) seen.push(value);
    });
  const next = async (publish: () => void) => {
    const received = Promise.withResolvers<void>();
    const stop = registry.subscribe(alerts, () => received.resolve());
    publish();
    await received.promise;
    stop();
  };
  return {
    subscribe,
    seen,
    send: (value: AwayAlertBatch) => next(() => Queue.offerUnsafe(queue, value)),
    fail: async () => {
      await next(() => Queue.failCauseUnsafe(queue, Cause.fail("offline")));
      const result = registry.get(alerts);
      expect(result._tag === "Failure" && Option.isSome(result.previousSuccess)).toBe(true);
    },
    reconnect: () => registry.refresh(alerts),
    [Symbol.dispose]: () => registry.dispose(),
  };
}

it("ignores a repeated live batch and still delivers the next batch for the same thread", async () => {
  using feed = liveAlerts();
  feed.subscribe();
  const first = batch("one");
  const second = batch("one", "2026-12-18T10:00:05.000Z");
  await feed.send(first);
  await feed.send(structuredClone(first));
  await feed.send(second);
  expect(feed.seen).toEqual([first, second]);
});

it("ignores a failure with a previous value and a reconnect that repeats it", async () => {
  using feed = liveAlerts();
  feed.subscribe();
  await feed.send(batch("one"));
  await feed.fail();
  feed.reconnect();
  await feed.send(batch("one"));
  await feed.send(batch("two"));
  expect(feed.seen).toEqual([batch("one"), batch("two")]);
});

it("skips a batch that arrived before mount, including a repeat after resume", async () => {
  using feed = liveAlerts();
  await feed.send(batch("old"));
  feed.subscribe();
  feed.reconnect();
  await feed.send(batch("old"));
  await feed.send(batch("new"));
  expect(feed.seen).toEqual([batch("new")]);
});

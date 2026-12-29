import { assert, describe, it } from "@effect/vitest";
import {
  type OrchestrationV2ThreadProjection,
  ProviderInstanceId,
  ScheduledTaskId,
  type ThreadId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";

import type { Steps } from "../testkit/story/Step.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const options = { name: "queue-delivery", queueDelivery: true } as const;
const story = Story.make(options);

const agent = (sender: string) =>
  ({ createdBy: "agent", creationSource: "mcp", senderThreadId: Thread.ref(sender) }) as const;
const event = {
  createdBy: "agent",
  creationSource: "server",
  envelope: { origin: "system_event", eventType: "thread.run_completed" },
} as const;
const schedule = { scheduledTaskId: ScheduledTaskId.make("task:nightly") };
const nextTurn = { explicitQueue: true } as const;

/** The running turn takes this message as a steer. */
const goesIn = (thread: ThreadId, text: string): Steps => [
  Story.call(Provider.steerTurn, { threadId: thread, text }),
  Story.succeed(Provider.steerTurn),
];
const waits = (thread: ThreadId, ...texts: ReadonlyArray<string>) =>
  Story.projection(thread, (p) => assert.deepEqual(waitingTexts(p), [...texts]));
const waitingTexts = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs
    .filter((run) => run.status === "queued")
    .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal))
    .map((run) => projection.messages.find((m) => m.id === run.userMessageId)?.text);

describe("Spec: waiting messages go into the running turn (#518)", () => {
  it.effect("each message that no person wrote goes in at once, and a person waits", () => {
    const t1 = Thread.ref("direct-kinds");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "from a person")),
      Story.when(Thread.queue(t1, "event", event)),
      goesIn(t1, "event"),
      Story.when(Thread.queue(t1, "report", agent("child"))),
      goesIn(t1, "report"),
      Story.when(Thread.queue(t1, "nightly", schedule)),
      goesIn(t1, "nightly"),
      waits(t1, "from a person"),
      Story.emit(Provider.steersRead(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "from a person"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "cancelled", "cancelled", "cancelled"]),
    );
  });

  it.effect("a message for the next turn goes in after 5 minutes, before the later ones", () => {
    const t1 = Thread.ref("direct-next-turn");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "first", { ...agent("child"), ...nextTurn })),
      Story.when(Thread.queue(t1, "second", agent("child"))),
      Story.when(Thread.queue(t1, "other", agent("sibling"))),
      goesIn(t1, "other"),
      Story.advance("4 minutes"),
      waits(t1, "first", "second"),
      Story.advance("1 minute"),
      goesIn(t1, "first"),
      goesIn(t1, "second"),
      waits(t1),
    );
  });

  it.effect("a new message passes a young one that its sender kept for the next turn", () => {
    const t1 = Thread.ref("direct-passes-own");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "for later", { ...agent("child"), ...nextTurn })),
      Story.when(Thread.send(t1, "now", { ...agent("child"), deliveryIntent: "auto" })),
      goesIn(t1, "now"),
      waits(t1, "for later"),
    );
  });

  it.effect("a person who waits for 5 minutes stops the delivery until the turn ends", () => {
    const t1 = Thread.ref("direct-person-waits");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "from a person")),
      Story.advance("5 minutes"),
      Story.when(Thread.queue(t1, "event", event)),
      Story.advance("10 minutes"),
      waits(t1, "from a person", "event"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "from a person"),
      Story.advance("1 second"),
      goesIn(t1, "event"),
    );
  });

  it.effect(
    "the switch keeps old and new messages for the next turn, and off is not for ever",
    () => {
      const t1 = Thread.ref("direct-switch");
      return story(
        Story.runningTurn(t1, "long work"),
        Story.when(Thread.updateMetadata(t1, { directDelivery: false })),
        Story.when(Thread.queue(t1, "event", event)),
        Story.when(Thread.send(t1, "report", { ...agent("child"), deliveryIntent: "auto" })),
        Story.when(Thread.send(t1, "nightly", { ...schedule, deliveryIntent: "auto" })),
        Story.advance("10 minutes"),
        waits(t1, "event", "report", "nightly"),
        Story.when(
          Thread.steer(t1, "on purpose", { ...agent("sibling"), deliveryIntent: "steer" }),
        ),
        goesIn(t1, "on purpose"),
        Story.when(Thread.updateMetadata(t1, { directDelivery: true })),
        goesIn(t1, "event"),
        goesIn(t1, "report"),
        goesIn(t1, "nightly"),
        waits(t1),
      );
    },
  );

  it.effect("a message that cannot go keeps the later ones of its sender back", () => {
    const t1 = Thread.ref("direct-sender-order");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "/context", agent("child"))),
      Story.when(Thread.queue(t1, "after it", agent("child"))),
      Story.when(Thread.queue(t1, "other", agent("sibling"))),
      goesIn(t1, "other"),
      Story.advance("10 minutes"),
      waits(t1, "/context", "after it"),
    );
  });

  it.effect("a turn that waits for an answer gets the message after the answer", () => {
    const t1 = Thread.ref("direct-question");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.emit(Provider.approvalRequest(t1, { id: "approval" })),
      Story.when(Thread.queue(t1, "event", event)),
      Story.advance("1 minute"),
      waits(t1, "event"),
      Story.when(Thread.respond(t1, "approval", { decision: "accept" })),
      Story.call(Provider.respondToRuntimeRequest),
      Story.succeed(Provider.respondToRuntimeRequest),
      Story.advance("15 seconds"),
      goesIn(t1, "event"),
    );
  });

  it.effect("a provider that does not report reads takes a message only from a person", () => {
    const t1 = Thread.ref("direct-no-reports");
    return Story.make({
      ...options,
      providers: { codex: { capabilities: { turns: { reportsSteerReads: false } } } },
    })(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "event", event)),
      Story.advance("10 minutes"),
      waits(t1, "event"),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 1, left: 0, started: false })),
      goesIn(t1, "event"),
    );
  });

  it.effect("a provider without steers takes them together in the next turn", () => {
    const t1 = Thread.ref("direct-unsupported");
    return Story.make({
      ...options,
      providers: { codex: { capabilities: { turns: { supportsActiveSteering: false } } } },
    })(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "one", event)),
      Story.advance("1 second"),
      Story.when(Thread.queue(t1, "two", agent("child"))),
      Story.advance("10 minutes"),
      Story.sendAll(t1, (result) =>
        assert.deepEqual(result, { sent: 0, left: 2, started: false, stoppedBy: "unsupported" }),
      ),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "one\n\ntwo"),
    );
  });
});

describe("Spec: an unread message is never lost (#518)", () => {
  const unreadAtStop = (t1: ThreadId, holdQueue: boolean): Steps =>
    [
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "event", event)),
      goesIn(t1, "event"),
      Story.when(Thread.queue(t1, "from a person")),
      Story.when(Thread.promoteQueued(t1)),
      goesIn(t1, "from a person"),
      Story.when(Thread.interrupt(t1, { holdQueue })),
      Story.emit(Provider.noWait(Provider.steerUpdated(t1, { status: "cancelled" }))),
      Story.turnInterrupts(t1),
    ].flat();

  it.effect("after a Stop the unread event waits in a held queue, and Resume sends it once", () => {
    const t1 = Thread.ref("unread-stop");
    return story(
      unreadAtStop(t1, true),
      Story.runs(t1, ["interrupted", "cancelled", "cancelled", "queued:held"]),
      Story.advance("10 minutes"),
      waits(t1, "event"),
      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, "event"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["interrupted", "cancelled", "cancelled", "completed"]),
    );
  });

  it.effect("after an interrupt that does not hold the queue the unread event starts", () => {
    const t1 = Thread.ref("unread-interrupt");
    return story(unreadAtStop(t1, false), Story.turnStarts(t1, "event"));
  });

  it.effect("a crash of the provider during the delivery brings the messages back in order", () => {
    const t1 = Thread.ref("unread-crash");
    return story(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "one", event)),
      Story.when(Thread.queue(t1, "two", event)),
      Story.call(Provider.steerTurn, { threadId: t1, text: "one" }),
      Story.emit(Provider.turnFailed(t1, { message: "the process ended" })),
      waits(t1, "one", "two"),
    );
  });
});

describe("Regressions: a message that leaves the queue (#518)", () => {
  const manual = Story.make({ name: "queue-delivery-manual" });

  it.effect("the switch also stops a delivery that read the thread before", () => {
    const t1 = Thread.ref("switch-under-lock");
    return manual(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "event", event)),
      Story.when(Thread.updateMetadata(t1, { directDelivery: false })),
      Story.when(Thread.promoteQueued(t1, 0, { unattended: true })),
      Story.rejected("OrchestratorDispatchError", /can't take this message/),
      waits(t1, "event"),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 1, left: 0, started: false })),
      goesIn(t1, "event"),
    );
  });

  it.effect("a message that the agent declines goes back before the later one", () => {
    const t1 = Thread.ref("declined-order");
    return manual(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "one", event)),
      Story.when(Thread.queue(t1, "two", event)),
      // The second time, its queue entry is younger than the one of the later message.
      ...[1, 2].flatMap(() => [
        Story.when(Thread.promoteQueued(t1)),
        Story.call(Provider.steerTurn, { threadId: t1, text: "one" }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        waits(t1, "one", "two"),
      ]),
    );
  });

  it.effect("a message that restarts the turn runs one time", () => {
    const t1 = Thread.ref("restart-once");
    const codex = ProviderInstanceId.make("codex");
    return Story.make({
      name: "queue-delivery-restart",
      providers: {
        codex: { planSelectionTransition: () => Effect.succeed({ type: "restart_session" }) },
      },
    })(
      Story.runningTurn(t1, "long work"),
      Story.when(
        Thread.queue(t1, "other model", { modelSelection: { instanceId: codex, model: "b" } }),
      ),
      Story.when(Thread.promoteQueued(t1)),
      Story.turnInterrupts(t1),
      Story.turnStarts(t1, "other model"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "cancelled"]),
    );
  });
});

describe("Spec: Send all (#518)", () => {
  const sendsNothingMore = (thread: ThreadId) => waits(thread);

  it.effect("each message goes in its order, and one that needs its own turn stays", () => {
    const t1 = Thread.ref("all-kinds");
    return Story.make({ name: "queue-send-all" })(
      Story.runningTurn(t1, "long work"),
      ...[
        Thread.queue(t1, "person 1"),
        Thread.queue(t1, "event", event),
        Thread.queue(t1, "/context", agent("child")),
        Thread.queue(t1, "after it", agent("child")),
        Thread.queue(t1, "report", { ...agent("sibling"), ...nextTurn }),
        Thread.queue(t1, "person 2"),
      ].map((command) => Story.when(command)),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 4, left: 2, started: false })),
      goesIn(t1, "person 1"),
      goesIn(t1, "event"),
      goesIn(t1, "report"),
      goesIn(t1, "person 2"),
      waits(t1, "/context", "after it"),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 0, left: 2, started: false })),
      Story.emit(Provider.steersRead(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "/context"),
    );
  });

  it.effect("two calls at the same time send each message once and hold no sender back", () => {
    const t1 = Thread.ref("all-twice");
    return Story.make({ name: "queue-send-all-twice" })(
      Story.runningTurn(t1, "long work"),
      ...["child 1", "child 2", "child 3"].map((text) =>
        Story.when(Thread.queue(t1, text, agent("child"))),
      ),
      Story.when(Thread.queue(t1, "sibling 1", agent("sibling"))),
      Story.when(Thread.queue(t1, "child 4", agent("child"))),
      Story.when(Thread.queue(t1, "sibling 2", agent("sibling"))),
      Story.sendAllTwice(t1, (first, second) => {
        assert.deepEqual([first.left, second.left], [0, 0]);
        assert.equal(first.sent + second.sent, 6);
      }),
      ...["child 1", "child 2", "child 3", "sibling 1", "child 4", "sibling 2"].map((text) =>
        goesIn(t1, text),
      ),
      waits(t1),
    );
  });

  it.effect.each([
    { by: "another call", overtake: (t: ThreadId) => Thread.promoteQueued(t), steered: ["one"] },
    {
      by: "the automatic delivery",
      overtake: (t: ThreadId) => Thread.promoteQueued(t, 0, { unattended: true }),
      steered: ["one"],
    },
    { by: "Remove", overtake: (t: ThreadId) => Thread.cancelQueued(t), steered: [] },
  ])("a message that $by takes in the meantime does not hold its sender back", (test) => {
    const t1 = Thread.ref("all-overtaken");
    return Story.make({ name: "queue-send-all-overtaken" })(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "one", agent("child"))),
      Story.when(Thread.queue(t1, "two", agent("child"))),
      Story.sendAll(
        t1,
        (result) => assert.deepEqual(result, { sent: 1, left: 0, started: false }),
        "send-all",
        [Story.when(test.overtake(t1))],
      ),
      ...[...test.steered, "two"].map((text) => goesIn(t1, text)),
      waits(t1),
    );
  });

  it.effect.each([
    { why: "it is now a command", waits: ["/context", "child 2"] },
    { why: "the agent declined it and it came back", waits: ["child 1", "child 2"] },
    {
      why: "nobody knows, because the second read fails",
      waits: ["/context", "child 2"],
      fails: true,
    },
  ])("a refused message holds only its own sender back: $why", (test) => {
    const t1 = Thread.ref("all-refused");
    let failures = test.fails === true ? 1 : 0;
    return Story.make({
      name: "queue-send-all-refused",
      failsDeliveryRead: (read) => read?.runStatuses?.join() === "queued" && failures-- > 0,
    })(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "child 1", agent("child"))),
      Story.when(Thread.queue(t1, "child 2", agent("child"))),
      Story.when(Thread.queue(t1, "sibling 1", agent("sibling"))),
      Story.when(Thread.queue(t1, "sibling 2", agent("sibling"))),
      Story.sendAll(
        t1,
        (result) => assert.deepEqual(result, { sent: 1, left: 2, started: false }),
        "send-all",
        [
          test.waits[0] === "/context"
            ? Story.when(Thread.editQueued(t1, 0, { text: "/context" }))
            : [
                Story.when(Thread.promoteQueued(t1)),
                Story.call(Provider.steerTurn, { threadId: t1, text: "child 1" }),
                Story.fail(Provider.steerTurn, Provider.steerDeclined()),
                waits(t1, "child 1", "child 2", "sibling 1", "sibling 2"),
              ],
          Story.when(Thread.cancelQueued(t1, 2)),
        ],
      ),
      goesIn(t1, "sibling 2"),
      waits(t1, ...test.waits),
    );
  });

  it.effect("a repeated call does not take a message that came after the tap", () => {
    const t1 = Thread.ref("all-repeated");
    return Story.make({ name: "queue-send-all-repeated" })(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "person 1")),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 1, left: 0, started: false })),
      goesIn(t1, "person 1"),
      Story.when(Thread.queue(t1, "for later")),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 0, left: 1, started: false })),
      waits(t1, "for later"),
    );
  });

  it.effect("a repeated call sends nothing if the queue was empty at the tap", () => {
    const t1 = Thread.ref("all-repeated-empty");
    return Story.make({ name: "queue-send-all-empty" })(
      Story.runningTurn(t1, "long work"),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 0, left: 0, started: false })),
      Story.when(Thread.queue(t1, "for later")),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 0, left: 1, started: false })),
      waits(t1, "for later"),
    );
  });

  it.effect("a held queue without a turn starts", () => {
    const t1 = Thread.ref("all-held");
    return Story.make({ name: "queue-send-all-held" })(
      Story.runningTurn(t1, "long work"),
      Story.when(Thread.queue(t1, "person 1")),
      Story.when(Thread.queue(t1, "person 2")),
      Story.when(Thread.interrupt(t1, { holdQueue: true })),
      Story.turnInterrupts(t1),
      Story.runs(t1, ["interrupted", "queued:held", "queued:held"]),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 0, left: 1, started: true })),
      Story.turnStarts(t1, "person 1"),
      Story.sendAll(
        t1,
        (result) => assert.deepEqual(result, { sent: 1, left: 0, started: false }),
        "second-tap",
      ),
      goesIn(t1, "person 2"),
      sendsNothingMore(t1),
      Story.sendAll(t1, (result) => assert.deepEqual(result, { sent: 0, left: 0, started: false })),
    );
  });

  it.effect("a turn that waits for an answer takes nothing", () => {
    const t1 = Thread.ref("all-busy");
    return Story.make({ name: "queue-send-all-busy" })(
      Story.runningTurn(t1, "long work"),
      Story.emit(Provider.approvalRequest(t1, { id: "approval" })),
      Story.when(Thread.queue(t1, "person 1")),
      Story.sendAll(t1, (result) =>
        assert.deepEqual(result, { sent: 0, left: 1, started: false, stoppedBy: "turn_busy" }),
      ),
      waits(t1, "person 1"),
    );
  });
});

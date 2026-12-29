import { assert, describe, it } from "@effect/vitest";
import {
  type OrchestrationV2Notification,
  type OrchestrationV2ThreadProjection,
  ProviderInstanceId,
  ScheduledTaskId,
  type ThreadId,
} from "@deva/contracts";

import type { Steps } from "../testkit/story/Step.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const story = Story.make({ name: "shared-queued-turn", continueThreadsAfterServerUpdate: true });
// The event bus marks its messages only by their envelope.
const busEvent = {
  envelope: { origin: "system_event", eventType: "thread.run_completed" },
} as const;
const notification: OrchestrationV2Notification = {
  source: { kind: "system" },
  outcome: "completed",
  summary: "A child thread finished",
};
const fromAgent = {
  createdBy: "agent",
  creationSource: "mcp",
  explicitQueue: true,
  senderThreadId: Thread.ref("shared-sender"),
} as const;
const fromServer = { createdBy: "agent", creationSource: "server" } as const;

// The queue orders events and other messages by their arrival, so each one needs its own time.
const queueAgent = (thread: ThreadId, text: string) => [
  Story.advance("1 second"),
  Story.when(Thread.queue(thread, text, fromAgent)),
];
const queueEvent = (thread: ThreadId, text: string) => [
  Story.advance("1 second"),
  Story.when(Thread.queue(thread, text, { ...fromServer, ...busEvent })),
];

/** One turn starts, and its prompt holds these messages in this order. */
const startsWith = (thread: ThreadId, ...texts: ReadonlyArray<string>) =>
  Story.turnStarts(thread, texts.join("\n\n"));
const failsToStart = (thread: ThreadId): Steps => [
  Story.call(Provider.startTurn, { threadId: thread }),
  Story.fail(Provider.startTurn, Provider.startError("the provider is not reachable")),
];

/** The message texts of each run that started, the opening message first. */
const turnsOf = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs
    .filter((run) => run.startedAt !== null)
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .map((run) =>
      projection.messages
        .filter((message) => message.role === "user" && message.runId === run.id)
        .map((message) => ({
          text: message.text,
          at: projection.turnItems.findIndex((item) => item.id.includes(message.id)),
        }))
        .toSorted((left, right) => left.at - right.at)
        .map(({ text }) => text),
    );
const waitingTexts = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs
    .filter((run) => run.status === "queued")
    .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal))
    .map((run) => [
      projection.messages.find((message) => message.id === run.userMessageId)?.text,
      run.queueHeld === true,
    ]);

describe("Spec: waiting messages share one turn (#485)", () => {
  it.effect("one turn takes the events and agent messages that waited, in their order", () => {
    const t1 = Thread.ref("shared-all");
    const texts = ["event 1", "agent 1", "event 2", "agent 2", "event 3"];
    return story(
      Story.runningTurn(t1, "long work"),
      ...texts.map((text) => (text.startsWith("event") ? queueEvent : queueAgent)(t1, text)),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, ...texts),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, [
        "completed",
        "completed",
        "cancelled",
        "cancelled",
        "cancelled",
        "cancelled",
      ]),
      Story.projection(t1, (p) => {
        assert.deepEqual(turnsOf(p), [["long work"], texts]);
        // Each message keeps its sender, and the timeline shows it as read.
        assert.lengthOf(
          p.messages.filter((message) => message.senderThreadId === fromAgent.senderThreadId),
          2,
        );
        assert.isTrue(
          p.turnItems.every((item) => item.type !== "user_message" || item.status === "completed"),
        );
      }),
    );
  });

  it.effect("a message of a person ends the join and gets its own turn", () => {
    const t1 = Thread.ref("shared-person");
    return story(
      Story.runningTurn(t1, "long work"),
      queueAgent(t1, "agent 1"),
      queueAgent(t1, "agent 2"),
      Story.when(Thread.queue(t1, "from a person")),
      queueAgent(t1, "agent 3"),
      queueAgent(t1, "agent 4"),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "agent 1", "agent 2"),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "from a person"),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "agent 3", "agent 4"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("30 waiting messages take two turns", () => {
    const t1 = Thread.ref("shared-many");
    const texts = Array.from({ length: 30 }, (_, index) => `message ${index + 1}.`);
    return story(
      Story.runningTurn(t1, "long work"),
      ...texts.map((text) => queueAgent(t1, text)),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, ...texts.slice(0, 25)),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, ...texts.slice(25)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.projection(t1, (p) => assert.deepEqual(turnsOf(p).slice(1).flat(), texts)),
    );
  });

  it.effect("one turn takes at most what the history of a later prompt can hold", () => {
    const t1 = Thread.ref("shared-size");
    // Each letter needs three bytes, so two texts fit and three do not.
    const texts = ["\u4e00", "\u4e8c", "\u4e09"].map((letter) => letter.repeat(4_900));
    return story(
      Story.runningTurn(t1, "long work"),
      ...texts.map((text) => queueAgent(t1, text)),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, ...texts.slice(0, 2)),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, texts[2]!),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("a scheduled message joins, also on a provider that cannot steer", () => {
    const t1 = Thread.ref("shared-schedule");
    return Story.make({
      name: "shared-no-steer",
      providers: { codex: { capabilities: { turns: { supportsActiveSteering: false } } } },
    })(
      Story.runningTurn(t1, "long work"),
      queueAgent(t1, "agent 1"),
      Story.when(
        // A schedule that a person made carries the name of that person, and it is still no person.
        Thread.queue(t1, "scheduled", {
          createdBy: "user",
          scheduledTaskId: ScheduledTaskId.make("task-shared"),
        }),
      ),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "agent 1", "scheduled"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  // These rules hold on main too. They guard the kinds that must keep their own turn.
  it.effect.each([
    { kind: "a command", text: "/review main", options: fromAgent },
    { kind: "a skill", text: "Run $deploy now", options: fromAgent },
    { kind: "a fresh context", text: "fresh", options: { ...fromAgent, freshContext: true } },
    {
      kind: "an output form",
      text: "form",
      options: { ...fromAgent, outputSchema: { type: "object" } },
    },
    {
      kind: "another model",
      text: "model",
      options: {
        ...fromAgent,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "other-model" },
      },
    },
    {
      kind: "a pull request wake or a question of a delegated task",
      text: "notification text",
      options: { ...fromServer, notification },
    },
    { kind: "a card answer", text: "server text", options: fromServer },
    {
      kind: "the needs-you gate",
      text: "gate text",
      options: {
        ...fromServer,
        envelope: { origin: "system_event", eventType: "needs_you_gate" } as const,
      },
    },
    {
      kind: "a broadcast",
      text: "broadcast",
      options: {
        ...fromAgent,
        envelope: { origin: "inter_thread", relation: "parent_broadcast" } as const,
      },
    },
  ])("$kind keeps its own turn, and the queue keeps its order", ({ kind, text, options }) => {
    const t1 = Thread.ref(`shared-alone-${kind.replaceAll(" ", "-")}`);
    return story(
      Story.runningTurn(t1, "long work"),
      queueAgent(t1, "agent 1"),
      Story.advance("1 second"),
      Story.when(Thread.queue(t1, text, options)),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "agent 1"),
      Story.projection(t1, (p) => assert.deepEqual(waitingTexts(p), [[text, false]])),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed", "completed"]),
    );
  });

  it.effect("a waiting message that a person starts opens the turn, and the others join it", () => {
    const t1 = Thread.ref("shared-picked");
    return story(
      Story.runningTurn(t1, "long work"),
      queueAgent(t1, "agent 1"),
      queueAgent(t1, "agent 2"),
      Story.when(Thread.queue(t1, "from a person")),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      Story.when(Thread.startQueued(t1, 1)),
      startsWith(t1, "agent 2", "agent 1"),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "from a person"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("steers that come back keep their order before a waiting message", () => {
    const t1 = Thread.ref("shared-steers-return");
    const steer = (text: string, options: Parameters<typeof Thread.steer>[2]) => [
      Story.advance("1 second"),
      Story.when(Thread.steer(t1, text, options)),
      Story.call(Provider.steerTurn, { threadId: t1, text }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(t1, { status: "pending" })),
    ];
    return story(
      Story.runningTurn(t1, "long work"),
      steer("agent steer", fromAgent),
      steer("steer of a person", {}),
      queueAgent(t1, "agent 1"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, /agent steer$/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, /steer of a person$/),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "agent 1"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("a message that only looks like a command keeps its own turn", () => {
    const t1 = Thread.ref("shared-command-look");
    return story(
      Story.runningTurn(t1, "long work"),
      queueAgent(t1, "/.env changed"),
      queueAgent(t1, "Check the configuration"),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "/.env changed"),
      Story.emit(Provider.turnCompleted(t1)),
      startsWith(t1, "Check the configuration"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  // From here on: each state in which the provider can lack the input. All messages of a turn are
  // one input. LostInput.story.ts has the same states for a turn with one message.
  const texts = ["event 1", "agent 2"];
  const queued = (thread: ThreadId, texts: ReadonlyArray<string>) => [
    ...Story.runningTurn(thread, "long work"),
    ...texts.flatMap((text) => (text.startsWith("event") ? queueEvent : queueAgent)(thread, text)),
    Story.emit(Provider.turnCompleted(thread)),
  ];
  /** The next message of a person brings the lost input one time, and the message after it does not. */
  const nextBrings = (thread: ThreadId, texts: ReadonlyArray<string>) => [
    Story.when(Thread.send(thread, "next")),
    ...Story.turnStarts(
      thread,
      new RegExp(
        `^${texts.map((text) => String.raw`(?!(?:[\s\S]*${text}){2})`).join("")}${texts.map((text) => String.raw`[\s\S]*${text}`).join("")}[\\s\\S]*next$`,
      ),
    ),
    Story.emit(Provider.turnCompleted(thread)),
    ...nextLacks(thread, texts, "last"),
  ];
  const nextLacks = (thread: ThreadId, texts: ReadonlyArray<string>, next = "next") => [
    Story.when(Thread.send(thread, next)),
    ...Story.turnStarts(
      thread,
      new RegExp(`^${texts.map((text) => `(?![\\s\\S]*${text})`).join("")}[\\s\\S]*${next}$`),
    ),
    Story.emit(Provider.turnCompleted(thread)),
  ];
  const withoutContinue = Story.make({
    name: "shared-no-continue",
    continueThreadsAfterServerUpdate: false,
  });
  const crash = Story.reconcile("startup", { abortInFlightCalls: true });

  it.effect("a cut shared turn stays visible and reaches another provider once", () => {
    const t1 = Thread.ref("shared-cut-switch");
    const input = ["agent 1", "agent 2", "agent 3"];
    return Story.make({
      name: "shared-cut-switch",
      continueThreadsAfterServerUpdate: false,
      defaultModel: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
    })(
      ...queued(t1, input),
      Story.call(Provider.startTurn, { threadId: t1 }),
      crash,
      Story.projection(t1, (p) => {
        const visible = new Set(p.visibleTurnItems.map((row) => row.sourceItemId));
        assert.deepEqual(
          p.turnItems.flatMap((item) =>
            item.type === "user_message" && visible.has(item.id) && input.includes(item.text)
              ? [item.text]
              : [],
          ),
          input,
        );
      }),
      Story.when(
        Thread.send(t1, "next", {
          modelSelection: {
            instanceId: ProviderInstanceId.make("claude"),
            model: "claude-sonnet-4-6",
          },
        }),
      ),
      ...nextBrings(t1, input).slice(1),
    );
  });

  it.effect("a server restart before the start sends the same prompt again", () => {
    const t1 = Thread.ref("input-resend");
    const prompt = texts.join("\n\n");
    return story(
      ...queued(t1, texts),
      Story.call(Provider.startTurn, { threadId: t1, text: prompt }),
      crash,
      Story.turnStarts(t1, prompt),
      Story.emit(Provider.turnCompleted(t1)),
      ...nextLacks(t1, texts),
    );
  });

  it.effect(
    "a server restart that sends nothing again leaves the input to the next message",
    () => {
      const t1 = Thread.ref("input-no-resend");
      return withoutContinue(
        ...queued(t1, texts),
        Story.call(Provider.startTurn, { threadId: t1 }),
        crash,
        ...nextBrings(t1, texts),
      );
    },
  );

  it.effect("a person's restart after a dropped prompt carries the input", () => {
    const t1 = Thread.ref("input-dropped-restart");
    return story(
      ...queued(t1, texts),
      Story.turnStarts(t1),
      Story.when(Thread.restart(t1, "replacement")),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1, { promptDropped: true })),
      startsWith(t1, ...texts, "User message:\nreplacement"),
      Story.emit(Provider.turnCompleted(t1)),
      ...nextLacks(t1, texts),
    );
  });

  it.effect.each([
    { prompt: "dropped", ending: { promptDropped: true }, texts: ["event 1", "agent 2"] },
    { prompt: "kept", ending: {}, texts: [] },
  ] as const)(
    "a server restart right after a person's restart keeps the new message, first prompt $prompt",
    ({ prompt, ending, texts }) => {
      const t1 = Thread.ref(`input-cut-restart-${prompt}`);
      return withoutContinue(
        ...queued(t1, ["event 1", "agent 2"]),
        Story.turnStarts(t1),
        Story.when(Thread.restart(t1, "replacement")),
        Story.call(Provider.interruptTurn, { threadId: t1 }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(t1, ending)),
        Story.call(Provider.startTurn, { threadId: t1 }),
        crash,
        ...nextBrings(t1, [...texts, "replacement"]),
      );
    },
  );

  it.effect.each(["dropped", "kept"] as const)(
    "a command restart leaves only the missing input for the next turn, first prompt %s",
    (first) => {
      const t1 = Thread.ref("command-restart-" + first);
      return story(
        ...queued(t1, texts),
        Story.turnStarts(t1),
        Story.when(Thread.restart(t1, "/review main")),
        ...cuts(t1, first),
        Story.turnStarts(t1, /^\/review main$/),
        Story.emit(Provider.turnCompleted(t1)),
        ...(first === "dropped" ? nextBrings(t1, texts) : nextLacks(t1, texts)),
      );
    },
  );

  const cuts = (thread: ThreadId, prompt: "kept" | "dropped") => [
    Story.call(Provider.interruptTurn, { threadId: thread }),
    Story.succeed(Provider.interruptTurn),
    Story.emit(
      Provider.turnInterrupted(thread, prompt === "dropped" ? { promptDropped: true } : {}),
    ),
  ];
  const steers = (thread: ThreadId, status: "pending" | "completed") => [
    Story.when(Thread.steer(thread, "steer")),
    Story.call(Provider.steerTurn, { threadId: thread }),
    Story.succeed(Provider.steerTurn),
    Story.emit(Provider.steerUpdated(thread, { status: "pending" })),
    ...(status === "pending" ? [] : [Story.emit(Provider.steerUpdated(thread, { status }))]),
  ];

  it.effect.each([
    { first: "kept", carried: [] },
    { first: "dropped", carried: texts },
  ] as const)(
    "a second restart carries what the provider dropped, first prompt $first",
    ({ first, carried }) => {
      const t1 = Thread.ref(`input-two-restarts-${first}`);
      return story(
        ...queued(t1, texts),
        Story.turnStarts(t1),
        Story.when(Thread.restart(t1, "second")),
        ...cuts(t1, first),
        Story.turnStarts(t1),
        Story.when(Thread.restart(t1, "third")),
        ...cuts(t1, "dropped"),
        Story.turnStarts(
          t1,
          new RegExp(
            String.raw`^${[...carried, "(?:User message:\n)?second", "third"].join(String.raw`\n\n`)}$`,
          ),
        ),
      );
    },
  );

  it.effect("a restart keeps the order of the input and a steer that waits", () => {
    const t1 = Thread.ref("input-order");
    return story(
      ...queued(t1, texts),
      Story.turnStarts(t1),
      ...steers(t1, "pending"),
      Story.when(Thread.restart(t1, "second")),
      ...cuts(t1, "dropped"),
      startsWith(t1, ...texts, "User message:\nsteer", "second"),
    );
  });

  it.effect("a cut restart does not repeat what the provider has", () => {
    const t1 = Thread.ref("input-cut-kept");
    return story(
      ...queued(t1, texts),
      Story.turnStarts(t1),
      ...steers(t1, "completed"),
      Story.when(Thread.restart(t1, "replacement")),
      ...cuts(t1, "kept"),
      Story.call(Provider.startTurn, { threadId: t1 }),
      crash,
      Story.when(Thread.send(t1, "next")),
      Story.turnStarts(
        t1,
        /^(?![\s\S]*event 1)(?![\s\S]*agent 2)(?![\s\S]*steer)[\s\S]*replacement[\s\S]*next$/,
      ),
    );
  });

  it.effect("a person's restart does not repeat an input that the provider has", () => {
    const t1 = Thread.ref("input-kept-restart");
    return story(
      ...queued(t1, ["agent 1", "agent 2"]),
      Story.turnStarts(t1),
      Story.when(Thread.restart(t1, "replacement")),
      Story.turnInterrupts(t1),
      startsWith(t1, "replacement"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("a person's restart with another provider gets the input one time", () => {
    const t1 = Thread.ref("input-other-provider");
    const claude = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };
    const [replaced, brings] = nextBrings(t1, ["agent 1", "agent 2"]);
    assert.isDefined(replaced);
    return Story.make({
      name: "shared-other-provider",
      providers: { codex: {}, claude: { driver: "claudeAgent" } },
    })(
      ...queued(t1, ["agent 1", "agent 2"]),
      Story.turnStarts(t1),
      Story.when(Thread.restart(t1, "next", { modelSelection: claude })),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1, { promptDropped: true })),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
      brings!,
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("a restart that goes back to the first provider gets the input one time", () => {
    const t1 = Thread.ref("input-there-and-back");
    const model = (name: string) => ({
      instanceId: ProviderInstanceId.make(name),
      model: name === "codex" ? "gpt-5.4" : "claude-sonnet-4-6",
    });
    const drops = [
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnInterrupted(t1, { promptDropped: true })),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
    ];
    return Story.make({
      name: "shared-there-and-back",
      defaultModel: model("codex"),
      providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
    })(
      ...queued(t1, ["agent 1", "agent 2"]),
      Story.turnStarts(t1),
      Story.when(Thread.restart(t1, "second", { modelSelection: model("claude") })),
      ...drops,
      Story.turnStarts(t1),
      Story.when(Thread.restart(t1, "next", { modelSelection: model("codex") })),
      ...drops,
      ...nextBrings(t1, ["agent 1", "agent 2", "second"]).slice(1),
    );
  });

  it.effect.each([
    { end: "a failed start", steps: failsToStart },
    {
      end: "a Stop before the provider took the prompt",
      steps: (thread: ThreadId) => [
        Story.call(Provider.startTurn, { threadId: thread }),
        Story.when(Thread.stop(thread)),
      ],
    },
    {
      end: "a prompt that the provider dropped at a Stop",
      steps: (thread: ThreadId) => [
        Story.turnStarts(thread),
        Story.when(Thread.stop(thread)),
        Story.call(Provider.interruptTurn, { threadId: thread }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(thread, { promptDropped: true })),
      ],
    },
  ])("after $end, the next message brings the whole input one time", ({ end, steps }) => {
    const t1 = Thread.ref(`input-${end.replaceAll(" ", "-")}`);
    const texts = ["event 1", "agent 1", "agent 2"];
    return story(
      ...queued(t1, texts),
      ...[steps(t1)].flat(2),
      // Nothing goes back to the queue.
      Story.projection(t1, (p) => assert.deepEqual(waitingTexts(p), [])),
      ...nextBrings(t1, texts),
    );
  });

  it.effect.each([
    { kind: "of three-byte letters", count: 2, filler: "\u4e00".repeat(4_900) },
    // The history marks each of these words, which more than doubles them.
    { kind: "of slash words on lines", count: 2, filler: "/x\n".repeat(2_100) },
    { kind: "of 25 messages", count: 25, filler: "word ".repeat(230) },
  ])("the largest shared turn $kind comes back in full", ({ kind, count, filler }) => {
    const t1 = Thread.ref(`input-large-${kind.replaceAll(" ", "-")}`);
    const names = Array.from({ length: count }, (_, index) => `agent-${index + 10}`);
    const texts = names.map((name) => `agent ${filler}end of ${name}`);
    return story(
      ...queued(t1, texts),
      Story.call(Provider.startTurn, { threadId: t1, text: texts.join("\n\n") }),
      Story.fail(Provider.startTurn, Provider.startError("the provider is not reachable")),
      ...nextBrings(
        t1,
        names.map((name) => `end of ${name}`),
      ),
    );
  });

  it.effect("a command after a lost input leaves the input to the message after it", () => {
    const t1 = Thread.ref("input-then-command");
    return withoutContinue(
      ...queued(t1, ["event 1", "agent 2"]),
      Story.call(Provider.startTurn, { threadId: t1 }),
      crash,
      Story.when(Thread.send(t1, "/review main")),
      Story.turnStarts(t1, "/review main"),
      Story.emit(Provider.turnCompleted(t1)),
      ...nextBrings(t1, ["event 1", "agent 2"]),
    );
  });

  it.effect("a Stop of a turn that the provider has repeats nothing", () => {
    const t1 = Thread.ref("input-kept-stop");
    return story(
      ...queued(t1, ["agent 1", "agent 2"]),
      Story.turnStarts(t1),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      ...nextLacks(t1, ["agent 1", "agent 2"]),
    );
  });

  it.effect.each(["before", "during", "after"] as const)(
    "a restart %s the shared start gives the agent each message one time",
    (moment) => {
      const t1 = Thread.ref(`shared-restart-${moment}`);
      const prompt = "agent 1\n\nagent 2\n\nevent 1";
      const restart = Story.reconcile("startup", { abortInFlightCalls: true });
      return story(
        Story.runningTurn(t1, "long work"),
        queueAgent(t1, "agent 1"),
        queueAgent(t1, "agent 2"),
        queueEvent(t1, "event 1"),
        ...(moment === "before"
          ? [
              restart,
              Story.turnStarts(t1),
              Story.emit(Provider.turnCompleted(t1)),
              Story.turnStarts(t1, prompt),
            ]
          : moment === "during"
            ? [
                Story.emit(Provider.turnCompleted(t1)),
                Story.call(Provider.startTurn, { threadId: t1, text: prompt }),
                // Nobody knows if the provider took it, so the server sends the same prompt again.
                restart,
                Story.turnStarts(t1, prompt),
              ]
            : [
                Story.emit(Provider.turnCompleted(t1)),
                Story.turnStarts(t1, prompt),
                restart,
                Story.turnStarts(t1, /^Continue where you left off/),
              ]),
        Story.emit(Provider.turnCompleted(t1)),
        Story.projection(t1, (p) => {
          assert.deepEqual(waitingTexts(p), []);
          const texts = turnsOf(p).flat();
          for (const text of ["agent 1", "agent 2", "event 1"])
            assert.lengthOf(
              texts.filter((candidate) => candidate === text),
              1,
            );
        }),
      );
    },
  );

  it.effect("the agent reads how long each message waited, from 10 minutes", () => {
    const t1 = Thread.ref("shared-age");
    const head = String.raw`<deva_envelope[^>]*>\n[^<]*?`;
    const part = (waited: string, text: string) =>
      String.raw`${head}human_presence: [^\n]*\n${waited}</deva_envelope>\n<deva_body[^>]*>\n${text}\n</deva_body>`;
    const prompt = (...parts: ReadonlyArray<string>) =>
      new RegExp(`^${parts.join(String.raw`\n\n`)}$`);
    return story(
      Story.runningTurn(t1, "long work"),
      queueAgent(t1, "agent 1"),
      Story.advance("2 hours"),
      queueAgent(t1, "agent 2"),
      Story.advance("14 minutes"),
      queueAgent(t1, "agent 3"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.call(Provider.startTurn, {
        threadId: t1,
        promptText: prompt(
          part(String.raw`waited: 2 h 14 min\n`, "agent 1"),
          part(String.raw`waited: 14 min\n`, "agent 2"),
          part("", "agent 3"),
        ),
      }),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(t1)),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });
});

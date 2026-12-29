import { describe, it } from "@effect/vitest";
import { ProviderInstanceId, type ThreadId } from "@deva/contracts";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const model = (name: "codex" | "claude") => ({
  instanceId: ProviderInstanceId.make(name),
  model: name === "codex" ? "gpt-5.4" : "claude-sonnet-4-6",
});
const story = Story.make({
  name: "lost-input",
  continueThreadsAfterServerUpdate: true,
  defaultModel: model("codex"),
  providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
});
const withoutContinue = Story.make({
  name: "lost-input-no-continue",
  continueThreadsAfterServerUpdate: false,
  defaultModel: model("codex"),
  providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
});

const senders = {
  "bus event": {
    createdBy: "agent",
    creationSource: "server",
    envelope: { origin: "system_event", eventType: "thread.run_completed" },
  },
  "agent message": {
    createdBy: "agent",
    creationSource: "mcp",
    senderThreadId: Thread.ref("lost-input-sender"),
  },
} as const;
const kinds = [{ kind: "bus event" }, { kind: "agent message" }] as const;

const crash = Story.reconcile("startup", { abortInFlightCalls: true });
/** The server asks the provider to start a turn with this message. */
const opens = (thread: ThreadId, kind: keyof typeof senders = "agent message") => [
  Story.when(Thread.create(thread)),
  Story.when(Thread.queue(thread, "the input", senders[kind])),
  Story.call(Provider.startTurn, { threadId: thread, text: "the input" }),
];
const accepted = (thread: ThreadId) => [
  Story.succeed(Provider.startTurn),
  Story.emit(Provider.turnRunning(thread)),
];
const interrupted = (thread: ThreadId, prompt: "kept" | "dropped") => [
  Story.call(Provider.interruptTurn, { threadId: thread }),
  Story.succeed(Provider.interruptTurn),
  Story.emit(Provider.turnInterrupted(thread, prompt === "dropped" ? { promptDropped: true } : {})),
];
/** A prompt that has these texts in this order, and each lost text one time. The last one ends it. */
const prompt = (...texts: ReadonlyArray<string>) => {
  const once = texts.slice(0, -1).map((text) => String.raw`(?!(?:[\s\S]*${text}){2})`);
  return new RegExp(String.raw`^${once.join("")}[\s\S]*${texts.join(String.raw`[\s\S]*`)}$`);
};
const without = (texts: ReadonlyArray<string>, last: string) =>
  new RegExp(
    String.raw`^${texts.map((text) => String.raw`(?![\s\S]*${text})`).join("")}[\s\S]*${last}$`,
  );
const answered = (thread: ThreadId, text: RegExp) => [
  ...Story.turnStarts(thread, text),
  Story.emit(Provider.turnCompleted(thread)),
];
/** The next message brings the lost texts one time, and the message after it does not. */
const nextBrings = (thread: ThreadId, ...lost: ReadonlyArray<string>) => [
  Story.when(Thread.send(thread, "next")),
  ...answered(thread, prompt(...lost, "next")),
  Story.when(Thread.send(thread, "last")),
  ...answered(thread, without(lost, "last")),
];

describe("Regressions: an input that the provider did not get (#500)", () => {
  it.effect.each(kinds)(
    "a server restart before the start sends the same prompt again, $kind",
    ({ kind }) => {
      const t1 = Thread.ref(`lost-resend-${kind.replace(" ", "-")}`);
      return story(
        ...opens(t1, kind),
        crash,
        ...answered(t1, /^the input$/),
        Story.when(Thread.send(t1, "next")),
        ...answered(t1, without(["the input"], "next")),
      );
    },
  );

  it.effect.each(kinds)(
    "a server restart that sends nothing again leaves the input to the next message, $kind",
    ({ kind }) => {
      const t1 = Thread.ref(`lost-no-resend-${kind.replace(" ", "-")}`);
      return withoutContinue(...opens(t1, kind), crash, ...nextBrings(t1, "the input"));
    },
  );

  it.effect.each(["send", "queue"] as const)(
    "a provider switch after a cut takes the opener once (%s)",
    (mode) => {
      const t1 = Thread.ref("lost-switch-" + mode);
      return withoutContinue(
        ...opens(t1),
        crash,
        Story.when(Thread[mode](t1, "next", { modelSelection: model("claude") })),
        ...answered(t1, prompt("the input", "next")),
        Story.when(Thread.send(t1, "last")),
        ...answered(t1, without(["the input"], "last")),
      );
    },
  );

  it.effect("a switch back after a cut restart skips the prompt the first provider kept", () => {
    const t1 = Thread.ref("lost-switch-back");
    return withoutContinue(
      Story.runningTurn(t1, "initial"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.send(t1, "original task")),
      ...Story.turnStarts(t1),
      Story.when(Thread.restart(t1, "replacement task")),
      ...interrupted(t1, "kept"),
      Story.call(Provider.startTurn, { threadId: t1 }),
      crash,
      Story.when(Thread.send(t1, "other task", { modelSelection: model("claude") })),
      ...answered(t1, prompt("original task", "replacement task", "other task")),
      Story.when(Thread.send(t1, "back", { modelSelection: model("codex") })),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
      ...answered(
        t1,
        /^(?![\s\S]*original task)(?!(?:[\s\S]*replacement task){2})[\s\S]*replacement task[\s\S]*other task[\s\S]*back$/,
      ),
    );
  });

  it.effect("an accepted command inside a legacy run does not cover dropped input", () => {
    const t1 = Thread.ref("lost-command-legacy");
    // Without queue support a restart uses another attempt of the same run, as older servers did.
    return Story.make({
      name: "lost-legacy",
      continueThreadsAfterServerUpdate: false,
      providers: { codex: { capabilities: { turns: { supportsQueuedMessages: false } } } },
    })(
      Story.runningTurn(t1, "original task"),
      Story.when(Thread.restart(t1, "/review main")),
      ...interrupted(t1, "dropped"),
      ...Story.turnStarts(t1, /^\/review main$/),
      Story.when(Thread.restart(t1, "third task")),
      ...interrupted(t1, "kept"),
      Story.call(Provider.startTurn, { threadId: t1 }),
      crash,
      ...nextBrings(t1, "original task", "third task"),
    );
  });

  it.effect("a command after a dropped replacement leaves the kept input out", () => {
    const t1 = Thread.ref("lost-command-after-restart");
    return story(
      ...opens(t1),
      ...accepted(t1),
      Story.when(Thread.restart(t1, "second")),
      ...interrupted(t1, "kept"),
      ...Story.turnStarts(t1, /^second$/),
      Story.when(Thread.restart(t1, "/review main")),
      ...interrupted(t1, "dropped"),
      ...answered(t1, /^\/review main$/),
      Story.when(Thread.send(t1, "next")),
      ...answered(t1, without(["the input"], String.raw`second[\s\S]*next`)),
    );
  });

  it.effect("a command after a lost input leaves the input to the message after it", () => {
    const t1 = Thread.ref("lost-then-command");
    return withoutContinue(
      ...opens(t1),
      crash,
      Story.when(Thread.send(t1, "/review main")),
      ...answered(t1, /^\/review main$/),
      ...nextBrings(t1, "the input"),
    );
  });

  it.effect("a person's restart after a dropped prompt carries the input", () => {
    const t1 = Thread.ref("lost-dropped-restart");
    return story(
      ...opens(t1),
      ...accepted(t1),
      Story.when(Thread.restart(t1, "replacement")),
      ...interrupted(t1, "dropped"),
      ...answered(t1, prompt("the input", "replacement")),
      Story.when(Thread.send(t1, "next")),
      ...answered(t1, without(["the input"], "next")),
    );
  });

  it.effect.each([
    { first: "kept", expected: /^second\n\n(?:User message:\n)?third$/ },
    { first: "dropped", expected: prompt("the input", "second", "third") },
  ] as const)(
    "a second restart carries what the provider dropped, first prompt $first",
    ({ first, expected }) => {
      const t1 = Thread.ref(`lost-two-restarts-${first}`);
      return story(
        ...opens(t1),
        ...accepted(t1),
        Story.when(Thread.restart(t1, "second")),
        ...interrupted(t1, first),
        ...Story.turnStarts(t1),
        Story.when(Thread.restart(t1, "third")),
        ...interrupted(t1, "dropped"),
        ...answered(t1, expected),
      );
    },
  );

  it.effect("a second restart keeps the order of a waiting steer and a dropped message", () => {
    const t1 = Thread.ref("lost-order");
    return story(
      ...opens(t1),
      ...accepted(t1),
      Story.when(Thread.steer(t1, "steer")),
      Story.call(Provider.steerTurn, { threadId: t1 }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(t1, { status: "pending" })),
      Story.when(Thread.restart(t1, "second")),
      ...interrupted(t1, "kept"),
      ...Story.turnStarts(t1, /^steer\n\nsecond$/),
      Story.when(Thread.restart(t1, "third")),
      ...interrupted(t1, "dropped"),
      ...Story.turnStarts(t1, /^steer\n\nsecond\n\nthird$/),
    );
  });

  it.effect("a restart gives Codex the full first message of a thread again", () => {
    const t1 = Thread.ref("lost-long-task");
    const task = `TASK ${"part of the task ".repeat(80)}END`;
    return Story.make({
      name: "lost-input-references",
      providers: { codex: { prefersMessageReferences: true } },
    })(
      Story.when(Thread.create(t1)),
      Story.when(Thread.queue(t1, task, senders["agent message"])),
      ...Story.turnStarts(t1, task),
      Story.when(Thread.restart(t1, "replacement")),
      ...interrupted(t1, "dropped"),
      ...answered(t1, prompt("TASK part", "END", "replacement")),
    );
  });

  it.effect("a restart that goes back to the first provider gets the input one time", () => {
    const t1 = Thread.ref("lost-there-and-back");
    const switches = (text: string, name: "codex" | "claude") => [
      Story.when(Thread.restart(t1, text, { modelSelection: model(name) })),
      ...interrupted(t1, "dropped"),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
    ];
    return story(
      ...opens(t1),
      ...accepted(t1),
      ...switches("second", "claude"),
      ...Story.turnStarts(t1, prompt("the input", "second")),
      ...switches("third", "codex"),
      ...answered(t1, prompt("the input", "second", "third")),
    );
  });

  it.effect.each([
    { first: "dropped", texts: ["the input", "replacement"] },
    { first: "kept", texts: ["replacement"] },
  ] as const)(
    "a server restart right after a person's restart keeps the new message, first prompt $first",
    ({ first, texts }) => {
      const t1 = Thread.ref(`lost-cut-restart-${first}`);
      return withoutContinue(
        ...opens(t1),
        ...accepted(t1),
        Story.when(Thread.restart(t1, "replacement")),
        ...interrupted(t1, first),
        Story.call(Provider.startTurn, { threadId: t1 }),
        crash,
        ...nextBrings(t1, ...texts),
      );
    },
  );

  it.effect("a person's restart of an automatic continuation keeps the new message too", () => {
    const t1 = Thread.ref("lost-cut-continuation");
    return story(
      ...opens(t1),
      ...accepted(t1),
      Story.reconcile("startup"),
      ...Story.turnStarts(t1, /^Continue where you left off/),
      Story.when(Thread.restart(t1, "replacement")),
      ...interrupted(t1, "kept"),
      Story.call(Provider.startTurn, { threadId: t1 }),
      // The server knows each of its restarts by the time.
      Story.advance("5 seconds"),
      crash,
      ...nextBrings(t1, "replacement"),
    );
  });

  it.effect.each([{ turn: "message" }, { turn: "continuation" }] as const)(
    "a cut restart of a $turn does not repeat what the provider has",
    ({ turn }) => {
      const t1 = Thread.ref(`lost-cut-kept-${turn}`);
      return story(
        ...opens(t1),
        ...accepted(t1),
        ...(turn === "message"
          ? []
          : [
              Story.reconcile("startup"),
              ...Story.turnStarts(t1, /^Continue where you left off/),
              Story.advance("5 seconds"),
            ]),
        Story.when(Thread.steer(t1, "steer")),
        Story.call(Provider.steerTurn, { threadId: t1 }),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.steerUpdated(t1, { status: "pending" })),
        Story.emit(Provider.steerUpdated(t1, { status: "completed" })),
        Story.when(Thread.restart(t1, "replacement")),
        ...interrupted(t1, "kept"),
        Story.call(Provider.startTurn, { threadId: t1, text: "replacement" }),
        crash,
        Story.when(Thread.send(t1, "next")),
        ...answered(t1, without(["steer", "the input"], String.raw`replacement[\s\S]*next`)),
      );
    },
  );

  // These rules hold on main too.
  it.effect("a person's restart does not repeat an input that the provider has", () => {
    const t1 = Thread.ref("lost-kept-restart");
    return story(
      ...opens(t1),
      ...accepted(t1),
      Story.when(Thread.restart(t1, "replacement")),
      ...interrupted(t1, "kept"),
      ...answered(t1, /^replacement$/),
    );
  });

  it.effect("a message that a person removed from the queue stays out of the next prompt", () => {
    const t1 = Thread.ref("lost-cancel");
    return story(
      ...opens(t1),
      ...accepted(t1),
      Story.when(Thread.queue(t1, "removed", senders["bus event"])),
      Story.when(Thread.cancelQueued(t1, 0)),
      // A steer that the provider declines waits in the queue with the item that it has.
      Story.when(Thread.steer(t1, "removed")),
      Story.call(Provider.steerTurn, { threadId: t1 }),
      Story.fail(Provider.steerTurn, Provider.steerDeclined()),
      Story.when(Thread.cancelQueued(t1, 0)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.when(Thread.send(t1, "next")),
      ...answered(t1, without(["removed"], "next")),
      Story.when(Thread.send(t1, "switch", { modelSelection: model("claude") })),
      Story.call(Provider.unloadThread, { threadId: t1 }),
      Story.succeed(Provider.unloadThread),
      ...answered(t1, without(["removed"], "switch")),
    );
  });
});

import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, ScheduledTaskId, ThreadId } from "@deva/contracts";
import * as Effect from "effect/Effect";

import { ClaudeBackgroundWorkBlocksQueryReplacementError } from "../src/orchestration-v2/Adapters/ClaudeAdapter.ts";
import { Provider, Story, type StoryOptions, type Steps, Thread } from "../testkit/story/Story.ts";

const model = { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4-6" };
const buildTask = { taskId: "build", kind: "command" as const, description: "Build" };

/** A thread whose idle provider process runs one background command until `end` clears it. */
const holdStory = (name: string, options: Pick<StoryOptions, "wrapProjectionStore"> = {}) => {
  const work = { running: true };
  const story = Story.make({
    name,
    ...options,
    defaultModel: model,
    providers: {
      claude: {
        driver: "claudeAgent",
        backgroundWorkBlocksReplacement: Effect.sync(() => work.running),
      },
    },
  });
  const t1 = Thread.ref(name);
  const { startTurn } = Provider;
  const refuses = (text: string): ReadonlyArray<Steps> => [
    Story.call(startTurn, { threadId: t1, text }),
    Story.fail(
      startTurn,
      Provider.startError(new ClaudeBackgroundWorkBlocksQueryReplacementError()),
    ),
  ];
  return {
    story,
    t1,
    refuses,
    begin: [
      ...Story.runningTurn(t1, "active"),
      Story.emit(Provider.backgroundTasks(t1, [buildTask])),
      Story.emit(Provider.turnCompleted(t1)),
    ],
    /** The command ends without a wake, so only the roster event reports it. */
    end: [
      Story.projection(t1, () => {
        work.running = false;
      }),
      Story.emit(Provider.backgroundTasks(t1, [])),
    ],
    processDies: Story.projection(t1, () => {
      work.running = false;
    }),
    finishes: (text: string | RegExp): ReadonlyArray<Steps> => [
      Story.turnStarts(t1, text),
      Story.emit(Provider.turnCompleted(t1)),
    ],
  };
};

describe("Spec: a message waits for background work", () => {
  it.effect.each([
    { sender: "a person", options: {} },
    {
      sender: "a thread that is not the parent",
      options: {
        createdBy: "agent" as const,
        creationSource: "mcp" as const,
        senderThreadId: ThreadId.make("thread:peer"),
      },
    },
    {
      sender: "a schedule",
      options: { scheduledTaskId: ScheduledTaskId.make("schedule-1") },
    },
    {
      sender: "the server",
      options: { createdBy: "agent" as const, creationSource: "server" as const },
    },
  ])("holds a message of $sender and starts it once when the work ends", ({ options }) => {
    const h = holdStory("hold-sender");
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "held", options)),
      ...h.refuses("held"),
      Story.runs(h.t1, ["completed", "queued"]),
      Story.projection(h.t1, (p) => {
        const held = p.runs[1]!;
        assert.equal(held.waitsFor, "background_work");
        assert.isUndefined(held.queueHeld);
        assert.isNull(held.completedAt);
        assert.isFalse(p.turnItems.some((item) => item.type === "error"));
        assert.isFalse(
          p.visibleTurnItems.some(
            ({ item }) => item.type === "user_message" && item.runId === held.id,
          ),
        );
      }),
      Story.shell(h.t1, (shell) => {
        assert.equal(shell.status, "queued");
        assert.deepEqual(
          shell.pendingBackgroundTasks?.map((task) => task.taskId),
          ["build"],
        );
      }),
      ...h.end,
      ...h.finishes("held"),
      Story.runs(h.t1, ["completed", "completed"]),
      Story.projection(h.t1, (p) => assert.isUndefined(p.runs[1]!.waitsFor)),
    );
  });

  it.effect("keeps the order of later messages, also of one sent while a wake runs", () => {
    const h = holdStory("hold-order");
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "first")),
      ...h.refuses("first"),
      Story.when(Thread.send(h.t1, "second")),
      Story.runs(h.t1, ["completed", "queued", "queued"]),
      // The wake belongs to the live process, so it passes the messages that wait for its end.
      Story.when(
        Thread.queue(h.t1, "wake", {
          createdBy: "agent",
          creationSource: "provider",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
        }),
      ),
      Story.turnStarts(h.t1, "wake"),
      // Claude's own probe keeps the run's reader open; the stub has only the roster for that.
      Story.emit(Provider.backgroundTasks(h.t1, [buildTask])),
      Story.when(Thread.send(h.t1, "third", { deliveryIntent: "auto" })),
      Story.when(Thread.promoteQueued(h.t1, 0)),
      Story.rejected("OrchestratorDispatchError", /Press Stop to send it now/),
      Story.emit(Provider.turnCompleted(h.t1)),
      Story.projection(h.t1, (p) =>
        assert.equal(p.runs.filter((run) => run.status === "queued").length, 3),
      ),
      ...h.end,
      ...h.finishes("first"),
      ...h.finishes("second"),
      ...h.finishes("third"),
      Story.projection(h.t1, (p) =>
        assert.deepEqual(
          p.runs.map((run) => p.messages.find((message) => message.id === run.userMessageId)?.text),
          ["active", "wake", "first", "second", "third"],
        ),
      ),
    );
  });

  it.effect("waits again after Send now, Resume and new background work", () => {
    const h = holdStory("hold-again");
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "held")),
      ...h.refuses("held"),
      Story.when(Thread.startQueued(h.t1, 0)),
      ...h.refuses("held"),
      Story.runs(h.t1, ["completed", "queued"]),
      Story.when(Thread.resumeQueue(h.t1)),
      ...h.refuses("held"),
      Story.projection(h.t1, (p) => assert.equal(p.runs[1]!.waitsFor, "background_work")),
      // Another event of the thread must not start it while the work runs.
      Story.emit(Provider.backgroundTasks(h.t1, [buildTask, { ...buildTask, taskId: "test" }])),
      Story.resumeQueuedRuns(),
      Story.runs(h.t1, ["completed", "queued"]),
      ...h.end,
      ...h.finishes("held"),
    );
  });

  it.effect(
    "starts the queue after Stop on an idle thread, but pauses it with a stopped turn",
    () => {
      const h = holdStory("hold-stop");
      const t2 = holdStory("hold-stop-turn");
      return h
        .story(
          ...h.begin,
          Story.when(Thread.send(h.t1, "held")),
          ...h.refuses("held"),
          Story.when(Thread.send(h.t1, "behind")),
          Story.when(Thread.stop(h.t1)),
          Story.call(Provider.interruptTurn, { threadId: h.t1 }),
          h.processDies,
          Story.succeed(Provider.interruptTurn),
          ...h.finishes("held"),
          ...h.finishes("behind"),
        )
        .pipe(
          Effect.andThen(
            t2.story(
              ...t2.begin,
              Story.when(Thread.send(t2.t1, "held")),
              ...t2.refuses("held"),
              Story.when(
                Thread.queue(t2.t1, "wake", {
                  createdBy: "agent",
                  creationSource: "provider",
                  notification: {
                    source: { kind: "background_task" },
                    outcome: "updated",
                    summary: "Background activity updated",
                  },
                }),
              ),
              Story.turnStarts(t2.t1, "wake"),
              Story.when(Thread.stop(t2.t1)),
              t2.processDies,
              Story.turnInterrupts(t2.t1),
              Story.projection(t2.t1, (p) => {
                const held = p.runs.find((run) => run.status === "queued");
                assert.isTrue(held?.queueHeld);
              }),
              Story.when(Thread.resumeQueue(t2.t1)),
              ...t2.finishes("held"),
            ),
          ),
        );
    },
  );

  it.effect("starts the queue after a server restart", () => {
    const h = holdStory("hold-restart");
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "held")),
      ...h.refuses("held"),
      Story.when(Thread.send(h.t1, "behind")),
      h.processDies,
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.runs(h.t1, ["completed", "queued", "queued"]),
      Story.resumeQueuedRuns(),
      // The prompt opens with the server's note that the restart ended the background work.
      ...h.finishes(/^Note: [\s\S]*held$/),
      ...h.finishes("behind"),
    );
  });

  it.effect("starts the message behind a waiting one that a person cancels", () => {
    const h = holdStory("hold-cancel-head");
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "first")),
      ...h.refuses("first"),
      Story.when(Thread.send(h.t1, "second")),
      Story.when(Thread.cancelQueued(h.t1, 0)),
      // It needs the same new process, so it waits in place of the first one.
      ...h.refuses("second"),
      Story.runs(h.t1, ["completed", "cancelled", "queued"]),
      ...h.end,
      ...h.finishes("second"),
    );
  });

  it.effect("edits and cancels a message that waits", () => {
    const h = holdStory("hold-edit");
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "first")),
      ...h.refuses("first"),
      Story.when(Thread.send(h.t1, "second")),
      Story.when(Thread.editQueued(h.t1, 0, { text: "edited" })),
      Story.when(Thread.cancelQueued(h.t1, 1)),
      ...h.end,
      ...h.finishes("edited"),
      Story.runs(h.t1, ["completed", "completed", "cancelled"]),
    );
  });

  it.effect("ends the run as failed if it cannot return to the queue", () => {
    let breaksNextRead = false;
    const h = holdStory("hold-write-fails", {
      wrapProjectionStore: (store) => ({
        ...store,
        getThreadRecords: (threadId, records, filter) => {
          const returnsRun =
            breaksNextRead &&
            records.length === 1 &&
            records[0] === "turnItems" &&
            filter?.turnItemTypes?.[0] === "user_message" &&
            filter.turnItemRunIds?.length === 1;
          if (!returnsRun) return store.getThreadRecords(threadId, records, filter);
          breaksNextRead = false;
          return Effect.die("made-up read failure");
        },
      }),
    });
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "held")),
      Story.call(Provider.startTurn, { threadId: h.t1, text: "held" }),
      Story.projection(h.t1, () => {
        breaksNextRead = true;
      }),
      Story.fail(
        Provider.startTurn,
        Provider.startError(new ClaudeBackgroundWorkBlocksQueryReplacementError()),
      ),
      Story.runs(h.t1, ["completed", "failed"]),
      Story.projection(h.t1, (p) => {
        assert.isFalse(breaksNextRead);
        assert.isNotNull(p.runs[1]!.completedAt);
        assert.isTrue(p.turnItems.some((item) => item.type === "error"));
      }),
    );
  });

  it.effect("starts at once if the work ended before the message went back to the queue", () => {
    const h = holdStory("hold-race");
    return h.story(
      ...h.begin,
      Story.when(Thread.send(h.t1, "held")),
      Story.call(Provider.startTurn, { threadId: h.t1, text: "held" }),
      h.processDies,
      Story.fail(
        Provider.startTurn,
        Provider.startError(new ClaudeBackgroundWorkBlocksQueryReplacementError()),
      ),
      ...h.finishes("held"),
      Story.runs(h.t1, ["completed", "completed"]),
    );
  });
});

import { ProviderInstanceId, type ThreadId } from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Server Restart Continuation & Recovery", () => {
  const autoContinueStory = Story.make({
    name: "restart-continuation-on",
    continueThreadsAfterServerUpdate: true,
  });

  const noContinueStory = Story.make({
    name: "restart-continuation-off",
    continueThreadsAfterServerUpdate: false,
  });

  it.effect(
    "cancels an interrupted turn on startup and automatically continues it when enabled",
    () => {
      const t1 = Thread.ref("restart-auto");
      return autoContinueStory(
        Story.runningTurn(t1, "refactor parser"),

        // Server restarts while turn is running -> old run is cancelled, continuation turn starts.
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.emit(Provider.turnCompleted(t1)),

        Story.runs(t1, ["cancelled", "completed"]),
      );
    },
  );

  it.effect("cancels an interrupted turn without continuing when continuation is disabled", () => {
    const t1 = Thread.ref("restart-disabled");
    return noContinueStory(
      Story.runningTurn(t1, "refactor parser"),

      // Server restarts with continuation disabled -> cancelled, no new startTurn.
      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled"]),
    );
  });

  it.effect(
    "upgrades a cut blocking delegate_task to completionWake=always so it wakes its parent",
    () => {
      const parent = Thread.ref("cut-blocking-parent");
      const waited = Thread.ref("cut-blocking-waited");
      const asyncTask = Thread.ref("cut-blocking-async");
      return autoContinueStory(
        Story.runningTurn(parent, "coordinate tasks"),
        Story.when(
          Thread.delegate(parent, "blocking child", {
            as: waited,
            completionWake: "settled_only",
          }),
        ),
        Story.turnStarts(waited, /blocking child/),

        Story.when(
          Thread.delegate(parent, "async child", {
            as: asyncTask,
            completionWake: "always",
          }),
        ),
        Story.turnStarts(asyncTask, /async child/),

        // Restart cuts parent and both children; blocking child is upgraded to wake its parent.
        Story.reconcile("startup"),
        Story.projection(parent, (p) => {
          const waitedTask = p.subagents.find((task) => task.prompt === "blocking child");
          const asyncSub = p.subagents.find((task) => task.prompt === "async child");
          assert.equal(waitedTask?.completionWake, "always");
          assert.equal(asyncSub?.completionWake, "always");
        }),

        // Answer continuations spawned by startup recovery.
        Story.call(Provider.startTurn, { threadId: parent }),
        Story.succeed(Provider.startTurn),
        Story.call(Provider.startTurn, { threadId: waited }),
        Story.succeed(Provider.startTurn),
        Story.call(Provider.startTurn, { threadId: asyncTask }),
        Story.succeed(Provider.startTurn),
      );
    },
  );

  it.effect(
    "continues a cut run before it sends each queued user message with its original time",
    () => {
      const t1 = Thread.ref("restart-queued");
      return autoContinueStory(
        Story.runningTurn(t1, "first task"),
        Story.when(Thread.queue(t1, "queued follow-up", { creationSource: "mobile" })),
        Story.advance("1 minute"),
        Story.when(Thread.queue(t1, "next")),
        Story.runs(t1, ["running", "queued", "queued"]),

        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.projection(t1, (p) => {
          const queued = p.runs.find((r) => r.status === "queued");
          assert.isDefined(queued);
          assert.isTrue(queued.queueHeld);
        }),
        Story.advance("2 days"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.call(Provider.startTurn, {
          threadId: t1,
          text: "queued follow-up",
          promptText:
            /origin: human \(channel=mobile\)[^<]*sent_at: 1970-01-01T00:00:00\.000Z \(check whether this request still applies before acting\)/,
        }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.call(Provider.startTurn, {
          threadId: t1,
          text: "next",
          promptText: /origin: human \(channel=web\)[^<]*sent_at: 1970-01-01T00:01:00\.000Z/,
        }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["cancelled", "completed", "completed", "completed"]),
      );
    },
  );

  it.effect.each(["keep", "cancel"] as const)(
    "a restart during a queued send lets the user %s that message without blocking the next one",
    (action) => {
      const t1 = Thread.ref("restart-during-send");
      return noContinueStory(
        Story.runningTurn(t1, "active"),
        Story.when(Thread.queue(t1, "possibly delivered"), Thread.queue(t1, "still waiting")),
        Story.emit(Provider.turnCompleted(t1)),
        Story.call(Provider.startTurn, { threadId: t1, text: "possibly delivered" }),
        Story.reconcile("startup", { abortInFlightCalls: true }),
        Story.runs(t1, ["completed", "queued:held", "queued:held"]),
        ...(action === "cancel" ? [Story.when(Thread.cancelQueued(t1))] : []),
        Story.when(Thread.send(t1, "wake", { createdBy: "agent", creationSource: "server" })),
        Story.turnStarts(t1, "wake"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.turnStarts(t1, "still waiting"),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, [
          "completed",
          action === "cancel" ? "cancelled:held" : "queued:held",
          "completed",
          "completed",
        ]),
      );
    },
  );

  it.effect("Stop protects a restarted queue even before the first turn starts", () => {
    const t1 = Thread.ref("stop-before-first-turn");
    return noContinueStory(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "possibly delivered")),
      Story.call(Provider.startTurn, { threadId: t1, text: "possibly delivered" }),
      Story.when(Thread.queue(t1, "still waiting")),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.runs(t1, ["queued:held", "queued:held"]),
      Story.when(Thread.stop(t1)),
      Story.when(Thread.send(t1, "wake", { createdBy: "agent", creationSource: "server" })),
      Story.turnStarts(t1, "wake"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["queued:held", "queued:held", "completed"]),
    );
  });

  it.effect("sends a waiting user message after a restart resends an agent turn", () => {
    const t1 = Thread.ref("restart-agent-send");
    return autoContinueStory(
      Story.when(Thread.create(t1)),
      Story.when(
        Thread.send(t1, "report", {
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: Thread.ref("sender"),
        }),
      ),
      Story.call(Provider.startTurn, { threadId: t1, text: "report" }),
      Story.when(Thread.queue(t1, "waiting")),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.turnStarts(t1, "report"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "waiting"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["completed", "completed"]),
    );
  });

  it.effect("does not continue a run the user already asked to stop before the restart", () => {
    const t1 = Thread.ref("restart-after-stop");
    return autoContinueStory(
      Story.runningTurn(t1, "stop me before restart"),
      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),

      // Process dies while interruptTurn is in flight; startup recovery must NOT resume the stopped run.
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.projection(t1, (p) => {
        assert.equal(p.runs.length, 1);
        assert.notEqual(p.runs[0]?.status, "running");
      }),
    );
  });

  it.effect(
    "stops auto-continuing after 3 consecutive process losses even across 22+ minutes",
    () => {
      const t1 = Thread.ref("restart-process-loss-cap");
      return autoContinueStory(
        Story.runningTurn(t1, "long running job"),

        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),

        // The 4th process loss exceeds the continuation cap even outside the 5m loop window.
        Story.advance("8 minutes"),
        Story.reconcile("startup"),
        Story.runs(t1, ["cancelled", "cancelled", "cancelled", "cancelled"]),
      );
    },
  );
});

describe("Spec: Provider Runtime Recovery", () => {
  const story = Story.make({
    name: "runtime-recovery",
    continueThreadsAfterServerUpdate: false,
  });

  it.effect(
    "cancels in-flight runs, expires live runtime requests, and stops persisted sessions idempotently on process loss",
    () => {
      const t1 = Thread.ref("recovery-live-request");
      let eventsAfterFirstReconcile = 0;
      return story(
        Story.runningTurn(t1, "run migration"),
        Story.emit(Provider.approvalRequest(t1, { id: "approval-lost" })),
        Story.emit(Provider.userInputRequest(t1, { id: "question-lost" })),

        Story.reconcile("startup"),
        Story.events(t1, (events) => {
          eventsAfterFirstReconcile = events.length;
        }),
        Story.reconcile("startup"),
        Story.events(t1, (events) => {
          assert.equal(events.length, eventsAfterFirstReconcile);
        }),
        Story.runs(t1, ["cancelled"]),
        Story.projection(t1, (p) => {
          const byId = new Map<string, (typeof p.runtimeRequests)[number]>(
            p.runtimeRequests.map((req) => [req.id, req]),
          );
          assert.equal(byId.get("approval-lost")?.status, "expired");
          assert.equal(byId.get("approval-lost")?.responseCapability.type, "not_resumable");
          assert.equal(byId.get("question-lost")?.status, "expired");
          assert.equal(byId.get("question-lost")?.responseCapability.type, "not_resumable");
          assert.isTrue(p.providerSessions.every((session) => session.status === "stopped"));
        }),
      );
    },
  );

  it.effect("preserves async message-backed questions across startup and shutdown recovery", () => {
    const t1 = Thread.ref("recovery-async-question");
    return story(
      Story.runningTurn(t1, "ask async question"),
      Story.emit(Provider.userInputRequest(t1, { id: "async-q-1", responseMode: "message" })),
      Story.emit(Provider.turnCompleted(t1)),

      // Both shutdown and startup recovery keep async message-backed questions pending.
      Story.reconcile("shutdown"),
      Story.advance("1 second"),
      Story.reconcile("startup"),
      Story.projection(t1, (p) => {
        const question = p.runtimeRequests.find((req) => req.id === "async-q-1");
        assert.isDefined(question);
        assert.equal(question.status, "pending");
        assert.equal(question.responseCapability.type, "message");
      }),
    );
  });

  it.effect(
    "terminalizes stale running background commands on settled runs during recovery",
    () => {
      const t1 = Thread.ref("recovery-stale-bg");
      return story(
        Story.runningTurn(t1, "start background watcher"),
        Story.emit(
          Provider.commandItem(t1, {
            id: "bg-cmd-stale",
            command: "npm run watch",
            status: "running",
          }),
        ),
        Story.emit(Provider.turnCompleted(t1)),

        Story.reconcile("startup"),
        Story.projection(t1, (p) => {
          const cmd = p.turnItems.find((item) => item.id === "bg-cmd-stale");
          assert.isDefined(cmd);
          assert.notEqual(cmd.status, "running");
        }),
      );
    },
  );

  it.effect(
    "leaves delegated tasks on a settled parent to their own child threads after process loss",
    () => {
      const parent = Thread.ref("recovery-deleg-parent");
      const child = Thread.ref("recovery-deleg-child");
      return story(
        Story.runningTurn(parent, "spawn worker"),
        Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /child job/),
        Story.emit(Provider.turnCompleted(parent)),

        // Startup recovery cancels the child's run, which settles the child and wakes the parent.
        Story.reconcile("startup"),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(child, ["cancelled"]),
        Story.projection(parent, (p) => {
          assert.equal(p.runs[0]?.status, "completed");
          assert.notEqual(p.subagents[0]?.status, "running");
        }),
      );
    },
  );

  it.effect("holds queued messages across process loss until explicitly resumed", () => {
    const t1 = Thread.ref("recovery-queued-hold");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "queued-after-crash")),

      Story.reconcile("startup"),
      Story.runs(t1, ["cancelled", "queued:held"]),

      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, "queued-after-crash"),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["cancelled", "completed"]),
    );
  });

  it.effect("settles a native subagent's child thread when its provider process is gone", () => {
    const parent = Thread.ref("recovery-native-subagent-parent");
    const child = Thread.ref("recovery-native-subagent-child");
    return story(
      Story.runningTurn(parent, "audit adapters in background"),
      Story.emit(
        Provider.nativeChild(parent, {
          child,
          status: "running",
        }),
      ),
      Story.emit(Provider.turnCompleted(parent, { childTurnsContinue: true })),

      Story.reconcile("startup"),
      Story.projection(parent, (p) => {
        const subagent = p.subagents[0];
        assert.isDefined(subagent);
        assert.notEqual(subagent.status, "running");
      }),
      Story.projection(child, (p) => {
        assert.isTrue(p.nodes.every((node) => node.status !== "running"));
        assert.isTrue(p.turnItems.every((item) => item.status !== "running"));
      }),
    );
  });
});

describe("Regressions: Restart Continuation", () => {
  const autoContinueStory = Story.make({
    name: "restart-continuation-regressions",
    continueThreadsAfterServerUpdate: true,
  });

  it.effect(
    "[PR #27222] chains continuation across repeated restarts and never duplicates or cancels a completed run",
    () => {
      const t1 = Thread.ref("chained-restart-cont");
      return autoContinueStory(
        Story.runningTurn(t1, "long analysis"),

        // First restart -> continuation #1 starts and is running when a second restart hits.
        Story.reconcile("startup"),
        Story.turnStarts(t1),

        // Second restart -> server chains continuation #2 cleanly and completes.
        Story.advance("1 second"),
        Story.reconcile("startup"),
        Story.turnStarts(t1),
        Story.emit(Provider.turnCompleted(t1)),

        // Shutdown/startup after completion never cancels or duplicates the completed run.
        Story.advance("1 second"),
        Story.reconcile("shutdown"),
        Story.advance("1 second"),
        Story.reconcile("startup"),
        Story.runs(t1, ["cancelled", "cancelled", "completed"]),
      );
    },
  );
});

describe("Regressions: Database Error Recovery (#608)", () => {
  const makeSqlError = (errcode: number, message = "disk I/O error") =>
    new SqlError.SqlError({
      reason: SqlError.classifySqliteError(Object.assign(new Error(message), { errcode })),
    });

  const makeFaultyDb = () => {
    let remaining = 0;
    let errcode = 10;
    let delayedFail: { readonly delay: Duration.Input; readonly errcode: number } | null = null;
    let readFault: {
      readonly pattern: RegExp;
      remaining: number;
      readonly errcode: number;
    } | null = null;
    const arm = (count: number, code = 10) => {
      remaining = count;
      errcode = code;
    };
    const armDelayedFailure = (delay: Duration.Input, code = 10) => {
      delayedFail = { delay, errcode: code };
    };
    const armReadFailure = (pattern: RegExp, count: number, code = 10) => {
      readFault = { pattern, remaining: count, errcode: code };
    };
    const databaseLayer = Layer.effect(
      SqlClient.SqlClient,
      Effect.gen(function* () {
        const base = yield* SqlClient.SqlClient;
        const wrappedTag = (...args: Parameters<SqlClient.SqlClient>) => {
          const first = args[0];
          const queryText = Array.isArray(first) ? first.join(" ") : "";
          if (readFault !== null && readFault.remaining > 0 && readFault.pattern.test(queryText)) {
            readFault.remaining -= 1;
            const code = readFault.errcode;
            const failed = Effect.fail(
              makeSqlError(code),
            ) as unknown as ReturnType<SqlClient.SqlClient>;
            return failed;
          }
          return base(...args);
        };
        return Object.assign(wrappedTag, base, {
          withTransaction: <R, E, A>(effect: Effect.Effect<A, E, R>) =>
            Effect.suspend(() => {
              if (delayedFail !== null) {
                const current = delayedFail;
                delayedFail = null;
                return Effect.sleep(current.delay).pipe(
                  Effect.andThen(Effect.fail(makeSqlError(current.errcode))),
                );
              }
              if (remaining > 0) {
                remaining -= 1;
                return Effect.fail(makeSqlError(errcode));
              }
              return base.withTransaction(effect);
            }),
        });
      }),
    ).pipe(Layer.provide(SqlitePersistence.layerMemory));
    return {
      arm,
      armDelayedFailure,
      armReadFailure,
      databaseLayer,
    };
  };

  it.effect(
    "[#608] continues a turn once after transient SQLITE_IOERR without a server restart and survives retries",
    () => {
      const db = makeFaultyDb();
      const story = Story.make({
        name: "ioerr-no-restart",
        continueThreadsAfterServerUpdate: true,
        databaseLayer: db.databaseLayer,
      });
      const t1 = Thread.ref("ioerr-auto");
      return story(
        Story.runningTurn(t1, "build release"),
        // Fail both the streaming write and the first terminalization attempt, then recover.
        Story.projection(t1, () => db.arm(2, 10)),
        Story.emit(
          Provider.noWait(
            Provider.assistantSnapshot(t1, { id: "chunk-1", text: "working...", streaming: false }),
          ),
        ),
        Story.call(Provider.interruptTurn, { threadId: t1, requestRuntimeRestart: true }),
        Story.succeed(Provider.interruptTurn),
        Story.advance("1 second"),
        Story.turnStarts(t1, /server error[\s\S]*Continue where you left off/),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["cancelled", "completed"]),
        // A later restart must never replay the completed turn.
        Story.reconcile("startup"),
        Story.runs(t1, ["cancelled", "completed"]),
        Story.projection(t1, (p) => {
          const notice = p.turnItems.find(
            (item) => item.type === "system_notice" && item.runId === p.runs[0]?.id,
          );
          assert.isDefined(notice);
          if (notice.type === "system_notice") {
            assert.include(notice.message, "SQLITE_IOERR");
          }
        }),
      );
    },
  );

  it.effect(
    "[#608] respects continueThreadsAfterServerUpdate=false and notifies delegated parent",
    () => {
      const db = makeFaultyDb();
      const story = Story.make({
        name: "ioerr-disabled",
        continueThreadsAfterServerUpdate: false,
        databaseLayer: db.databaseLayer,
      });
      const parent = Thread.ref("ioerr-disabled-parent");
      const child = Thread.ref("ioerr-disabled-child");
      return story(
        Story.runningTurn(parent, "delegate build"),
        Story.when(Thread.delegate(parent, "build app", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /build app/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.projection(child, () => db.arm(1, 10)),
        Story.emit(
          Provider.noWait(
            Provider.assistantSnapshot(child, { id: "child-1", text: "step 1", streaming: false }),
          ),
        ),
        Story.call(Provider.interruptTurn, { threadId: child, requestRuntimeRestart: true }),
        Story.succeed(Provider.interruptTurn),
        // Continuation is disabled, so the child stays cancelled and wakes its parent.
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(child, ["cancelled"]),
      );
    },
  );

  it.effect(
    "[#608] fails the turn and notifies the parent when stopping the old agent fails after SQLITE_IOERR",
    () => {
      const db = makeFaultyDb();
      const story = Story.make({
        name: "ioerr-stop-failed",
        continueThreadsAfterServerUpdate: true,
        databaseLayer: db.databaseLayer,
      });
      const parent = Thread.ref("ioerr-stop-failed-parent");
      const child = Thread.ref("ioerr-stop-failed-child");
      return story(
        Story.runningTurn(parent, "delegate deploy"),
        Story.when(Thread.delegate(parent, "run deploy", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /run deploy/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.projection(child, () => db.arm(1, 10)),
        Story.emit(
          Provider.noWait(
            Provider.assistantSnapshot(child, { id: "dep-1", text: "deploying", streaming: false }),
          ),
        ),
        // Old agent did not confirm stop -> never start a second turn; fail and notify parent.
        Story.call(Provider.interruptTurn, { threadId: child, requestRuntimeRestart: true }),
        Story.fail(Provider.interruptTurn, Provider.interruptError("deploy still running")),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(child, ["failed"]),
        Story.reconcile("startup"),
        Story.runs(child, ["failed"]),
      );
    },
  );

  it.effect(
    "[#608] never restarts a turn whose provider terminal already arrived before SQLITE_IOERR",
    () => {
      const db = makeFaultyDb();
      const story = Story.make({
        name: "ioerr-after-terminal",
        continueThreadsAfterServerUpdate: true,
        databaseLayer: db.databaseLayer,
      });
      const t1 = Thread.ref("ioerr-finished");
      return story(
        Story.runningTurn(t1, "run deploy"),
        Story.projection(t1, () => db.arm(1, 10)),
        Story.emit(Provider.noWait(Provider.turnCompleted(t1))),
        Story.runs(t1, ["failed"]),
        Story.reconcile("startup"),
        Story.runs(t1, ["failed"]),
      );
    },
  );

  it.effect(
    "[#608] never restarts a turn when completion arrives behind a blocked snapshot that fails with SQLITE_IOERR",
    () => {
      const db = makeFaultyDb();
      const story = Story.make({
        name: "ioerr-buffered-terminal",
        continueThreadsAfterServerUpdate: true,
        databaseLayer: db.databaseLayer,
      });
      const t1 = Thread.ref("ioerr-buffered-terminal");
      return story(
        Story.runningTurn(t1, "deploy service"),
        Story.projection(t1, () => db.armDelayedFailure("100 millis", 10)),
        Story.emit(
          Provider.noWait(
            Provider.assistantSnapshot(t1, { id: "blk-1", text: "deploying...", streaming: false }),
          ),
        ),
        // Provider completes while the earlier snapshot is still blocked on SQLite.
        Story.emit(Provider.noWait(Provider.turnCompleted(t1))),
        Story.advance("100 millis"),
        Story.runs(t1, ["failed"]),
        Story.reconcile("startup"),
        Story.runs(t1, ["failed"]),
      );
    },
  );

  it.effect("[#608] does not continue non-recoverable SQLITE_CORRUPT failures", () => {
    const db = makeFaultyDb();
    const story = Story.make({
      name: "ioerr-corrupt",
      continueThreadsAfterServerUpdate: true,
      databaseLayer: db.databaseLayer,
    });
    const t1 = Thread.ref("corrupt-db");
    return story(
      Story.runningTurn(t1, "write state"),
      Story.projection(t1, () => db.arm(1, 11)),
      Story.emit(
        Provider.noWait(
          Provider.assistantSnapshot(t1, { id: "corrupt-1", text: "data", streaming: false }),
        ),
      ),
      Story.call(Provider.interruptTurn, { threadId: t1, requestRuntimeRestart: true }),
      Story.succeed(Provider.interruptTurn),
      Story.runs(t1, ["failed"]),
      Story.reconcile("startup"),
      Story.runs(t1, ["failed"]),
    );
  });

  it.effect("[#608] preserves normal user Stop behavior and never continues a stopped turn", () => {
    const db = makeFaultyDb();
    const story = Story.make({
      name: "ioerr-normal-stop",
      continueThreadsAfterServerUpdate: true,
      databaseLayer: db.databaseLayer,
    });
    const t1 = Thread.ref("ioerr-normal-stop");
    return story(
      Story.runningTurn(t1, "long task"),
      Story.when(Thread.steer(t1, "user steer before stop")),
      Story.call(Provider.steerTurn, { threadId: t1, text: "user steer before stop" }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(t1, { status: "pending" })),

      Story.when(Thread.stop(t1)),
      Story.call(Provider.interruptTurn, { threadId: t1 }),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["interrupted"]),
      Story.projection(t1, (p) => {
        assert.isTrue(
          p.turnItems.some(
            (item) =>
              item.type === "system_notice" && item.title === "Steer delivery not confirmed",
          ),
        );
      }),
    );
  });

  it.effect(
    "[#608] retries continuation dispatch instead of rejecting it permanently after a transient planning read error",
    () => {
      const db = makeFaultyDb();
      const story = Story.make({
        name: "ioerr-continuation-plan-retry",
        continueThreadsAfterServerUpdate: true,
        databaseLayer: db.databaseLayer,
      });
      const t1 = Thread.ref("ioerr-plan-retry");
      return story(
        Story.runningTurn(t1, "build release"),
        Story.projection(t1, () => db.arm(1, 10)),
        Story.emit(
          Provider.noWait(
            Provider.assistantSnapshot(t1, { id: "pr-1", text: "working", streaming: false }),
          ),
        ),
        Story.call(Provider.interruptTurn, { threadId: t1, requestRuntimeRestart: true }),
        // Fail one projection read while continuation dispatch plans, before the next write succeeds.
        Story.projection(t1, () => db.armReadFailure(/orchestration_v2_projection_runs/, 1, 10)),
        Story.succeed(Provider.interruptTurn),
        Story.advance("1 second"),
        Story.turnStarts(t1, /Continue where you left off/),
        Story.emit(Provider.turnCompleted(t1)),
        Story.runs(t1, ["cancelled", "completed"]),
      );
    },
  );

  it.effect(
    "[#608] caps repeated database-error continuations at 3 and notifies the parent when stopped",
    () => {
      const db = makeFaultyDb();
      const story = Story.make({
        name: "ioerr-cap",
        continueThreadsAfterServerUpdate: true,
        databaseLayer: db.databaseLayer,
      });
      const parent = Thread.ref("ioerr-cap-parent");
      const child = Thread.ref("ioerr-cap-child");
      const triggerIoErr = (id: string) => [
        Story.projection(child, () => db.arm(1, 10)),
        Story.emit(
          Provider.noWait(
            Provider.assistantSnapshot(child, { id, text: "working", streaming: false }),
          ),
        ),
        Story.call(Provider.interruptTurn, { threadId: child, requestRuntimeRestart: true }),
        Story.succeed(Provider.interruptTurn),
      ];
      return story(
        Story.runningTurn(parent, "delegate worker"),
        Story.when(Thread.delegate(parent, "flaky work", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /flaky work/),
        Story.emit(Provider.turnCompleted(parent)),

        // Three continuations run across 8-minute gaps; the 4th hits the process-loss cap.
        Story.advance("8 minutes"),
        ...triggerIoErr("cap-1"),
        Story.turnStarts(child, /Continue where you left off/),

        Story.advance("8 minutes"),
        ...triggerIoErr("cap-2"),
        Story.turnStarts(child, /Continue where you left off/),

        Story.advance("8 minutes"),
        ...triggerIoErr("cap-3"),
        Story.turnStarts(child, /Continue where you left off/),

        Story.advance("8 minutes"),
        ...triggerIoErr("cap-4"),
        // Cap reached -> child stops and wakes its parent instead of looping forever.
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(child, ["cancelled", "cancelled", "cancelled", "cancelled"]),
      );
    },
  );
});

describe("Regressions: Shared Session Error Before Restart (#617)", () => {
  it.effect(
    "[#617] continues running threads on an errored shared session after restart, keeps failed turns failed, and never wakes settled turns",
    () =>
      Effect.gen(function* () {
        const baseSql = yield* SqlClient.SqlClient;
        let server1Alive = true;
        const freezeAfterKill = Layer.succeed(
          SqlClient.SqlClient,
          Object.assign(
            (...args: Parameters<SqlClient.SqlClient>) =>
              server1Alive
                ? baseSql(...args)
                : (Effect.interrupt as unknown as ReturnType<SqlClient.SqlClient>),
            baseSql,
            {
              withTransaction: <R, E, A>(effect: Effect.Effect<A, E, R>) =>
                Effect.suspend(() =>
                  server1Alive ? baseSql.withTransaction(effect) : Effect.interrupt,
                ),
            },
          ),
        );
        const providers = {
          codex: { driver: "codex" },
          other: {
            driver: "claudeAgent",
            capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          },
        } as const;
        const otherModel = {
          instanceId: ProviderInstanceId.make("other"),
          model: "other-model",
        };
        const parent = Thread.ref("shared-err-parent");
        const g1 = Thread.ref("shared-err-g1");
        const t1 = Thread.ref("shared-err-t1");
        const t2 = Thread.ref("shared-err-t2");
        const t3 = Thread.ref("shared-err-t3");
        const t4 = Thread.ref("shared-err-t4");
        const settled = Thread.ref("shared-err-settled");
        let sharedSessionId: string | undefined;
        let t4ThreadId: ThreadId | undefined;
        const readyToKill = yield* Deferred.make<void>();

        const server1 = Story.make({
          name: "shared-session-error-before-restart",
          continueThreadsAfterServerUpdate: true,
          databaseLayer: freezeAfterKill,
          providers,
        });
        const server1Fiber = yield* Effect.forkScoped(
          server1(
            // A settled thread on the same shared session with stale open awaited background work.
            Story.runningTurn(settled, "finished task"),
            Story.emit(
              Provider.backgroundTasks(settled, [
                { taskId: "stale-subagent", description: "Stale awaited work", kind: "subagent" },
              ]),
            ),
            Story.emit(Provider.turnCompleted(settled)),

            // Non-Codex parent delegates t4 onto the shared Codex session; g1 runs on another provider.
            Story.when(
              Thread.create(parent, { modelSelection: otherModel }),
              Thread.send(parent, "delegate work", { modelSelection: otherModel }),
            ),
            Story.turnStarts(parent, /delegate work/),
            Story.when(Thread.delegate(parent, "run task 4", { as: t4, completionWake: "always" })),
            Story.turnStarts(t4, /run task 4/),

            Story.when(
              Thread.create(g1, { modelSelection: otherModel }),
              Thread.send(g1, "other provider task", { modelSelection: otherModel }),
            ),
            Story.turnStarts(g1, /other provider task/),

            // Three more active threads on the same shared Codex session.
            Story.runningTurn(t1, "run task 1"),
            Story.runningTurn(t2, "run task 2"),
            Story.runningTurn(t3, "run task 3"),

            Story.projection(t1, (p) => {
              sharedSessionId = p.providerSessions[0]?.id;
              assert.isDefined(sharedSessionId);
            }),
            Story.projection(t2, (p) => {
              assert.equal(p.providerSessions[0]?.id, sharedSessionId);
            }),
            Story.projection(t3, (p) => {
              assert.equal(p.providerSessions[0]?.id, sharedSessionId);
            }),
            Story.projection(t4, (p) => {
              t4ThreadId = p.thread.id;
              assert.equal(p.providerSessions[0]?.id, sharedSessionId);
            }),
            Story.projection(settled, (p) => {
              assert.equal(p.providerSessions[0]?.id, sharedSessionId);
            }),

            // Shared process exits with code 1 -> provider-session.updated error lands for all threads.
            // Only t4 finishes writing run.updated failed before the old server stops.
            Story.emit(
              Provider.streamFailed(t4, {
                cause: "the provider process exited with code 1",
              }),
            ),
            Story.call(Provider.interruptTurn, { threadId: t4, requestRuntimeRestart: true }),
            Story.fail(Provider.interruptTurn, Provider.interruptError("process exited")),
            Story.call(Provider.interruptTurn, { threadId: t1, requestRuntimeRestart: true }),
            Story.call(Provider.interruptTurn, { threadId: t2, requestRuntimeRestart: true }),
            Story.call(Provider.interruptTurn, { threadId: t3, requestRuntimeRestart: true }),
            Story.call(Provider.steerTurn, { threadId: parent }),
            Story.projection(t4, (p) => {
              assert.equal(p.runs[0]?.status, "failed");
              assert.equal(p.providerThreads[0]?.status, "idle");
              server1Alive = false;
              Deferred.doneUnsafe(readyToKill, Exit.void);
            }),
            // Park until the hard kill interrupts server1.
            Story.call(Provider.startTurn, { threadId: settled }),
          ),
        );

        yield* Deferred.await(readyToKill);
        yield* Fiber.interrupt(server1Fiber);
        assert.isDefined(t4ThreadId);

        // New server boots against the exact persisted SQLite state.
        const server2 = Story.make({
          name: "shared-session-error-after-restart",
          continueThreadsAfterServerUpdate: true,
          databaseLayer: Layer.succeed(SqlClient.SqlClient, baseSql),
          providers,
        });
        yield* server2(
          Story.projection(t1, (p) => {
            assert.equal(p.runs[0]?.status, "running");
            assert.equal(p.providerThreads[0]?.status, "active");
            assert.equal(p.providerTurns[0]?.status, "running");
            assert.equal(p.providerSessions[0]?.status, "error");
          }),
          Story.projection(t2, (p) => {
            assert.equal(p.runs[0]?.status, "running");
            assert.equal(p.providerSessions[0]?.status, "error");
          }),
          Story.projection(t3, (p) => {
            assert.equal(p.runs[0]?.status, "running");
            assert.equal(p.providerSessions[0]?.status, "error");
          }),
          Story.projection(t4ThreadId, (p) => {
            assert.equal(p.runs[0]?.status, "failed");
            assert.equal(p.providerThreads[0]?.status, "idle");
          }),
          Story.projection(g1, (p) => {
            assert.equal(p.runs[0]?.status, "running");
            assert.equal(p.providerSessions[0]?.status, "ready");
          }),

          Story.projection(settled, (p) => {
            assert.equal(p.runs[0]?.status, "completed");
            assert.lengthOf(p.providerThreads[0]?.pendingBackgroundTasks ?? [], 1);
          }),

          // Startup recovery continues t1..t3, g1, and parent once; t4 stays failed; settled stays asleep.
          Story.reconcile("startup"),
          Story.turnStarts(parent),
          Story.emit(Provider.turnCompleted(parent)),
          Story.turnStarts(g1, /Continue where you left off/),
          Story.emit(Provider.turnCompleted(g1)),
          Story.turnStarts(t1, /Continue where you left off/),
          Story.emit(Provider.turnCompleted(t1)),
          Story.turnStarts(t2, /Continue where you left off/),
          Story.emit(Provider.turnCompleted(t2)),
          Story.turnStarts(t3, /Continue where you left off/),
          Story.emit(Provider.turnCompleted(t3)),

          Story.runs(parent, ["cancelled", "completed"]),
          Story.runs(g1, ["cancelled", "completed"]),
          Story.runs(t1, ["cancelled", "completed"]),
          Story.runs(t2, ["cancelled", "completed"]),
          Story.runs(t3, ["cancelled", "completed"]),
          Story.runs(t4ThreadId, ["failed"]),
          Story.runs(settled, ["completed"]),
          Story.projection(parent, (p) => {
            assert.equal(p.subagents[0]?.status, "failed");
          }),
          Story.projection(settled, (p) => {
            assert.deepEqual(p.providerThreads[0]?.pendingBackgroundTasks ?? [], []);
          }),

          // A second restart starts nothing.
          Story.advance("1 second"),
          Story.reconcile("startup"),
          Story.runs(parent, ["cancelled", "completed"]),
          Story.runs(g1, ["cancelled", "completed"]),
          Story.runs(t1, ["cancelled", "completed"]),
          Story.runs(t2, ["cancelled", "completed"]),
          Story.runs(t3, ["cancelled", "completed"]),
          Story.runs(t4ThreadId, ["failed"]),
          Story.runs(settled, ["completed"]),
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "cancels a Windows-shutdown-interrupted turn without a provider error and resumes after reboot",
    () =>
      Effect.gen(function* () {
        const baseSql = yield* SqlClient.SqlClient;
        const t1 = Thread.ref("windows-shutdown-terminal");
        const t2 = Thread.ref("windows-shutdown-stream");

        const server1 = Story.make({
          name: "windows-shutdown-before-reboot",
          continueThreadsAfterServerUpdate: true,
          databaseLayer: Layer.succeed(SqlClient.SqlClient, baseSql),
        });
        yield* server1(
          Story.runningTurn(t1, "nightly scheduled check"),
          Story.runningTurn(t2, "shared stream work"),
          Story.emit(Provider.turnShutdownInterrupted(t1)),
          Story.emit(
            Provider.streamFailed(t2, {
              cause: { _tag: "CodexAppServerProcessExitedError", code: 1073807364 },
            }),
          ),
          Story.runs(t1, ["cancelled"]),
          Story.runs(t2, ["cancelled"]),
          Story.projection(t1, (p) => {
            assert.isEmpty(p.turnItems.filter((item) => item.type === "error"));
            const notice = p.turnItems.find((item) => item.type === "system_notice");
            assert.equal(notice?.title, "Server shut down");
          }),
          Story.projection(t2, (p) => {
            assert.isEmpty(p.turnItems.filter((item) => item.type === "error"));
            const notice = p.turnItems.find((item) => item.type === "system_notice");
            assert.equal(notice?.title, "Server shut down");
          }),
          // No respawn while Windows finishes shutting down (< 20 s delay).
          Story.advance("10 seconds"),
          Story.runs(t1, ["cancelled"]),
          Story.runs(t2, ["cancelled"]),
        );

        // After Windows finishes restarting, startup recovery runs and the durable continuation resumes both turns.
        const server2 = Story.make({
          name: "windows-shutdown-after-reboot",
          continueThreadsAfterServerUpdate: true,
          databaseLayer: Layer.succeed(SqlClient.SqlClient, baseSql),
        });
        yield* server2(
          Story.reconcile("startup"),
          Story.advance("30 seconds"),
          Story.turnStarts(t1, /Continue where you left off/),
          Story.emit(Provider.turnCompleted(t1)),
          Story.turnStarts(t2, /Continue where you left off/),
          Story.emit(Provider.turnCompleted(t2)),
          Story.runs(t1, ["cancelled", "completed"]),
          Story.runs(t2, ["cancelled", "completed"]),
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

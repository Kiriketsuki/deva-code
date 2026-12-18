import { assert, describe, it } from "@effect/vitest";
import { ThreadId, type HumanPresenceSnapshot } from "@deva/contracts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../persistence/Migrations.ts";
import * as HumanPresenceService from "./HumanPresenceService.ts";

const makeDbLayer = (filename = ":memory:") => NodeSqliteClient.layer({ filename });

const startTime = DateTime.makeUnsafe("2026-12-19T10:00:00.000Z");

describe("HumanPresenceService", () => {
  it.effect("transitions present -> away via TestClock and resets timer on interaction", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(startTime));
      yield* runMigrations();

      const presence = yield* HumanPresenceService.HumanPresence;
      yield* presence.start();

      const events = yield* Queue.unbounded<HumanPresenceSnapshot>();
      const seen: Array<HumanPresenceSnapshot> = [];
      const changesStream = yield* presence.subscribeChanges;
      yield* Effect.forkScoped(
        Stream.runForEach(changesStream, (snapshot) =>
          Effect.sync(() => {
            seen.push(snapshot);
          }).pipe(Effect.andThen(Queue.offer(events, snapshot))),
        ),
        { startImmediately: true },
      );

      const initial = yield* presence.getSnapshot;
      assert.strictEqual(initial.status, "away");
      assert.strictEqual(initial.mode, "auto");
      assert.strictEqual(initial.autoAwayMinutes, 20);
      assert.isNull(initial.lastHumanInteractionAt);

      const threadA = ThreadId.make("thread-a");
      const afterInteract = yield* presence.recordHumanInteraction({ threadId: threadA });
      assert.strictEqual(afterInteract.status, "present");
      assert.strictEqual(afterInteract.lastHumanInteractionAt, "2026-12-19T10:00:00.000Z");

      const firstChange = yield* Queue.take(events);
      assert.strictEqual(firstChange.status, "present");

      // Advance 15 minutes: still present.
      yield* TestClock.adjust(Duration.minutes(15));
      assert.strictEqual((yield* presence.getSnapshot).status, "present");

      // Another interaction resets the 20-minute timer without emitting a duplicate status change.
      yield* presence.recordHumanInteraction({ threadId: threadA });
      assert.strictEqual((yield* presence.getSnapshot).status, "present");
      yield* Effect.yieldNow;
      assert.strictEqual(seen.length, 1);

      // Advance 15 more minutes (30m since start, 15m since reset): still present.
      yield* TestClock.adjust(Duration.minutes(15));
      assert.strictEqual((yield* presence.getSnapshot).status, "present");

      // Advance final 5 minutes (20m since reset): transitions to away.
      yield* TestClock.adjust(Duration.minutes(5));
      const awayChange = yield* Queue.take(events);
      assert.strictEqual(awayChange.status, "away");
      assert.strictEqual((yield* presence.getSnapshot).status, "away");
    }).pipe(
      Effect.scoped,
      Effect.provide(HumanPresenceService.layer.pipe(Layer.provideMerge(makeDbLayer()))),
    ),
  );

  it.effect("honors manual present and away overrides regardless of auto-away timer", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(startTime));
      yield* runMigrations();

      const presence = yield* HumanPresenceService.HumanPresence;
      yield* presence.start();

      const events = yield* Queue.unbounded<HumanPresenceSnapshot>();
      const seen: Array<HumanPresenceSnapshot> = [];
      const changesStream = yield* presence.subscribeChanges;
      yield* Effect.forkScoped(
        Stream.runForEach(changesStream, (snapshot) =>
          Effect.sync(() => {
            seen.push(snapshot);
          }).pipe(Effect.andThen(Queue.offer(events, snapshot))),
        ),
        { startImmediately: true },
      );

      const pinnedPresent = yield* presence.setPresence({ mode: "present" });
      assert.strictEqual(pinnedPresent.mode, "present");
      assert.strictEqual(pinnedPresent.status, "present");
      assert.strictEqual((yield* Queue.take(events)).status, "present");

      // Even hours later, manual present stays present.
      yield* TestClock.adjust(Duration.hours(4));
      assert.strictEqual((yield* presence.getSnapshot).status, "present");

      const pinnedAway = yield* presence.setPresence({ mode: "away" });
      assert.strictEqual(pinnedAway.mode, "away");
      assert.strictEqual(pinnedAway.status, "away");
      assert.strictEqual((yield* Queue.take(events)).status, "away");

      // Human interaction updates watermarks without overriding manual away status.
      const threadB = ThreadId.make("thread-b");
      const afterInteract = yield* presence.recordHumanInteraction({ threadId: threadB });
      assert.strictEqual(afterInteract.status, "away");
      assert.strictEqual(afterInteract.lastHumanInteractionAt, "2026-12-19T14:00:00.000Z");
      yield* Effect.yieldNow;
      assert.strictEqual(seen.length, 2);

      // Returning to auto mode with a fresh interaction becomes present again.
      const backToAuto = yield* presence.setPresence({ mode: "auto", autoAwayMinutes: 10 });
      assert.strictEqual(backToAuto.mode, "auto");
      assert.strictEqual(backToAuto.autoAwayMinutes, 10);
      assert.strictEqual(backToAuto.status, "present");
      assert.strictEqual((yield* Queue.take(events)).status, "present");

      yield* TestClock.adjust(Duration.minutes(10));
      assert.strictEqual((yield* Queue.take(events)).status, "away");
    }).pipe(
      Effect.scoped,
      Effect.provide(HumanPresenceService.layer.pipe(Layer.provideMerge(makeDbLayer()))),
    ),
  );

  it.effect("tracks global vs per-thread watermarks and persists them across SQLite restart", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(startTime));
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();

      const threadA = ThreadId.make("thread-alpha");
      const threadB = ThreadId.make("thread-beta");

      // First lifecycle: interact in thread A, then 5 minutes later in thread B.
      yield* Effect.gen(function* () {
        const presence = yield* HumanPresenceService.HumanPresence;
        yield* presence.start();

        yield* presence.recordHumanInteraction({ threadId: threadA });
        yield* TestClock.adjust(Duration.minutes(5));
        yield* presence.recordHumanInteraction({ threadId: threadB });

        const snapA = yield* presence.getThreadPresence(threadA);
        assert.strictEqual(snapA.lastHumanInteractionAt, "2026-12-19T10:05:00.000Z");
        assert.strictEqual(snapA.lastThreadHumanInteractionAt, "2026-12-19T10:00:00.000Z");

        const snapB = yield* presence.getThreadPresence(threadB);
        assert.strictEqual(snapB.lastHumanInteractionAt, "2026-12-19T10:05:00.000Z");
        assert.strictEqual(snapB.lastThreadHumanInteractionAt, "2026-12-19T10:05:00.000Z");

        // Watermark writes are coalesced and flushed cleanly on drain.
        yield* presence.drain;
      }).pipe(Effect.scoped, Effect.provide(HumanPresenceService.layer));

      const rows = yield* sql<{
        readonly scope_key: string;
        readonly last_human_interaction_at: string;
      }>`
        SELECT scope_key, last_human_interaction_at
        FROM orchestration_v2_human_presence
        ORDER BY scope_key
      `;
      assert.deepStrictEqual(rows, [
        { scope_key: "global", last_human_interaction_at: "2026-12-19T10:05:00.000Z" },
        { scope_key: "thread:thread-alpha", last_human_interaction_at: "2026-12-19T10:00:00.000Z" },
        { scope_key: "thread:thread-beta", last_human_interaction_at: "2026-12-19T10:05:00.000Z" },
      ]);

      // Advance 10 minutes (15m after last interaction -> still within 20m auto-away window).
      yield* TestClock.adjust(Duration.minutes(10));

      // Second lifecycle over the same SQLite database restores watermarks and arms remaining 5m timer.
      yield* Effect.gen(function* () {
        const presence = yield* HumanPresenceService.HumanPresence;
        yield* presence.start();

        const restoredA = yield* presence.getThreadPresence(threadA);
        assert.strictEqual(restoredA.status, "present");
        assert.strictEqual(restoredA.lastHumanInteractionAt, "2026-12-19T10:05:00.000Z");
        assert.strictEqual(restoredA.lastThreadHumanInteractionAt, "2026-12-19T10:00:00.000Z");

        const events = yield* Queue.unbounded<HumanPresenceSnapshot>();
        const changesStream = yield* presence.subscribeChanges;
        const watcher = yield* Effect.forkScoped(
          Stream.runForEach(changesStream, (snapshot) => Queue.offer(events, snapshot)),
          { startImmediately: true },
        );

        // Advance 5 minutes (15m since last interaction -> still present), then 5 more (20m -> away).
        yield* TestClock.adjust(Duration.minutes(5));
        assert.strictEqual((yield* presence.getSnapshot).status, "present");
        yield* TestClock.adjust(Duration.minutes(5));
        const away = yield* Queue.take(events);
        assert.strictEqual(away.status, "away");
        yield* Fiber.interrupt(watcher);
      }).pipe(Effect.scoped, Effect.provide(HumanPresenceService.layer));
    }).pipe(Effect.provide(makeDbLayer())),
  );

  it.effect(
    "re-arms auto-away timer without self-interruption when the timer wakes early (NTP skew)",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(startTime));
        yield* runMigrations();

        const underlyingClock = yield* Clock.Clock;
        let wallClockOffsetMs = 0;
        const skewedClock: Clock.Clock = {
          ...underlyingClock,
          currentTimeMillis: Effect.sync(
            () => underlyingClock.currentTimeMillisUnsafe() + wallClockOffsetMs,
          ),
          currentTimeMillisUnsafe: () =>
            underlyingClock.currentTimeMillisUnsafe() + wallClockOffsetMs,
          currentTimeNanos: Effect.sync(
            () => underlyingClock.currentTimeNanosUnsafe() + BigInt(wallClockOffsetMs) * 1_000_000n,
          ),
          currentTimeNanosUnsafe: () =>
            underlyingClock.currentTimeNanosUnsafe() + BigInt(wallClockOffsetMs) * 1_000_000n,
        };
        const skewedClockLayer = Layer.succeed(Clock.Clock, skewedClock);

        yield* Effect.gen(function* () {
          const presence = yield* HumanPresenceService.HumanPresence;
          yield* presence.start();

          const events = yield* Queue.unbounded<HumanPresenceSnapshot>();
          const changesStream = yield* presence.subscribeChanges;
          const watcher = yield* Effect.forkScoped(
            Stream.runForEach(changesStream, (snapshot) => Queue.offer(events, snapshot)),
            { startImmediately: true },
          );

          // Interact at 10:00 -> arms 20-minute sleep (wakes at monotonic 10:20).
          yield* presence.recordHumanInteraction({ threadId: ThreadId.make("thread-skew") });
          assert.strictEqual((yield* Queue.take(events)).status, "present");

          // Simulate wall-clock stepping backward 5 minutes before the sleep fires at 10:20.
          wallClockOffsetMs = -5 * 60_000;
          yield* TestClock.adjust(Duration.minutes(20));
          // Wall clock reads 10:15 (5m remaining), so status is still present and timer MUST re-arm for 5m.
          assert.strictEqual((yield* presence.getSnapshot).status, "present");

          // Advance the remaining 5 minutes -> re-armed timer MUST transition status to away.
          yield* TestClock.adjust(Duration.minutes(5));
          const away = yield* Queue.take(events);
          assert.strictEqual(away.status, "away");
          assert.strictEqual((yield* presence.getSnapshot).status, "away");
          yield* Fiber.interrupt(watcher);
        }).pipe(
          Effect.scoped,
          Effect.provideService(Clock.Clock, skewedClock),
          Effect.provide(HumanPresenceService.layer.pipe(Layer.provide(skewedClockLayer))),
        );
      }).pipe(Effect.provide(makeDbLayer())),
  );

  it.effect(
    "serializes concurrent setPresence and recordHumanInteraction without leaking timers",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(startTime));
        yield* runMigrations();

        const presence = yield* HumanPresenceService.HumanPresence;
        yield* presence.start();

        const events = yield* Queue.unbounded<HumanPresenceSnapshot>();
        const changesStream = yield* presence.subscribeChanges;
        const watcher = yield* Effect.forkScoped(
          Stream.runForEach(changesStream, (snapshot) => Queue.offer(events, snapshot)),
          { startImmediately: true },
        );

        const threadId = ThreadId.make("thread-concurrent");
        yield* presence.recordHumanInteraction({ threadId });
        assert.strictEqual((yield* Queue.take(events)).status, "present");

        // Race concurrent presence mode/timeout updates and human interactions.
        yield* Effect.all(
          [
            presence.setPresence({ mode: "auto", autoAwayMinutes: 5 }),
            presence.recordHumanInteraction({ threadId }),
            presence.setPresence({ mode: "auto", autoAwayMinutes: 10 }),
            presence.recordHumanInteraction({ threadId }),
          ],
          { concurrency: "unbounded" },
        );

        // Enforce final state deterministically so autoAwayMinutes = 10 and no stale 5m timer leaked.
        yield* presence.setPresence({ mode: "auto", autoAwayMinutes: 10 });
        yield* presence.recordHumanInteraction({ threadId });

        // At +6 minutes, a leaked 5-minute timer would have flipped status to away prematurely.
        yield* TestClock.adjust(Duration.minutes(6));
        assert.strictEqual((yield* presence.getSnapshot).status, "present");

        // At +10 minutes total, the single active 10-minute timer transitions status to away.
        yield* TestClock.adjust(Duration.minutes(4));
        assert.strictEqual((yield* presence.getSnapshot).status, "away");
        yield* Fiber.interrupt(watcher);
      }).pipe(
        Effect.scoped,
        Effect.provide(HumanPresenceService.layer.pipe(Layer.provideMerge(makeDbLayer()))),
      ),
  );
});

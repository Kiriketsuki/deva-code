import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import { type EventLoopReadings, layerWith, makeLagTracker } from "./EventLoopMonitor.ts";

describe("makeLagTracker", () => {
  it("reports a stall that starts right after an on-demand sample", () => {
    const lag = makeLagTracker(1_000, 0, () => 0);
    for (let now = 1_000; now <= 20_000; now += 1_000) lag.tick(now);
    // A connecting client samples, then the loop blocks until the scheduled sample runs.
    assert.strictEqual(lag.take(20_000).lagMs, 0);
    assert.strictEqual(lag.take(35_200).lagMs, 14_200);
    lag.tick(35_210);
    assert.strictEqual(lag.take(36_000).lagMs, 0);
  });

  it("keeps the free memory on both sides of the largest stall, not an earlier dip", () => {
    let free = 9;
    const lag = makeLagTracker(1_000, 0, () => free);
    const tick = (now: number, freeNow: number) => {
      free = freeNow;
      lag.tick(now);
    };
    tick(1_000, 1);
    tick(2_000, 8);
    tick(9_000, 3);
    tick(12_000, 2);
    assert.deepEqual(lag.take(13_000), { lagMs: 6_000, freeBefore: 8, freeAfter: 3 });
    assert.strictEqual(lag.take(14_000).lagMs, 0);
  });
});

describe("the log of server stops", () => {
  it.effect("tells how much memory was free around a stop", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "deva-stalls-" });
      const filePath = `${directory}/event-loop-stalls.ndjson`;
      const readings: EventLoopReadings = {
        delayMaxMs: 3_000,
        activeMs: 4_000,
        utilization: 0.5,
        usage: {
          userCPUTime: 0,
          systemCPUTime: 0,
          majorPageFault: 0,
          minorPageFault: 0,
          involuntaryContextSwitches: 0,
        },
        rssBytes: 500 * 1024 ** 2,
        heapUsedBytes: 0,
        freeMemoryBeforeBytes: 1536 * 1024 ** 2,
        freeMemoryAfterBytes: 1024 ** 3,
        totalMemoryBytes: 32 * 1024 ** 3,
        elapsedMs: 30_000,
        loadAverage: undefined,
        cpuCount: 8,
      };
      yield* TestClock.adjust("1 minute").pipe(
        Effect.provide(
          layerWith(Effect.succeed(Effect.succeed(readings)), { filePath, maxBytes: 1024 }),
        ),
      );
      const line = JSON.parse((yield* fileSystem.readFileString(filePath)).trim());
      assert.strictEqual(line.freeMemoryBeforeMb, 1536);
      assert.strictEqual(line.freeMemoryAfterMb, 1024);
      assert.strictEqual(line.totalMemoryMb, 32 * 1024);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ShellSnapshot,
} from "@deva/contracts";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import { ORCHESTRATION_CACHE_SCHEMA_VERSION } from "../platform/orchestrationCache.ts";
import { makeStoredShellSnapshotEncoder } from "../platform/shellCacheEncoding.ts";
import { runCachePersistence } from "./cachePersistence.ts";

const NOW = DateTime.makeUnsafe("2026-07-29T12:00:00.000Z");
const PROVIDER_INSTANCE_ID = ProviderInstanceId.make("codex");

const threadRow = (index: number): OrchestrationV2ShellSnapshot["threads"][number] => {
  const id = ThreadId.make(`thread-${index}`);
  return {
    id,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: PROVIDER_INSTANCE_ID,
    modelSelection: { instanceId: PROVIDER_INSTANCE_ID, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "mobile",
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: NOW,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
};

// In the Android background a host timer can take 250 ms, so a first save of many rows is slow.
it.effect("completes a slow save while a row changes each second", () =>
  Effect.gen(function* () {
    const encode = makeStoredShellSnapshotEncoder({ yieldToHost: Effect.sleep("250 millis") });
    const queue = yield* Queue.sliding<OrchestrationV2ShellSnapshot>(1);
    const saves: Array<{ readonly at: number; readonly sequence: number }> = [];
    yield* runCachePersistence(queue, (snapshot) =>
      Effect.gen(function* () {
        yield* encode({
          schemaVersion: ORCHESTRATION_CACHE_SCHEMA_VERSION,
          environmentId: EnvironmentId.make("environment-1"),
          snapshot,
        });
        saves.push({
          at: yield* Clock.currentTimeMillis,
          sequence: snapshot.snapshotSequence,
        });
      }),
    ).pipe(Effect.forkScoped);

    let snapshot: OrchestrationV2ShellSnapshot = {
      schemaVersion: 1,
      snapshotSequence: 0,
      projects: [],
      threads: Array.from({ length: 1_500 }, (_, index) => threadRow(index)),
      archivedThreads: [],
    };
    yield* Queue.offer(queue, snapshot);
    for (let second = 1; second <= 40; second++) {
      yield* TestClock.adjust("1 second");
      snapshot = {
        ...snapshot,
        snapshotSequence: second,
        threads: snapshot.threads.with(second, { ...threadRow(second), title: `Turn ${second}` }),
      };
      yield* Queue.offer(queue, snapshot);
    }

    // 500 ms before the first save, then 47 yields for 1,500 new rows.
    expect(saves[0]).toEqual({ at: 500 + 47 * 250, sequence: 0 });
    // Each later save encodes only the changed rows and takes the newest snapshot.
    expect(saves.slice(1)).toEqual([
      { at: 22_500, sequence: 22 },
      { at: 32_750, sequence: 32 },
    ]);
  }),
);

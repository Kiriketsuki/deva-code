import { assert, it } from "@effect/vitest";
import {
  HandheldCompactionId,
  HandheldCompactionSession,
  ProviderThreadId,
  ThreadId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as HandheldCompactionStore from "./HandheldCompactionStore.ts";

const threadId = ThreadId.make("thread-handheld-store");
const session = Schema.decodeSync(HandheldCompactionSession)({
  id: HandheldCompactionId.make("hc:store"),
  threadId,
  providerThreadId: ProviderThreadId.make("pt-store"),
  status: "paused_for_compaction",
  triggerReason: "manual",
  awayModePaused: false,
  usage: {
    usedTokens: 1_000,
    maxTokens: 10_000,
    autoCompactThreshold: null,
    triggerThresholdTokens: null,
    source: "provider_turn",
  },
  items: [],
  sections: [],
  userNotes: "",
  estimatedReseedTokens: 0,
  extractionError: null,
  reseedRunId: null,
  reseedError: null,
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
});

// Each provide builds a fresh store over the same database, as a server restart does.
const freshStore = Effect.service(HandheldCompactionStore.HandheldCompactionStore).pipe(
  Effect.provide(HandheldCompactionStore.layer),
);

it.effect("keeps the paused threads in memory and reloads them in a new store", () =>
  Effect.gen(function* () {
    const first = yield* freshStore;
    assert.isFalse(yield* first.isPaused(threadId));
    yield* first.upsert(session);
    assert.isTrue(yield* first.isPaused(threadId));

    const second = yield* freshStore;
    assert.isTrue(yield* second.isPaused(threadId));
    assert.isTrue(yield* second.delete(threadId));
    assert.isFalse(yield* second.isPaused(threadId));

    const third = yield* freshStore;
    assert.isFalse(yield* third.isPaused(threadId));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

import { expect, it } from "@effect/vitest";
import {
  DEFAULT_QUOTA_CRUNCH_POLICY,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type FallbackRerouteEvent,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";
import * as PriorityQuotaService from "./PriorityQuotaService.ts";

const settings = ServerSettings.layerTest();
const testLayer = PriorityQuotaService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      SqlitePersistence.layerMemory,
      settings,
      QuotaHealthService.layer.pipe(
        Layer.provide(Layer.merge(ProviderRegistry.layerEmpty, settings)),
      ),
    ),
  ),
);
const createdAt = "2026-01-01T00:00:00.000Z";
const event: FallbackRerouteEvent = {
  id: "reroute",
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  fromProviderInstanceId: ProviderInstanceId.make("codex"),
  toProviderInstanceId: ProviderInstanceId.make("claudeAgent"),
  fromModel: null,
  toModel: "opus",
  quotaKind: "credits_exhausted",
  mode: "suggest",
  status: "suggested",
  reason: "No credits",
  decisionId: null,
  createdAt,
};

it.effect("migrates an empty database, upserts and clears each scope independently", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(createdAt));
    const service = yield* PriorityQuotaService.PriorityQuotaService;
    expect(yield* service.getState()).toEqual({
      providers: [],
      crunchActive: false,
      crunchPolicy: DEFAULT_QUOTA_CRUNCH_POLICY,
      groupPriorities: [],
      recentReroutes: [],
      updatedAt: createdAt,
    });
    const group = { scopeKind: "group", scopeId: "main", priority: "P1" } as const;
    const subgroup = {
      scopeKind: "subgroup",
      scopeId: "sub",
      parentGroupId: "main",
      priority: "hold",
    } as const;
    yield* service.setGroupPriority(group);
    yield* service.setGroupPriority(subgroup);
    yield* service.setGroupPriority({ ...group, priority: "P0" });
    expect(yield* service.listGroupPriorities()).toEqual([
      { ...group, priority: "P0", parentGroupId: null, updatedAt: createdAt },
      { ...subgroup, updatedAt: createdAt },
    ]);
    yield* service.setGroupPriority({ ...subgroup, priority: null });
    expect((yield* service.getState()).groupPriorities).toHaveLength(1);
    yield* service.setGroupPriority({ ...group, priority: null });
    expect(yield* service.listGroupPriorities()).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("bounds snapshots without truncating the priorities used in recovery", () =>
  Effect.gen(function* () {
    const service = yield* PriorityQuotaService.PriorityQuotaService;
    for (let index = 0; index < 501; index++) {
      yield* service.setGroupPriority({
        scopeKind: "group",
        scopeId: String(index),
        priority: "P1",
      });
    }
    for (let index = 0; index < 21; index++) {
      yield* service.recordRerouteEvent({
        ...event,
        id: String(index),
        runId: RunId.make("run-" + index),
      });
    }
    expect(yield* service.listGroupPriorities()).toHaveLength(501);
    const state = yield* service.getState();
    expect(state.groupPriorities).toHaveLength(500);
    expect(state.recentReroutes).toHaveLength(20);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("publishes snapshots and keeps reroute decisions final across duplicate delivery", () =>
  Effect.gen(function* () {
    const service = yield* PriorityQuotaService.PriorityQuotaService;
    expect(yield* service.getRerouteEvent(event.id)).toBeNull();
    const snapshots = yield* service.subscribe().pipe(
      Stream.take(3),
      Stream.tap((state) =>
        Effect.gen(function* () {
          if (state.recentReroutes.length === 0) yield* service.recordRerouteEvent(event);
          else if (state.recentReroutes[0]?.status === "suggested")
            expect(yield* service.markRerouteApplied(event.id)).toBe(true);
        }),
      ),
      Stream.runCollect,
    );
    expect(snapshots.map((s) => s.recentReroutes[0]?.status)).toEqual([
      undefined,
      "suggested",
      "applied",
    ]);
    yield* service.recordRerouteEvent(event);
    expect(yield* service.dismissRerouteEvent(event.id)).toBe(false);
    expect(yield* service.getRerouteEvent(event.id)).toEqual({ ...event, status: "applied" });
    const second = { ...event, id: "second", createdAt: "2026-01-01T00:05:00.000Z" };
    yield* service.recordRerouteEvent(second);
    expect(yield* service.dismissRerouteEvent(second.id)).toBe(true);
    expect(yield* service.markRerouteApplied(second.id)).toBe(false);
    expect((yield* service.getState()).recentReroutes).toEqual([
      { ...second, status: "dismissed" },
      { ...event, status: "applied" },
    ]);
  }).pipe(Effect.provide(testLayer)),
);

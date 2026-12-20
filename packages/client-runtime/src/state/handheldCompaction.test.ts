import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  HANDHELD_COMPACTION_CHECKLIST_CATEGORIES,
  HandheldCompactionId,
  ThreadId,
  WS_METHODS,
  type HandheldCompactionChecklistItem,
  type HandheldCompactionSession,
} from "@deva/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import {
  handheldCompactionCategoryLabel,
  handheldCompactionStatusLabel,
} from "../contractLabels.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  countSelectedChecklistItems,
  createHandheldCompactionEnvironmentAtoms,
  estimatePostReseedSavings,
  groupChecklistItemsByCategory,
  handheldCompactionClosesComposer,
  isHandheldCompactionActive,
  isPausedForCompaction,
} from "./handheldCompaction.ts";

const now = DateTime.makeUnsafe("2026-12-19T00:00:00.000Z");

function makeSession(
  overrides: Partial<HandheldCompactionSession> = {},
): HandheldCompactionSession {
  return {
    id: HandheldCompactionId.make("hc-1"),
    threadId: ThreadId.make("thread-1"),
    providerThreadId: null,
    status: "paused_for_compaction",
    triggerReason: "manual",
    awayModePaused: false,
    usage: {
      usedTokens: 100_000,
      maxTokens: 200_000,
      autoCompactThreshold: 160_000,
      triggerThresholdTokens: 136_000,
      source: "provider_turn",
    },
    items: [
      {
        id: "item-1",
        category: "goal",
        text: "Ship handheld compaction UI",
        checked: true,
        source: "extracted",
        tokenEstimate: 1_000,
      },
      {
        id: "item-2",
        category: "file",
        text: "apps/web/src/components/chat/HandheldCompactionSheet.tsx",
        checked: false,
        source: "extracted",
        tokenEstimate: 500,
      },
      {
        id: "item-3",
        category: "goal",
        text: "Preserve inverse Resume action",
        checked: true,
        source: "manual",
        tokenEstimate: 2_000,
      },
    ],
    sections: [
      {
        providerKey: "workspace_diff",
        title: "Working tree summary",
        priority: 10,
        markdown: "2 modified files",
        included: true,
        required: true,
        tokenEstimate: 2_000,
      },
      {
        providerKey: "recent_errors",
        title: "Recent errors",
        priority: 20,
        markdown: "none",
        included: false,
        tokenEstimate: 1_000,
      },
    ],
    userNotes: "",
    estimatedReseedTokens: 5_000,
    extractionError: null,
    reseedRunId: null,
    reseedError: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("handheldCompaction client-runtime state", () => {
  it("classifies session statuses and composer gating", () => {
    const extracting = makeSession({ status: "extracting" });
    const paused = makeSession({ status: "paused_for_compaction" });
    const reseeding = makeSession({ status: "reseeding" });
    const failed = makeSession({ status: "failed" });

    expect(isHandheldCompactionActive(null)).toBe(false);
    expect(isHandheldCompactionActive(undefined)).toBe(false);
    expect(isHandheldCompactionActive(extracting)).toBe(true);

    expect(isPausedForCompaction(null)).toBe(false);
    expect(isPausedForCompaction(extracting)).toBe(false);
    expect(isPausedForCompaction(paused)).toBe(true);
    expect(isPausedForCompaction(reseeding)).toBe(false);
    expect(isPausedForCompaction(failed)).toBe(false);

    expect(handheldCompactionClosesComposer(null)).toBe(false);
    expect(handheldCompactionClosesComposer(extracting)).toBe(false);
    expect(handheldCompactionClosesComposer(paused)).toBe(true);
    expect(handheldCompactionClosesComposer(reseeding)).toBe(true);
    expect(handheldCompactionClosesComposer(failed)).toBe(false);
  });

  it("groups checklist items in canonical category order and counts checked items", () => {
    const session = makeSession();
    const groups = groupChecklistItemsByCategory(session.items);

    expect(groups.map((group) => group.category)).toEqual(HANDHELD_COMPACTION_CHECKLIST_CATEGORIES);
    expect(groups[0]).toMatchObject({
      category: "goal",
      checkedCount: 2,
      totalCount: 2,
    });
    expect(groups.find((group) => group.category === "file")).toMatchObject({
      category: "file",
      checkedCount: 0,
      totalCount: 1,
    });
    expect(groups.find((group) => group.category === "constraint")).toMatchObject({
      category: "constraint",
      checkedCount: 0,
      totalCount: 0,
    });
    expect(countSelectedChecklistItems(session.items)).toBe(2);
    expect(countSelectedChecklistItems([] as ReadonlyArray<HandheldCompactionChecklistItem>)).toBe(
      0,
    );
  });

  it("estimates post-reseed savings dynamically from checked items, included sections, and notes", () => {
    const session = makeSession({
      usage: {
        usedTokens: 100_000,
        maxTokens: 200_000,
        autoCompactThreshold: 160_000,
        triggerThresholdTokens: 136_000,
        source: "provider_turn",
      },
      userNotes: "Keep test coverage green.",
    });

    const savings = estimatePostReseedSavings(session);
    // Checked items: 1000 + 2000 = 3000; included section: 2000; notes: ceil(25/4) = 7 -> 5007
    expect(savings.currentTokens).toBe(100_000);
    expect(savings.estimatedReseedTokens).toBe(5_007);
    expect(savings.savedTokens).toBe(94_993);
    expect(savings.savedPercent).toBe(95);
    expect(savings.reseedRatio).toBeCloseTo(0.05007, 4);

    const zeroUsage = estimatePostReseedSavings(
      makeSession({
        usage: {
          usedTokens: 0,
          maxTokens: null,
          autoCompactThreshold: null,
          triggerThresholdTokens: null,
          source: "unknown",
        },
      }),
    );
    expect(zeroUsage.savedTokens).toBe(0);
    expect(zeroUsage.savedPercent).toBe(0);
    expect(zeroUsage.reseedRatio).toBe(0);
  });

  it("exposes translatable labels for all categories and statuses", () => {
    for (const category of HANDHELD_COMPACTION_CHECKLIST_CATEGORIES) {
      expect(handheldCompactionCategoryLabel(category).length).toBeGreaterThan(0);
    }
    expect(handheldCompactionStatusLabel("extracting")).toBe("Extracting checklist");
    expect(handheldCompactionStatusLabel("paused_for_compaction")).toBe("Paused for compaction");
    expect(handheldCompactionStatusLabel("reseeding")).toBe("Reseeding context");
    expect(handheldCompactionStatusLabel("failed")).toBe("Compaction failed");
  });

  it.effect("streams session updates and wires operate-scoped RPC commands", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("env-1");
      const threadId = ThreadId.make("thread-1");
      const streamQueue = yield* Queue.unbounded<HandheldCompactionSession | null>();
      const client = {
        [WS_METHODS.handheldCompactionSubscribe]: () => Stream.fromQueue(streamQueue),
      } as unknown as RpcSession["client"];
      const supervisor = EnvironmentSupervisor.of({
        target: { environmentId, label: "Local" },
        session: yield* SubscriptionRef.make(Option.some({ client })),
      } as unknown as EnvironmentSupervisor["Service"]);
      const environment = EnvironmentRegistry.of({
        followStream: (_id, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor, supervisor),
      } as Pick<EnvironmentRegistry["Service"], "followStream"> as EnvironmentRegistry["Service"]);

      const atoms = createHandheldCompactionEnvironmentAtoms(
        Atom.runtime(Layer.succeed(EnvironmentRegistry, environment)),
      );
      expect(atoms.start.requiredScopes()).toContain(AuthOrchestrationOperateScope);
      expect(atoms.retryExtract.requiredScopes()).toContain(AuthOrchestrationOperateScope);
      expect(atoms.mutate.requiredScopes()).toContain(AuthOrchestrationOperateScope);
      expect(atoms.confirmReseed.requiredScopes()).toContain(AuthOrchestrationOperateScope);
      expect(atoms.cancel.requiredScopes()).toContain(AuthOrchestrationOperateScope);

      const registry = yield* Effect.acquireRelease(
        Effect.sync(() => AtomRegistry.make()),
        (current) => Effect.sync(() => current.dispose()),
      );
      const received = yield* Queue.unbounded<HandheldCompactionSession | null>();
      const unmount = registry.subscribe(
        atoms.session({ environmentId, input: { threadId } }),
        (result) => {
          if (AsyncResult.isSuccess(result)) {
            Queue.offerUnsafe(received, result.value);
          }
        },
      );
      const session = makeSession();
      yield* Queue.offer(streamQueue, session);
      expect(yield* Queue.take(received)).toEqual(session);

      yield* Queue.offer(streamQueue, null);
      expect(yield* Queue.take(received)).toBeNull();
      unmount();
    }).pipe(Effect.scoped),
  );
});

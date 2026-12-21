import {
  CoordinatorDecisionId,
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  CoordinatorWaitId,
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  type CoordinatorDecisionItem,
  type CoordinatorNeedsYouItem,
  type CoordinatorWaitItem,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  coordinatorQueueBadges,
  formatQueueBadgeCount,
  isCoordinatorQueueConflictError,
  isSafeExternalUrl,
  mergeScopedSnapshots,
  needsYouPriorityVariant,
  sortDecisionItems,
  sortNeedsYouItems,
  sortWaitItems,
  steerStatusPresentation,
  threadQueueTabDotTone,
  threadQueueTabStatus,
  waitStatusVariant,
} from "./coordinatorQueues.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const THREAD_1 = ThreadId.make("thread-1");
const THREAD_2 = ThreadId.make("thread-2");

function makeNeedsYou(
  overrides: Omit<Partial<CoordinatorNeedsYouItem>, "id"> & { id: string },
): CoordinatorNeedsYouItem {
  return {
    id: CoordinatorNeedsYouId.make(overrides.id),
    threadId: overrides.threadId ?? THREAD_1,
    projectId: null,
    title: overrides.title ?? "Decision title",
    summary: overrides.summary ?? "Summary",
    category: overrides.category ?? "architecture",
    priority: overrides.priority ?? "normal",
    options: overrides.options ?? [],
    allowCustomAnswer: overrides.allowCustomAnswer ?? true,
    defaultTaken: overrides.defaultTaken ?? null,
    visualArtifact: overrides.visualArtifact ?? null,
    status: overrides.status ?? "open",
    chosenOptionId: overrides.chosenOptionId ?? null,
    humanNote: overrides.humanNote ?? null,
    steerStatus: overrides.steerStatus ?? "none",
    steerDelivery: overrides.steerDelivery ?? null,
    steerRunId: overrides.steerRunId ?? null,
    steerError: overrides.steerError ?? null,
    createdAt: overrides.createdAt ?? IsoDateTime.make("2026-12-18T10:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-12-18T10:00:00.000Z"),
    resolvedAt: overrides.resolvedAt ?? null,
  };
}

function makeWait(
  overrides: Omit<Partial<CoordinatorWaitItem>, "id"> & { id: string },
): CoordinatorWaitItem {
  return {
    id: CoordinatorWaitId.make(overrides.id),
    threadId: overrides.threadId ?? THREAD_1,
    projectId: null,
    label: overrides.label ?? "Wait label",
    kind: overrides.kind ?? "pr",
    targetKey: overrides.targetKey ?? "pr:1",
    targetThreadId: overrides.targetThreadId ?? null,
    targetUrl: overrides.targetUrl ?? null,
    summary: overrides.summary ?? null,
    status: overrides.status ?? "open",
    wakeOnResolve: overrides.wakeOnResolve ?? true,
    resolutionSummary: overrides.resolutionSummary ?? null,
    resolvedByEventId: overrides.resolvedByEventId ?? null,
    wakeStatus: overrides.wakeStatus ?? "none",
    wakeError: overrides.wakeError ?? null,
    createdAt: overrides.createdAt ?? IsoDateTime.make("2026-12-18T10:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-12-18T10:00:00.000Z"),
    resolvedAt: overrides.resolvedAt ?? null,
  };
}

function makeDecision(
  overrides: Omit<Partial<CoordinatorDecisionItem>, "id"> & { id: string },
): CoordinatorDecisionItem {
  return {
    id: CoordinatorDecisionId.make(overrides.id),
    threadId: overrides.threadId ?? THREAD_1,
    projectId: null,
    sourceNeedsYouId: null,
    actor: overrides.actor ?? "agent",
    category: overrides.category ?? "architecture",
    title: overrides.title ?? "Decision",
    chosenOption: overrides.chosenOption ?? "Option A",
    rationale: overrides.rationale ?? "Because A is simplest",
    alternatives: overrides.alternatives ?? ["Option B"],
    reversible: overrides.reversible ?? true,
    visualArtifact: overrides.visualArtifact ?? null,
    status: overrides.status ?? "active",
    version: overrides.version ?? 1,
    overrideChoice: overrides.overrideChoice ?? null,
    overrideNote: overrides.overrideNote ?? null,
    overriddenAt: overrides.overriddenAt ?? null,
    steerStatus: overrides.steerStatus ?? "none",
    steerDelivery: overrides.steerDelivery ?? null,
    steerRunId: overrides.steerRunId ?? null,
    steerError: overrides.steerError ?? null,
    createdAt: overrides.createdAt ?? IsoDateTime.make("2026-12-18T10:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-12-18T10:00:00.000Z"),
  };
}

describe("coordinatorQueues.logic", () => {
  it("sorts Needs You items by open state, priority, then recency", () => {
    const sorted = sortNeedsYouItems([
      {
        environmentId: ENV_A,
        item: makeNeedsYou({
          id: "resolved-urgent",
          priority: "urgent",
          status: "resolved",
          updatedAt: IsoDateTime.make("2026-12-18T12:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_A,
        item: makeNeedsYou({
          id: "open-low",
          priority: "low",
          updatedAt: IsoDateTime.make("2026-12-18T12:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_A,
        item: makeNeedsYou({
          id: "open-high-older",
          priority: "high",
          updatedAt: IsoDateTime.make("2026-12-18T09:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_A,
        item: makeNeedsYou({
          id: "open-high-newer",
          priority: "high",
          updatedAt: IsoDateTime.make("2026-12-18T11:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_A,
        item: makeNeedsYou({
          id: "open-urgent",
          priority: "urgent",
          updatedAt: IsoDateTime.make("2026-12-18T08:00:00.000Z"),
        }),
      },
    ]);

    expect(sorted.map((entry) => entry.item.id)).toEqual([
      "open-urgent",
      "open-high-newer",
      "open-high-older",
      "open-low",
      "resolved-urgent",
    ]);
  });

  it("sorts waits with open items first and decisions newest first", () => {
    const waits = sortWaitItems([
      {
        environmentId: ENV_A,
        item: makeWait({
          id: "wait-resolved",
          status: "resolved",
          updatedAt: IsoDateTime.make("2026-12-18T12:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_A,
        item: makeWait({
          id: "wait-open-old",
          status: "open",
          updatedAt: IsoDateTime.make("2026-12-18T09:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_A,
        item: makeWait({
          id: "wait-open-new",
          status: "open",
          updatedAt: IsoDateTime.make("2026-12-18T11:00:00.000Z"),
        }),
      },
    ]);
    expect(waits.map((entry) => entry.item.id)).toEqual([
      "wait-open-new",
      "wait-open-old",
      "wait-resolved",
    ]);

    const decisions = sortDecisionItems([
      {
        environmentId: ENV_A,
        item: makeDecision({
          id: "dec-old",
          updatedAt: IsoDateTime.make("2026-12-18T09:00:00.000Z"),
        }),
      },
      {
        environmentId: ENV_A,
        item: makeDecision({
          id: "dec-new",
          updatedAt: IsoDateTime.make("2026-12-18T12:00:00.000Z"),
        }),
      },
    ]);
    expect(decisions.map((entry) => entry.item.id)).toEqual(["dec-new", "dec-old"]);
  });

  it("formats badge counts, priority variants, steer presentation, and conflict detection", () => {
    expect(formatQueueBadgeCount(0)).toBeNull();
    expect(formatQueueBadgeCount(7)).toBe("7");
    expect(formatQueueBadgeCount(120)).toBe("99+");

    expect(needsYouPriorityVariant("urgent")).toBe("destructive");
    expect(needsYouPriorityVariant("high")).toBe("warning");
    expect(needsYouPriorityVariant("normal")).toBe("info");
    expect(needsYouPriorityVariant("low")).toBe("secondary");

    expect(steerStatusPresentation("none")).toEqual({
      showBadge: false,
      canRetry: false,
      variant: "secondary",
    });
    expect(steerStatusPresentation("failed")).toEqual({
      showBadge: true,
      canRetry: true,
      variant: "error",
    });
    expect(steerStatusPresentation("sent")).toEqual({
      showBadge: true,
      canRetry: false,
      variant: "success",
    });

    expect(
      isCoordinatorQueueConflictError(
        new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: "ny-1",
          reason: "Already resolved",
        }),
      ),
    ).toBe(true);
    expect(isCoordinatorQueueConflictError(new Error("other"))).toBe(false);

    expect(isSafeExternalUrl("https://github.com/org/repo/pull/42")).toBe(true);
    expect(isSafeExternalUrl("http://localhost:3000")).toBe(true);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("not a url")).toBe(false);

    expect(threadQueueTabStatus(null)).toBeNull();
    expect(threadQueueTabStatus({ openNeedsYou: 0, openWaits: 0, activeDecisions: 2 })).toBeNull();
    expect(threadQueueTabStatus({ openNeedsYou: 0, openWaits: 1, activeDecisions: 0 })).toBe(
      "waiting",
    );
    expect(threadQueueTabStatus({ openNeedsYou: 1, openWaits: 3, activeDecisions: 0 })).toBe(
      "needs_you",
    );
  });

  it("merges snapshots across environments with aggregate counts", () => {
    const merged = mergeScopedSnapshots([
      {
        environmentId: ENV_A,
        snapshot: {
          sequence: 1,
          counts: { openNeedsYou: 1, openWaits: 1, activeDecisions: 1 },
          needsYou: [makeNeedsYou({ id: "ny-a", priority: "normal", threadId: THREAD_1 })],
          waits: [makeWait({ id: "w-a", threadId: THREAD_1 })],
          decisions: [makeDecision({ id: "d-a", threadId: THREAD_1 })],
        },
      },
      {
        environmentId: ENV_B,
        snapshot: {
          sequence: 2,
          counts: { openNeedsYou: 1, openWaits: 0, activeDecisions: 1 },
          needsYou: [makeNeedsYou({ id: "ny-b", priority: "urgent", threadId: THREAD_2 })],
          waits: [],
          decisions: [
            makeDecision({
              id: "d-b",
              threadId: THREAD_2,
              updatedAt: IsoDateTime.make("2026-12-18T11:00:00.000Z"),
            }),
          ],
        },
      },
    ]);

    expect(merged.counts).toEqual({
      openNeedsYou: 2,
      openWaits: 1,
      activeDecisions: 2,
    });
    expect(merged.counts).not.toHaveProperty("attentionTotal");
    expect(merged.needsYou.map((entry) => entry.item.id)).toEqual(["ny-b", "ny-a"]);
    expect(merged.decisions.map((entry) => entry.item.id)).toEqual(["d-b", "d-a"]);
    expect(merged.waits.map((entry) => entry.item.id)).toEqual(["w-a"]);
  });

  describe("split attention badges", () => {
    it("gives waits only a muted wait badge and no Needs You badge", () => {
      expect(coordinatorQueueBadges({ openNeedsYou: 0, openWaits: 4 })).toEqual({
        needsYou: null,
        waits: "4",
      });
      expect(threadQueueTabDotTone("waiting")).toBe("muted");
      expect(waitStatusVariant("open")).not.toMatch(/warning|destructive|error/);
    });

    it("gives Needs You items only the red badge", () => {
      expect(coordinatorQueueBadges({ openNeedsYou: 2, openWaits: 0 })).toEqual({
        needsYou: "2",
        waits: null,
      });
      expect(threadQueueTabDotTone("needs_you")).toBe("urgent");
    });

    it("keeps both counts apart when both are open", () => {
      expect(coordinatorQueueBadges({ openNeedsYou: 3, openWaits: 120 })).toEqual({
        needsYou: "3",
        waits: "99+",
      });
    });

    it("shows no badge when nothing is open", () => {
      expect(coordinatorQueueBadges({ openNeedsYou: 0, openWaits: 0 })).toEqual({
        needsYou: null,
        waits: null,
      });
      expect(coordinatorQueueBadges(null)).toEqual({ needsYou: null, waits: null });
      expect(threadQueueTabDotTone(null)).toBeNull();
    });
  });
});

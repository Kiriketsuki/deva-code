import { describe, it, expect } from "@effect/vitest";
import {
  ProviderInstanceId,
  ProviderDriverKind,
  ThreadId,
  DEFAULT_QUOTA_CRUNCH_POLICY,
  DEFAULT_SERVER_SETTINGS,
  type FallbackRerouteEvent,
  type ProviderQuotaSnapshot,
} from "@deva/contracts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  badgeSource,
  groupPriorityInput,
  threadPriority,
  crunchSummary,
  newReroutes,
  priorityFromAction,
} from "./priorityQuota.ts";
import { quotaDraft, quotaPatch, quotaSections } from "./quotaEditor.ts";

const now = "2026-06-20T00:00:00.000Z";
const from = ProviderInstanceId.make("codex");
const to = ProviderInstanceId.make("pi");
describe("priority quota presentation", () => {
  it("hides the implicit default and distinguishes inherited priority from explicit P2", () => {
    const parent = { ...v2ThreadShell, id: ThreadId.make("parent"), priority: "P0" as const };
    const child = {
      ...v2ThreadShell,
      lineage: { ...v2ThreadShell.lineage, parentThreadId: parent.id },
    };
    const parents = new Map([[parent.id, parent]]);
    expect(threadPriority(v2ThreadShell, [], parents)).toBeNull();
    expect(threadPriority(child, [], parents)).toEqual({ priority: "P0", source: "parent" });
    const grouped = { ...child, group: { id: "child", parentGroupId: "team", name: "Child" } };
    const groups = [
      {
        scopeKind: "group" as const,
        scopeId: "team",
        parentGroupId: null,
        priority: "P3" as const,
        updatedAt: now,
      },
    ];
    expect(threadPriority(grouped, groups, parents)).toEqual({ priority: "P3", source: "group" });
    expect(threadPriority({ ...grouped, priority: "P2" }, groups, parents)).toEqual({
      priority: "P2",
      source: "explicit",
    });
    const subgroup = groupPriorityInput(grouped.group, "hold");
    expect(subgroup).toEqual({
      scopeId: "child",
      scopeKind: "subgroup",
      parentGroupId: "team",
      priority: "hold",
    });
    expect(groupPriorityInput(grouped.group, null)).toEqual({ ...subgroup, priority: null });
    expect(groupPriorityInput({ id: "team", name: "Team" }, "P0")).toEqual({
      scopeId: "team",
      scopeKind: "group",
      parentGroupId: null,
      priority: "P0",
    });
    expect(badgeSource("subgroup")).toBe("Inherited from subgroup");
    expect(priorityFromAction("priority:clear")).toBeNull();
    expect(priorityFromAction("pin")).toBeUndefined();
  });
  it("shows only constrained providers and never lists held work as allowed", () => {
    const provider: ProviderQuotaSnapshot = {
      providerInstanceId: from,
      driverKind: ProviderDriverKind.make("codex"),
      displayName: null,
      quotaStatus: "low",
      remainingPct: 7,
      resetsAt: now,
      healthyPoolAccounts: 0,
      totalPoolAccounts: 0,
      source: "direct",
      crunchActive: true,
      groups: [],
      checkedAt: now,
    };
    const snapshot = {
      crunchActive: true,
      crunchPolicy: { ...DEFAULT_QUOTA_CRUNCH_POLICY, allowedPriorities: ["P1", "hold"] as const },
      providers: [provider, { ...provider, providerInstanceId: to, crunchActive: false }],
      groupPriorities: [],
      recentReroutes: [],
      updatedAt: now,
    };
    expect(crunchSummary(snapshot)).toEqual({ providers: [provider], allowed: ["P1"] });
    expect(crunchSummary({ ...snapshot, crunchActive: false })).toBeNull();
  });
  it("restores outstanding suggestions without replaying history or repeating a toast", () => {
    const suggestion: FallbackRerouteEvent = {
      id: "1",
      threadId: v2ThreadShell.id,
      runId: null,
      fromProviderInstanceId: from,
      toProviderInstanceId: to,
      fromModel: null,
      toModel: null,
      mode: "suggest",
      status: "suggested",
      quotaKind: "credits_exhausted",
      reason: "No credits",
      decisionId: null,
      createdAt: now,
    };
    const applied = { ...suggestion, status: "applied" as const };
    const history = [suggestion, { ...applied, id: "2" }];
    expect(newReroutes(null, history)).toEqual([suggestion]);
    expect(newReroutes(history, history)).toEqual([]);
    expect(
      newReroutes(history, [applied, { ...suggestion, id: "3", status: "dismissed" }]),
    ).toEqual([applied]);
  });
  it("keeps the model with its hop after reordering and validates policy edits", () => {
    let draft = quotaDraft({
      ...DEFAULT_SERVER_SETTINGS,
      providerFallbackChains: [
        {
          id: "fallback",
          label: "Fallback",
          mode: "suggest",
          maxWaitMinutes: 3,
          hops: [{ providerInstanceId: from, model: "model-a" }, { providerInstanceId: to }],
        },
      ],
    });
    const sections = quotaSections(
      draft,
      (next) => {
        draft = next;
      },
      DEFAULT_SERVER_SETTINGS,
      [from, to],
      () => "new",
    );
    const down = sections
      .flatMap((section) => section.controls)
      .find((control) => control.label === "Move down");
    if (down?.kind === "action") down.run();
    expect(quotaPatch(draft)?.providerFallbackChains?.[0]?.hops).toEqual([
      { providerInstanceId: to },
      { providerInstanceId: from, model: "model-a" },
    ]);
    expect(quotaPatch({ ...draft, threshold: "101" })).toBeNull();
    expect(quotaPatch({ ...draft, limit: "0" })).toBeNull();
  });
});

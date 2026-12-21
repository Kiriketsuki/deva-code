import { expect, it } from "@effect/vitest";
import {
  DEFAULT_QUOTA_CRUNCH_POLICY,
  ServerSettings,
  ServerSettingsPatch,
  type GroupPriorityEntry,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import {
  compareRecoveryCandidates,
  isPriorityAllowedInCrunch,
  resolveEffectivePriority,
} from "./priorityQuota.ts";

it("resolves the next inherited value after each override clears", () => {
  const group = { id: "sub", name: "Subgroup", parentGroupId: "main", priority: "P3" } as const;
  const parentEffectivePriority = "hold";
  const updatedAt = "2026-01-01T00:00:00Z";
  const groupPriorities: GroupPriorityEntry[] = [
    { scopeKind: "group", scopeId: "main", parentGroupId: null, priority: "P1", updatedAt },
    { scopeKind: "subgroup", scopeId: "sub", parentGroupId: "main", priority: "P0", updatedAt },
  ];
  const input = { group, groupPriorities, parentEffectivePriority } as const;
  expect(resolveEffectivePriority({ ...input, threadPriority: "P2" })).toEqual({
    priority: "P2",
    source: "explicit",
  });
  expect(resolveEffectivePriority({ ...input, threadPriority: null })).toEqual({
    priority: "P0",
    source: "subgroup",
  });
  expect(resolveEffectivePriority({ ...input, group: { ...group, parentGroupId: null } })).toEqual({
    priority: "hold",
    source: "parent",
  });
  groupPriorities.pop();
  expect(resolveEffectivePriority(input)).toEqual({ priority: "P1", source: "group" });
  groupPriorities.pop();
  expect(resolveEffectivePriority(input)).toEqual({ priority: "hold", source: "parent" });
  expect(resolveEffectivePriority({ ...input, group: null })).toEqual({
    priority: "hold",
    source: "parent",
  });
  expect(resolveEffectivePriority({})).toEqual({ priority: "P2", source: "default" });
});

it("inherits through every level of a nested group", () => {
  const leaf = { id: "leaf", name: "Leaf", parentGroupId: "mid" } as const;
  const updatedAt = "2026-01-01T00:00:00Z";
  const root: GroupPriorityEntry = {
    scopeKind: "group",
    scopeId: "root",
    parentGroupId: null,
    priority: "P0",
    updatedAt,
  };
  const groupParents = new Map([
    ["mid", "root"],
    ["root", null],
  ]);
  expect(resolveEffectivePriority({ group: leaf, groupPriorities: [root], groupParents })).toEqual({
    priority: "P0",
    source: "group",
  });
  const mid: GroupPriorityEntry = {
    scopeKind: "subgroup",
    scopeId: "mid",
    parentGroupId: "root",
    priority: "hold",
    updatedAt,
  };
  expect(resolveEffectivePriority({ group: leaf, groupPriorities: [root, mid] })).toEqual({
    priority: "hold",
    source: "subgroup",
  });
  expect(
    resolveEffectivePriority({
      group: leaf,
      groupPriorities: [root],
      groupParents: new Map([["mid", null]]),
    }),
  ).toEqual({ priority: "P2", source: "default" });
});

it("uses strict crunch thresholds and never resumes hold", () => {
  const policy = DEFAULT_QUOTA_CRUNCH_POLICY;
  expect(isPriorityAllowedInCrunch("P0", policy, 0)).toBe(true);
  expect(isPriorityAllowedInCrunch("P1", policy, 24)).toBe(true);
  expect(isPriorityAllowedInCrunch("P2", policy, 24)).toBe(false);
  expect(isPriorityAllowedInCrunch("P2", policy, 25)).toBe(true);
  expect(isPriorityAllowedInCrunch("P3", policy, null)).toBe(true);
  expect(isPriorityAllowedInCrunch("hold", { ...policy, enabled: false }, 100)).toBe(false);
  expect(isPriorityAllowedInCrunch("hold", { ...policy, allowedPriorities: ["hold"] }, 0)).toBe(
    false,
  );
});

it("sorts by priority, then oldest wait, then stable thread ID", () => {
  const priorities = ["P3", "P1", "P0", "P1", "P1", "P2"] as const;
  const candidates = priorities.map((priority, i) => ({
    priority,
    threadId: String(i),
    waitingSinceMs: i === 3 ? 0 : 10,
  }));
  expect(candidates.toSorted(compareRecoveryCandidates).map((c) => c.threadId)).toEqual([
    "2",
    "3",
    "1",
    "4",
    "5",
    "0",
  ]);
});

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const decodePatch = Schema.decodeSync(ServerSettingsPatch);

it("defaults old settings, drops malformed chains, and preserves sparse patches", () => {
  const valid = { id: "one", label: "One", mode: "auto", hops: [{ providerInstanceId: "codex" }] };
  const settings = decodeSettings({
    providerFallbackChains: [{ mode: "bad" }, valid],
  });
  expect(settings.quotaCrunchPolicy).toEqual(DEFAULT_QUOTA_CRUNCH_POLICY);
  expect(settings.providerFallbackChains).toEqual([{ ...valid, maxWaitMinutes: 30 }]);
  expect(decodePatch({})).toEqual({});
  expect(() => decodePatch({ quotaCrunchPolicy: { thresholdPct: 101 } })).toThrow();
});

import { createSampleMemoryGraphSnapshot } from "@deva/client-runtime/state/memoryGraph";
import type { KiokuMemoryGraphSnapshot } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { SETTINGS_PAGE_TARGETS } from "../settings/components/settings-page-targets";
import { filterSettingsSections } from "../settings/settings-search";
import {
  collectLinkTargetOptions,
  collectMemoryRepos,
  collectPendingAttempts,
  countLinksByNodeId,
  deriveFactEditorAccess,
  deriveMemoryScreenModel,
  filterMemoryFacts,
  filterMemoryProblems,
  filterSirkeLoopsWithRecords,
  formatSirkeScores,
  linksForMemoryNode,
  validateJudgeSubmission,
} from "./memoryHelpers";

describe("memoryHelpers", () => {
  const snapshot = createSampleMemoryGraphSnapshot();

  it("collects unique sorted repository names from snapshot", () => {
    expect(collectMemoryRepos(snapshot)).toEqual(["deva-code"]);
  });

  it("filters facts by retired toggle, type, repo, and search query", () => {
    const activeOnly = filterMemoryFacts(snapshot.facts, {
      query: "",
      repo: null,
      type: null,
      showRetired: false,
    });
    expect(activeOnly.every((fact) => fact.retired === null)).toBe(true);
    expect(activeOnly).toHaveLength(5);

    const withRetired = filterMemoryFacts(snapshot.facts, {
      query: "",
      repo: null,
      type: null,
      showRetired: true,
    });
    expect(withRetired).toHaveLength(6);
    expect(withRetired.at(-1)?.retired).toBe("Superseded by damped settle");

    const projectFacts = filterMemoryFacts(snapshot.facts, {
      query: "rpc",
      repo: "deva-code",
      type: "project",
      showRetired: false,
    });
    expect(projectFacts.map((fact) => fact.id).sort()).toEqual(["F-001", "F-005"]);

    const userFacts = filterMemoryFacts(snapshot.facts, {
      query: "",
      repo: null,
      type: "user",
      showRetired: false,
    });
    expect(userFacts.map((fact) => fact.id)).toEqual(["F-004"]);
  });

  it("counts and lists incident links per node and excludes self from link targets", () => {
    const counts = countLinksByNodeId(snapshot.factLinks);
    expect(counts.get("F-002")).toBe(2);
    expect(counts.get("F-005")).toBe(2);
    expect(counts.get("P-001")).toBe(1);

    expect(linksForMemoryNode(snapshot.factLinks, "F-002")).toHaveLength(2);
    const targets = collectLinkTargetOptions(snapshot, "F-002");
    expect(targets.some((target) => target.id === "F-002")).toBe(false);
    expect(targets.some((target) => target.id === "P-001" && target.kind === "problem")).toBe(true);
  });

  it("collects pending SIM attempts and groups problems & Sirke loops", () => {
    const pending = collectPendingAttempts(snapshot.attempts, snapshot.problems, "", null);
    expect(pending.map((item) => item.attempt.id)).toEqual(["A-003"]);
    expect(pending[0]?.problem?.id).toBe("P-001");

    const problems = filterMemoryProblems(snapshot.problems, snapshot.attempts, "P-000", null);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.problem.id).toBe("P-001");
    expect(problems[0]?.attempts[0]?.id).toBe("A-003");

    const loops = filterSirkeLoopsWithRecords(
      snapshot.sirkeLoops,
      snapshot.sirkeRecords,
      "winner",
      null,
    );
    expect(loops).toHaveLength(1);
    expect(loops[0]?.records.map((record) => record.depth)).toEqual([0, 1, 1, 1, 2]);
  });

  it("formats Sirke scores deterministically and prints non-numbers as JSON", () => {
    expect(formatSirkeScores({ speed: 0.96, readability: 0.92 })).toBe(
      "readability: 0.92 · speed: 0.96",
    );
    expect(formatSirkeScores({ B: { failing: 0 }, ok: true, count: 3 })).toBe(
      'B: {"failing":0} · count: 3 · ok: true',
    );
    expect(formatSirkeScores(null)).toBe("");
  });

  it("derives Facts vs Pending & Sirke screen state, fallback sample CTA, and read-only gating", () => {
    const readOnlyModel = deriveMemoryScreenModel({
      snapshot,
      hasEnvironment: true,
      filter: {
        activeTab: "pending_sirke",
        searchQuery: "",
        selectedRepo: "non-existent-repo",
        selectedType: null,
        showRetired: false,
      },
      permissions: {
        canUpsertFact: false,
        canObserveAttempt: false,
        canMergeProblems: false,
        canSyncGit: false,
      },
    });
    expect(readOnlyModel.activeTab).toBe("pending_sirke");
    expect(readOnlyModel.effectiveRepo).toBeNull();
    expect(readOnlyModel.isFallback).toBe(true);
    expect(readOnlyModel.showLoadSampleAction).toBe(false);
    expect(readOnlyModel.isReadOnly).toBe(true);
    expect(readOnlyModel.pendingAttempts).toHaveLength(1);
    expect(readOnlyModel.sirkeLoops).toHaveLength(1);

    const emptyFallback: KiokuMemoryGraphSnapshot = {
      schemaVersion: 1,
      scope: { account: null, repo: null, allScopes: true },
      facts: [],
      problems: [],
      attempts: [],
      factLinks: [],
      sirkeLoops: [],
      sirkeRecords: [],
      gitSync: {
        configured: false,
        repoDir: null,
        isGitRepo: false,
        branch: null,
        dirtyCount: 0,
        aheadCount: 0,
        behindCount: 0,
        hasRemote: false,
        lastError: null,
      },
      source: "fallback",
    };
    const emptyModel = deriveMemoryScreenModel({
      snapshot: emptyFallback,
      hasEnvironment: true,
      filter: {
        activeTab: "facts",
        searchQuery: "",
        selectedRepo: null,
        selectedType: null,
        showRetired: false,
      },
      permissions: {
        canUpsertFact: true,
        canObserveAttempt: true,
        canMergeProblems: true,
        canSyncGit: true,
      },
    });
    expect(emptyModel.isEmptyGraph).toBe(true);
    expect(emptyModel.showLoadSampleAction).toBe(true);
    expect(emptyModel.isReadOnly).toBe(false);
  });

  it("gates Fact Editor Save, Retire/Unretire, and Link actions by permissionAtom and busy state", () => {
    expect(
      deriveFactEditorAccess({
        isEditing: true,
        canUpsert: false,
        canRetire: false,
        canLink: false,
        canUnlink: false,
        isBusy: false,
      }),
    ).toEqual({
      isReadOnly: true,
      canSave: false,
      canToggleRetire: false,
      canAddLink: false,
      canRemoveLink: false,
    });

    expect(
      deriveFactEditorAccess({
        isEditing: false,
        canUpsert: true,
        canRetire: true,
        canLink: true,
        canUnlink: true,
        isBusy: false,
      }),
    ).toEqual({
      isReadOnly: false,
      canSave: true,
      canToggleRetire: false,
      canAddLink: false,
      canRemoveLink: false,
    });

    expect(
      deriveFactEditorAccess({
        isEditing: true,
        canUpsert: true,
        canRetire: true,
        canLink: true,
        canUnlink: true,
        isBusy: true,
      }),
    ).toEqual({
      isReadOnly: false,
      canSave: false,
      canToggleRetire: false,
      canAddLink: false,
      canRemoveLink: false,
    });
  });

  it("validates judge invariants (judge differs from author, evidence, both counts)", () => {
    const base = {
      attemptAuthor: "agent-gamma",
      judge: "human",
      evidence: "Benchmarks settled in 120 ticks.",
      passedRaw: "4",
      totalRaw: "4",
    };

    expect(validateJudgeSubmission({ ...base, judge: "  " })).toEqual({
      ok: false,
      issue: "empty_judge",
    });
    expect(validateJudgeSubmission({ ...base, judge: "Agent-Gamma" })).toEqual({
      ok: false,
      issue: "self_judge",
    });
    expect(validateJudgeSubmission({ ...base, judge: "AGENT-gamma@host-2" })).toEqual({
      ok: false,
      issue: "self_judge",
    });
    expect(validateJudgeSubmission({ ...base, evidence: "   " })).toEqual({
      ok: false,
      issue: "empty_evidence",
    });
    expect(validateJudgeSubmission({ ...base, passedRaw: "" })).toEqual({
      ok: false,
      issue: "invalid_passed",
    });
    expect(validateJudgeSubmission({ ...base, totalRaw: "-1" })).toEqual({
      ok: false,
      issue: "invalid_total",
    });
    expect(validateJudgeSubmission({ ...base, passedRaw: "5", totalRaw: "4" })).toEqual({
      ok: false,
      issue: "passed_exceeds_total",
    });
    expect(validateJudgeSubmission({ ...base, fixedRaw: "a, b ,,", missedRaw: "c" })).toEqual({
      ok: true,
      judge: "human",
      evidence: "Benchmarks settled in 120 ticks.",
      passed: 4,
      total: 4,
      fixed: ["a", "b"],
      missed: ["c"],
    });
  });

  it("registers SettingsMemoryExplorer in settings targets and settings search", () => {
    expect(SETTINGS_PAGE_TARGETS).toContain("SettingsMemoryExplorer");
    const matches = filterSettingsSections(
      [{ title: "Agents", rows: [{ id: "SettingsMemoryExplorer", label: "Memory" }] }],
      "kioku",
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.rows[0]?.id).toBe("SettingsMemoryExplorer");
  });
});

import {
  buildMainMergeGrant,
  EnvironmentId,
  MERGE_RULE_UI_NAMES,
  NonNegativeInt,
  resolveMainMergeGrant,
  ThreadId,
  type RoleDefinition,
} from "@deva/contracts";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  describeAutonomousRequirements,
  describeMainMergePreset,
  formatOwnerMergeRuleAccessibilityLabel,
  isCustomizedAutonomousGrant,
  mainMergePresetLabel,
  MERGE_RULES_COPY,
  MERGE_RULES_MIN_DATABASE_MIGRATION,
  MERGE_RULES_PRESETS,
  pauseDescriptionForMachine,
  resolveOwnerCustomRoleMergeStatus,
  resolveOwnerMergeRule,
  resolveServerPresetSupport,
  selectEnvironmentOwnerThreads,
  selectFreshCachedConstitution,
  type OwnerMergeRuleThreadCandidate,
} from "./mergeRules.ts";

const STAMP = { updatedAt: "2026-12-24T00:00:00.000Z", updatedBy: "user" } as const;
const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

const FORBIDDEN_MERGE_WORDS =
  /\b(?:governance|governed|policy|policies|grant|grants|granted|kill switch)\b/i;

function makeThread(
  overrides: Partial<Omit<OwnerMergeRuleThreadCandidate, "id">> & {
    readonly id: string;
    readonly title: string;
  },
): OwnerMergeRuleThreadCandidate {
  return {
    environmentId: ENV_A,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    constitutionSummary: {
      threadRole: "owner",
      revision: 1,
      promptRevision: 1,
      hasThreadDoc: false,
    },
    ...overrides,
    id: ThreadId.make(overrides.id),
  };
}

describe("mergeRules", () => {
  it("keeps screen labels identical to MERGE_RULE_UI_NAMES", () => {
    expect(mSource(MERGE_RULES_COPY.settingsTitle)).toBe(MERGE_RULE_UI_NAMES.settings);
    expect(mSource(MERGE_RULES_COPY.mergeRulesTitle)).toBe(MERGE_RULE_UI_NAMES.mergeRules);
    expect(mSource(MERGE_RULES_COPY.pauseMainMerges)).toBe(MERGE_RULE_UI_NAMES.pauseMainMerges);
    expect(mSource(MERGE_RULES_COPY.resumeMainMerges)).toBe(MERGE_RULE_UI_NAMES.resumeMainMerges);
    expect(mSource(MERGE_RULES_COPY.localMergeGuard)).toBe(MERGE_RULE_UI_NAMES.localMergeGuard);
    for (const preset of MERGE_RULES_PRESETS) {
      expect(mainMergePresetLabel(preset)).toBe(MERGE_RULE_UI_NAMES.presets[preset]);
    }
    expect(mSource(MERGE_RULES_COPY.pauseDescription)).toBe(
      "While paused, Deva Code on this machine merges nothing into the default branch or a protected branch. This includes merges that you approve. Merges on GitHub still work. Each Owner keeps its saved rule.",
    );
    expect(pauseDescriptionForMachine("Work Mini")).toBe(
      "While paused, Deva Code on Work Mini merges nothing into the default branch or a protected branch. This includes merges that you approve. Merges on GitHub still work. Each Owner keeps its saved rule.",
    );
  });

  it("resolves every preset from a thread summary", () => {
    expect(resolveOwnerMergeRule({ preset: "human_only", machinePaused: false })).toEqual({
      effectiveLabel: "Human only",
      savedRuleLabel: "Human only",
      summary: "You approve each merge into main.",
      source: "Set in: this thread",
      tone: "default",
      state: "human_only",
    });

    const standard = resolveOwnerMergeRule({ preset: "standard", machinePaused: false });
    expect(standard).toMatchObject({
      effectiveLabel: "Standard",
      savedRuleLabel: "Standard",
      source: "Set in: this thread",
      tone: "default",
      state: "standard",
    });
    expect(standard.summary).toContain("400 changed lines");
    expect(standard.summary).toContain("3 automatic merges a day");

    const strict = resolveOwnerMergeRule({ preset: "strict", machinePaused: false });
    expect(strict).toMatchObject({
      effectiveLabel: "Strict",
      savedRuleLabel: "Strict",
      source: "Set in: this thread",
      tone: "default",
      state: "strict",
    });
    expect(strict.summary).toContain("150 changed lines");
    expect(strict.summary).toContain("1 automatic merge a day");
    expect(strict.summary).toContain("Code changes must include tests.");

    expect(resolveOwnerMergeRule({ preset: "autonomous", machinePaused: false })).toEqual({
      effectiveLabel: "Autonomous",
      savedRuleLabel: "Autonomous",
      summary: "Merges into main without asking you, when its saved requirements pass.",
      source: "Set in: this thread",
      tone: "info",
      state: "autonomous",
    });
  });

  it("ignores a cached constitution older than the thread summary and keeps a matching or newer one", () => {
    const olderCache = {
      revision: NonNegativeInt.make(2),
      mainMergeGrant: buildMainMergeGrant("human_only", STAMP),
      customRoleId: undefined,
    };
    const newerSummary = { revision: NonNegativeInt.make(3) };
    expect(selectFreshCachedConstitution(olderCache, newerSummary)).toBeNull();

    const matchingSummary = { revision: NonNegativeInt.make(2) };
    expect(selectFreshCachedConstitution(olderCache, matchingSummary)).toBe(olderCache);

    const newerCache = {
      revision: NonNegativeInt.make(4),
      mainMergeGrant: buildMainMergeGrant("autonomous", STAMP),
      customRoleId: undefined,
    };
    expect(selectFreshCachedConstitution(newerCache, newerSummary)).toBe(newerCache);
    expect(selectFreshCachedConstitution(null, newerSummary)).toBeNull();
    expect(selectFreshCachedConstitution(newerCache, undefined)).toBe(newerCache);
  });

  it("shows Human only with source Default when no rule is set on a current server", () => {
    expect(resolveOwnerMergeRule({ preset: undefined, machinePaused: false })).toEqual({
      effectiveLabel: "Human only",
      savedRuleLabel: "Human only",
      summary: "You approve each merge into main.",
      source: "Default",
      tone: "default",
      state: "human_only",
    });

    expect(resolveOwnerMergeRule({ savedGrant: null, machinePaused: false })).toEqual({
      effectiveLabel: "Human only",
      savedRuleLabel: "Human only",
      summary: "You approve each merge into main.",
      source: "Default",
      tone: "default",
      state: "human_only",
    });
  });

  it("detects and describes a changed Autonomous rule honestly", () => {
    const plain = buildMainMergeGrant("autonomous", STAMP);
    expect(isCustomizedAutonomousGrant(plain)).toBe(false);
    expect(resolveOwnerMergeRule({ savedGrant: plain, machinePaused: false })).toEqual({
      effectiveLabel: "Autonomous",
      savedRuleLabel: "Autonomous",
      summary: "Merges into main without asking you, when CI checks pass and the PR is clean.",
      source: "Set in: this thread",
      tone: "info",
      state: "autonomous",
    });

    const changed = resolveMainMergeGrant(
      {
        preset: "autonomous",
        requireChecksPassing: false,
        requireReviewApproval: true,
        maxChangedLines: 250,
        maxAutoMergesPerDay: 2,
        protectedPaths: ["secrets/**"],
      },
      STAMP,
    );
    expect(isCustomizedAutonomousGrant(changed)).toBe(true);
    const resolved = resolveOwnerMergeRule({ savedGrant: changed, machinePaused: false });
    expect(resolved.effectiveLabel).toBe("Autonomous (custom)");
    expect(resolved.state).toBe("autonomous_custom");
    expect(resolved.source).toBe("Set in: this thread");
    expect(resolved.summary).toContain("without asking you");
    expect(resolved.summary).toContain("CI checks off");
    expect(resolved.summary).toContain("review approval required");
    expect(resolved.summary).toContain("at most 250 lines");
    expect(resolved.summary).toContain("at most 2 merges a day");
    expect(resolved.summary).toContain("protected paths set");
    expect(resolved.summary).not.toContain("when CI checks pass");
  });

  it("lets a paused machine win over every Owner rule while naming the saved rule", () => {
    const pausedAutonomous = resolveOwnerMergeRule({ preset: "autonomous", machinePaused: true });
    expect(pausedAutonomous).toEqual({
      effectiveLabel: "Paused",
      savedRuleLabel: "Autonomous",
      summary: "Main merges are paused on this machine. Saved rule: Autonomous.",
      source: "",
      tone: "warning",
      state: "paused",
    });

    const pausedDefault = resolveOwnerMergeRule({ preset: undefined, machinePaused: true });
    expect(pausedDefault).toEqual({
      effectiveLabel: "Paused",
      savedRuleLabel: "Human only",
      summary: "Main merges are paused on this machine. Saved rule: Human only.",
      source: "",
      tone: "warning",
      state: "paused",
    });

    const changedPathsAndApps = resolveMainMergeGrant(
      {
        preset: "autonomous",
        protectedPaths: ["secrets/**"],
        allowedCheckAppIds: [15368],
      },
      STAMP,
    );
    expect(isCustomizedAutonomousGrant(changedPathsAndApps)).toBe(true);
    const resolvedPathsAndApps = resolveOwnerMergeRule({
      savedGrant: changedPathsAndApps,
      machinePaused: false,
    });
    expect(resolvedPathsAndApps.effectiveLabel).toBe("Autonomous (custom)");
    expect(resolvedPathsAndApps.summary).toContain("protected paths set");
    expect(resolvedPathsAndApps.summary).toContain("trusted CI apps set");

    const pausedUnreported = resolveOwnerMergeRule({
      preset: undefined,
      serverPresetSupport: "unsupported",
      machinePaused: true,
    });
    expect(pausedUnreported).toEqual({
      effectiveLabel: "Paused",
      savedRuleLabel: "Rule not reported",
      summary: "Main merges are paused on this machine.",
      source: "",
      tone: "warning",
      state: "paused",
    });
  });

  it("shows loading before config or settings are ready, and never flashes a false rule", () => {
    expect(resolveServerPresetSupport(undefined)).toBe("loading");
    expect(resolveServerPresetSupport(null)).toBe("loading");
    expect(resolveServerPresetSupport({})).toBe("unsupported");
    expect(resolveServerPresetSupport({ databaseMigration: undefined })).toBe("unsupported");
    expect(
      resolveServerPresetSupport({ databaseMigration: MERGE_RULES_MIN_DATABASE_MIGRATION - 1 }),
    ).toBe("unsupported");
    expect(
      resolveServerPresetSupport({ databaseMigration: MERGE_RULES_MIN_DATABASE_MIGRATION }),
    ).toBe("supported");

    expect(
      resolveOwnerMergeRule({
        preset: undefined,
        serverPresetSupport: "loading",
        machinePaused: false,
      }),
    ).toEqual({
      effectiveLabel: "",
      savedRuleLabel: null,
      summary: "Loading merge rule…",
      source: "",
      tone: "muted",
      state: "loading",
    });

    expect(
      resolveOwnerMergeRule({
        preset: "standard",
        loading: true,
        machinePaused: true,
      }),
    ).toEqual({
      effectiveLabel: "",
      savedRuleLabel: null,
      summary: "Loading merge rule…",
      source: "",
      tone: "muted",
      state: "loading",
    });
  });

  it("never shows Human only for an unknown preset, an older server, or a missing summary", () => {
    const unknown = resolveOwnerMergeRule({ preset: "enterprise_v2", machinePaused: false });
    expect(unknown.state).toBe("unknown_preset");
    expect(unknown.effectiveLabel).toBe("Saved rule");
    expect(unknown.effectiveLabel).not.toContain("Human only");
    expect(unknown.summary).not.toContain("Human only");
    expect(unknown.source).toBe("Set in: this thread");

    const older = resolveOwnerMergeRule({
      preset: undefined,
      serverPresetSupport: "unsupported",
      machinePaused: false,
    });
    expect(older.state).toBe("not_reported");
    expect(older.effectiveLabel).toBe("Rule not reported");
    expect(older.effectiveLabel).not.toContain("Human only");
    expect(older.source).toBe("Older server");

    const missingSummary = resolveOwnerMergeRule({
      preset: undefined,
      summaryMissing: true,
      machinePaused: false,
    });
    expect(missingSummary.state).toBe("not_reported");
    expect(missingSummary.effectiveLabel).toBe("Rule not reported");
    expect(missingSummary.source).toBe("Not reported");
  });

  it("reports custom roles that deny merge or are missing only after roles are loaded", () => {
    expect(resolveOwnerCustomRoleMergeStatus("safe-owner", undefined)).toEqual({
      customRoleDeniedMerge: false,
      customRoleMissing: false,
    });
    expect(resolveOwnerCustomRoleMergeStatus("safe-owner", null)).toEqual({
      customRoleDeniedMerge: false,
      customRoleMissing: false,
    });

    const roles: ReadonlyArray<RoleDefinition> = [
      { id: "safe-owner", name: "Safe Owner", baseRole: "owner", deny: ["merge"], prompt: "" },
      { id: "full-owner", name: "Full Owner", baseRole: "owner", deny: [], prompt: "" },
    ];
    expect(resolveOwnerCustomRoleMergeStatus("safe-owner", roles)).toEqual({
      customRoleDeniedMerge: true,
      customRoleMissing: false,
    });
    expect(resolveOwnerCustomRoleMergeStatus("full-owner", roles)).toEqual({
      customRoleDeniedMerge: false,
      customRoleMissing: false,
    });
    expect(resolveOwnerCustomRoleMergeStatus("deleted-role", roles)).toEqual({
      customRoleDeniedMerge: true,
      customRoleMissing: true,
    });

    const denied = resolveOwnerMergeRule({
      preset: "autonomous",
      machinePaused: false,
      customRoleDeniedMerge: true,
    });
    expect(denied).toEqual({
      effectiveLabel: "Blocked by role",
      savedRuleLabel: "Autonomous",
      summary: "This thread's custom role denies merges.",
      source: "Set in: custom role",
      tone: "warning",
      state: "role_blocked",
    });

    const missing = resolveOwnerMergeRule({
      preset: "standard",
      machinePaused: false,
      customRoleMissing: true,
      customRoleDeniedMerge: true,
    });
    expect(missing).toEqual({
      effectiveLabel: "Blocked by role",
      savedRuleLabel: "Standard",
      summary: "This thread uses a missing custom role, so it cannot merge.",
      source: "Missing custom role",
      tone: "warning",
      state: "role_blocked",
    });
  });

  it("lists active Owners first, settled Owners after, and leaves archived or other-machine threads out", () => {
    const threads: ReadonlyArray<OwnerMergeRuleThreadCandidate> = [
      makeThread({ id: "owner-settled-b", title: "Owner: Billing", settledOverride: "settled" }),
      makeThread({ id: "owner-active-z", title: "Owner: Shop" }),
      makeThread({ id: "owner-active-a", title: "Owner: Docs" }),
      makeThread({
        id: "owner-archived",
        title: "Owner: Archived",
        archivedAt: "2026-12-20T00:00:00.000Z",
      }),
      makeThread({ id: "owner-other-env", title: "Owner: Remote", environmentId: ENV_B }),
      makeThread({
        id: "orch-thread",
        title: "Orch: Shop",
        constitutionSummary: {
          threadRole: "orch",
          revision: 1,
          promptRevision: 1,
          hasThreadDoc: false,
        },
      }),
      makeThread({
        id: "owner-settled-at",
        title: "Owner: Analytics",
        settledAt: "2026-12-22T00:00:00.000Z",
      }),
    ];

    const selected = selectEnvironmentOwnerThreads(threads, ENV_A);
    expect(selected.map((item) => ({ id: item.thread.id, settled: item.settled }))).toEqual([
      { id: ThreadId.make("owner-active-a"), settled: false },
      { id: ThreadId.make("owner-active-z"), settled: false },
      { id: ThreadId.make("owner-settled-at"), settled: true },
      { id: ThreadId.make("owner-settled-b"), settled: true },
    ]);
  });

  it("combines thread name, rule, meaning, and source into one screen-reader label", () => {
    const rule = resolveOwnerMergeRule({ preset: "standard", machinePaused: false });
    expect(
      formatOwnerMergeRuleAccessibilityLabel({
        threadTitle: "Owner: Shop",
        rule,
        settled: false,
      }),
    ).toBe(
      "Owner: Shop. Standard. At most 400 changed lines and 3 automatic merges a day. CI, coverage, and independent review must pass. Set in: this thread.",
    );

    expect(
      formatOwnerMergeRuleAccessibilityLabel({
        threadTitle: "Owner: Archive-free Settled",
        rule: resolveOwnerMergeRule({ preset: undefined, machinePaused: true }),
        settled: true,
      }),
    ).toBe(
      "Owner: Archive-free Settled. Settled. Paused. Main merges are paused on this machine. Saved rule: Human only.",
    );
  });

  it("uses none of the retired merge words in any shared copy", () => {
    const samples: Array<string> = [
      mSource(MERGE_RULES_COPY.settingsTitle),
      mSource(MERGE_RULES_COPY.mergeRulesTitle),
      mSource(MERGE_RULES_COPY.pauseMainMerges),
      mSource(MERGE_RULES_COPY.resumeMainMerges),
      mSource(MERGE_RULES_COPY.localMergeGuard),
      mSource(MERGE_RULES_COPY.pauseDescription),
      pauseDescriptionForMachine("Local"),
      mSource(MERGE_RULES_COPY.localMergeGuardDescription),
      ...MERGE_RULES_PRESETS.map((preset) => mainMergePresetLabel(preset)),
      ...MERGE_RULES_PRESETS.map((preset) => describeMainMergePreset(preset)),
      describeAutonomousRequirements(buildMainMergeGrant("autonomous", STAMP)),
      describeAutonomousRequirements(
        resolveMainMergeGrant(
          {
            preset: "autonomous",
            requireChecksPassing: false,
            requireCleanMergeable: false,
            requireReviewApproval: true,
            requireCoverageArtifact: true,
            requireTestsForNonDoc: true,
            maxChangedLines: 100,
            maxAutoMergesPerDay: 1,
            protectedPaths: ["a/**"],
            allowedCheckAppIds: [1],
          },
          STAMP,
        ),
      ),
    ];

    for (const view of [
      resolveOwnerMergeRule({ preset: undefined, machinePaused: false }),
      resolveOwnerMergeRule({ preset: "standard", machinePaused: false }),
      resolveOwnerMergeRule({ preset: "strict", machinePaused: false }),
      resolveOwnerMergeRule({ preset: "autonomous", machinePaused: false }),
      resolveOwnerMergeRule({ preset: "autonomous", machinePaused: true }),
      resolveOwnerMergeRule({ preset: "future_preset", machinePaused: false }),
      resolveOwnerMergeRule({
        preset: undefined,
        serverPresetSupport: "unsupported",
        machinePaused: false,
      }),
      resolveOwnerMergeRule({
        preset: undefined,
        serverPresetSupport: "loading",
        machinePaused: false,
      }),
      resolveOwnerMergeRule({ preset: undefined, summaryMissing: true, machinePaused: false }),
      resolveOwnerMergeRule({
        preset: "standard",
        machinePaused: false,
        customRoleDeniedMerge: true,
      }),
      resolveOwnerMergeRule({ preset: "standard", machinePaused: false, customRoleMissing: true }),
    ]) {
      samples.push(view.effectiveLabel, view.summary, view.source);
      if (view.savedRuleLabel !== null) samples.push(view.savedRuleLabel);
    }

    for (const text of samples) {
      expect(text, text).not.toMatch(FORBIDDEN_MERGE_WORDS);
    }
  });
});

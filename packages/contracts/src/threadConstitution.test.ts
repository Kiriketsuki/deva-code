import { describe, it, expect } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  COORDINATOR_USER_QUEUE_RULE,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  GOVERNANCE_ROLE_IDS,
  OrchestrationV2AppThread,
  PersistedThreadConstitutionSummary,
  RoleDefinition,
  THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  THREAD_CONSTITUTION_SOFT_WARN_BYTES,
  ThreadConstitution,
  ThreadConstitutionSummary,
  ThreadConstitutionUpdateInput,
  ThreadId,
  buildMainMergeGrant,
  MainMergeGrant,
  formatTurnMessageWithEnvelope,
  computePromptSourceHash,
  coordinatorPromptHistory,
  hasActiveThreadConstitution,
  normalizeGovernanceRoleId,
  renderEffectiveAuthorityHeader,
  renderThreadConstitutionPrompt,
  resolveEffectiveAuthority,
  resolveMainMergeGrant,
  resolveStrictestOrchMergeMode,
  summarizeThreadConstitution,
  utf8ByteLength,
  type GovernanceRoleId,
  type RoleDenyCapability,
  type ThreadConstitutionContent,
} from "./index.ts";

const decodeGrant = Schema.decodeUnknownSync(MainMergeGrant);
const decodeConstitution = Schema.decodeSync(ThreadConstitution);
const decodeSummary = Schema.decodeSync(ThreadConstitutionSummary);
const decodeUpdateInput = Schema.decodeUnknownSync(ThreadConstitutionUpdateInput);
const decodeRoleDefinition = Schema.decodeUnknownExit(RoleDefinition);

const AUTHORITY_HEADING = "## Effective Authority (enforced)";

function content(overrides: Partial<ThreadConstitutionContent> = {}): ThreadConstitutionContent {
  return {
    threadRole: "none",
    stakeholders: [],
    mainMergeGrant: null,
    promptSnapshot: "",
    threadDoc: "",
    ...overrides,
  };
}

describe("governance roles", () => {
  it("preserves shipped parent prompts for automatic updates and undo", () => {
    // Append new digests. Replacing one strands threads with that version.
    const history = {
      owner: [
        "71cfa88d4958b827",
        "ea9314ca8b1f6173",
        "d2f04ca92980d033",
        "7c6c9fb30e62e219",
        "adad427c55ccb666",
        "73d68dd43c538e04",
      ],
      orch: [
        "309cf0bdc0da6624",
        "443ada45dfec4590",
        "f42aadc7b1b64560",
        "0b2bcced5c95e9ba",
        "9a22b4d1313f808d",
        "e98b98e5e0c2d297",
      ],
    };
    for (const role of ["owner", "orch"] as const) {
      const prompts = coordinatorPromptHistory(role);
      expect(prompts.map(computePromptSourceHash)).toEqual(history[role]);
      expect(prompts.at(-1)).toBe(GOVERNANCE_ROLE_DEFAULT_PROMPTS[role]);
    }
  });

  it("defines 6 governance roles with the exact default prompts", () => {
    expect(GOVERNANCE_ROLE_IDS).toEqual([
      "none",
      "owner",
      "orch",
      "worker",
      "reviewer",
      "answerer",
    ]);
    expect(GOVERNANCE_ROLE_DEFAULT_PROMPTS).toEqual({
      none: "",
      owner:
        "You are the standing entry point and accountable Owner for this product, repo, or sub-product. Split work into issues, direct Orchs and workers, coordinate peer-to-peer with sibling Owners, merge integration PRs under your policy, and respect the enforced main merge gate. Keep deva_wait, deva_needs_you and deva_decision current. Omit CHANGED:, WAITING ON: and NEEDS YOU: status footers from chat. Give each child the goal, reason, hard limits and expected result. Share facts and risks the child cannot see. Omit optional steps, files and designs, even as suggestions. The child chooses how. You steer and verify. The server settles a finished child after one quiet hour, except an Owner or an Orch, and a note in your next turn names the rest. When groups are available, launch distinct workstreams and batches in nested sub-groups (depth 3 maximum). Use deva_thread_launch group with nestUnderCurrentGroup: true or parentGroupId. Move existing threads atomically with deva_thread_group threadIds.",
      orch: "You coordinate workers for your stakeholder Owners. Dispatch tasks, review child PRs, merge them into the integration branch if your merge mode allows, and report to every stakeholder Owner. Keep deva_wait, deva_needs_you and deva_decision current. Omit CHANGED:, WAITING ON: and NEEDS YOU: status footers from chat. Give each child the goal, reason, hard limits and expected result. Share facts and risks the child cannot see. Omit optional steps, files and designs, even as suggestions. The child chooses how. You steer and verify. The server settles a finished child after one quiet hour, except an Owner or an Orch, and a note in your next turn names the rest. When groups are available, launch distinct workstreams and batches in nested sub-groups (depth 3 maximum). Use deva_thread_launch group with nestUnderCurrentGroup: true or parentGroupId. Move existing threads atomically with deva_thread_group threadIds.",
      worker:
        "You build one scoped task on your own branch. Open a PR against the base you were given, make checks pass, and report back. Do not merge.",
      answerer:
        "Answer questions about the paired Owner's work directly and briefly. Read only. Never edit code. Offer to hand off change requests to the Owner.",
      reviewer:
        "You review one PR at one head SHA. Do not write code. Return GO or NO GO with cited findings.",
    });
  });

  it("maps legacy stored role strings onto governance roles", () => {
    for (const legacy of ["build", "fix", "ops", "scratch", "custom"]) {
      expect(normalizeGovernanceRoleId(legacy)).toBe("worker");
    }
    for (const legacy of ["test", "review", "diagnose", "plan", "research"]) {
      expect(normalizeGovernanceRoleId(legacy)).toBe("reviewer");
    }
    expect(normalizeGovernanceRoleId("owner")).toBe("owner");
    expect(normalizeGovernanceRoleId("nonsense")).toBeUndefined();
    expect(normalizeGovernanceRoleId(42)).toBeUndefined();
  });

  it("only narrows authority for every base role and every deny subset", () => {
    const denySubsets: ReadonlyArray<ReadonlyArray<RoleDenyCapability>> = [
      [],
      ["write"],
      ["merge"],
      ["spawn"],
      ["write", "merge"],
      ["write", "spawn"],
      ["merge", "spawn"],
      ["write", "merge", "spawn"],
    ];
    for (const threadRole of GOVERNANCE_ROLE_IDS) {
      for (const baseRole of GOVERNANCE_ROLE_IDS) {
        const plain = resolveEffectiveAuthority(threadRole);
        for (const deny of denySubsets) {
          const effective = resolveEffectiveAuthority(threadRole, { baseRole, deny });
          for (const key of ["canWrite", "canMerge", "canSpawn"] as const) {
            if (effective[key]) expect(plain[key]).toBe(true);
          }
          if (deny.includes("write")) expect(effective.canWrite).toBe(false);
          if (deny.includes("merge")) expect(effective.canMerge).toBe(false);
          if (deny.includes("spawn")) expect(effective.canSpawn).toBe(false);
        }
      }
    }
    expect(resolveEffectiveAuthority("reviewer", { baseRole: "owner", deny: [] })).toEqual({
      canWrite: false,
      canMerge: false,
      canSpawn: false,
    });
  });

  it("validates custom role definitions", () => {
    expect(
      decodeRoleDefinition({
        id: "docs-writer",
        name: "Docs Writer",
        baseRole: "worker",
        deny: ["spawn"],
        prompt: "Write docs only.",
      })._tag,
    ).toBe("Success");
    expect(
      decodeRoleDefinition({
        id: "Bad Id",
        name: "x",
        baseRole: "worker",
        deny: [],
        prompt: "",
      })._tag,
    ).toBe("Failure");
    expect(
      decodeRoleDefinition({ id: "a", name: "a", baseRole: "build", deny: [], prompt: "" })._tag,
    ).toBe("Failure");
  });
});

describe("governance grants and stakeholders", () => {
  it("resolves the strictest Orch merge mode and fails closed with no stakeholders", () => {
    const owner = ThreadId.make("owner-1");
    expect(resolveStrictestOrchMergeMode([])).toBe("report_to_owner");
    expect(
      resolveStrictestOrchMergeMode([{ ownerThreadId: owner, orchMergeMode: "autonomous" }]),
    ).toBe("autonomous");
    expect(
      resolveStrictestOrchMergeMode([
        { ownerThreadId: owner, orchMergeMode: "autonomous" },
        { ownerThreadId: ThreadId.make("owner-2"), orchMergeMode: "report_to_owner" },
      ]),
    ).toBe("report_to_owner");
  });

  it("builds main merge grant presets and only lets a request narrow them", () => {
    const stamp = { updatedAt: "2026-12-19T00:00:00.000Z", updatedBy: "user" };
    expect(buildMainMergeGrant("human_only", stamp)).toMatchObject({
      maxChangedLines: 0,
      maxAutoMergesPerDay: 0,
    });
    expect(buildMainMergeGrant("standard", stamp)).toMatchObject({
      maxChangedLines: 400,
      maxAutoMergesPerDay: 3,
    });
    expect(buildMainMergeGrant("strict", stamp)).toMatchObject({
      maxChangedLines: 150,
      maxAutoMergesPerDay: 1,
      requireTestsForNonDoc: true,
    });
    const auto = buildMainMergeGrant("autonomous", stamp);
    expect(auto).toMatchObject({
      maxChangedLines: null,
      maxAutoMergesPerDay: null,
      protectedPaths: [],
      requireReviewApproval: false,
      requireCoverageArtifact: false,
      requireCleanMergeable: true,
      requireChecksPassing: true,
    });
    const custom = resolveMainMergeGrant(
      {
        preset: "autonomous",
        requireChecksPassing: false,
        maxChangedLines: 800,
        protectedPaths: ["secret/**"],
      },
      stamp,
    );
    const header = renderEffectiveAuthorityHeader(
      content({ threadRole: "owner", mainMergeGrant: custom }),
    );
    expect(header).toContain("Autonomous [server-enforced]");
    expect(header).toContain("CI checks passing: Off");
    expect(header).toContain("Line limit: 800");
    expect(header).toContain("Daily merge limit: Unlimited");
    expect(custom.protectedPaths).toEqual(["secret/**"]);
    const legacy = {
      ...buildMainMergeGrant("standard", stamp),
      requireChecksPassing: undefined,
      requireReviewApproval: undefined,
      requireCleanMergeable: undefined,
      requireCoverageArtifact: undefined,
    };
    expect(decodeGrant(JSON.parse(JSON.stringify(legacy)))).toMatchObject({
      requireChecksPassing: true,
      requireReviewApproval: false,
    });
    expect(
      formatTurnMessageWithEnvelope({
        text: "merge",
        messageId: "test",
        envelope: { origin: "human", channel: "web", mergeOverride: "turn" },
      }),
    ).toContain("merge_override: human_turn_authorized");
    const widened = resolveMainMergeGrant(
      {
        preset: "strict",
        maxChangedLines: 9_999,
        requireChecksPassing: false,
        requireReviewApproval: false,
        maxAutoMergesPerDay: 50,
        requireTestsForNonDoc: false,
        protectedPaths: ["apps/server/**"],
      },
      stamp,
    );
    expect(widened.requireChecksPassing).toBe(true);
    expect(widened.requireReviewApproval).toBe(true);
    expect(widened.maxChangedLines).toBe(150);
    expect(widened.maxAutoMergesPerDay).toBe(1);
    expect(widened.requireTestsForNonDoc).toBe(true);
    expect(widened.protectedPaths).toContain("apps/server/**");
    expect(widened.protectedPaths).toContain(".github/**");
  });
});

describe("thread constitution rendering", () => {
  it("treats none + empty content as inactive and renders empty output", () => {
    const empty = content({ threadDoc: "   \n  " });
    expect(hasActiveThreadConstitution(empty)).toBe(false);
    expect(renderThreadConstitutionPrompt(empty)).toEqual({
      text: "",
      authorityHeader: "",
      sections: [],
      byteLength: 0,
      truncated: false,
      overSoftLimit: false,
    });
    expect(
      hasActiveThreadConstitution(content({ ownerScope: { kind: "repo", target: "deva-code" } })),
    ).toBe(true);
  });

  it("always puts the locked authority header first, as its own section", () => {
    const rendered = renderThreadConstitutionPrompt(
      content({
        threadRole: "worker",
        promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker,
        threadDoc: "Stay on the branch you were given.",
      }),
    );
    expect(rendered.text.startsWith(AUTHORITY_HEADING)).toBe(true);
    expect(rendered.sections[0]).toBe(rendered.authorityHeader);
    expect(rendered.authorityHeader).toContain("Merge: denied");
    expect(rendered.text).toContain(GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker);
    expect(rendered.text).toContain("Stay on the branch you were given.");
  });

  it("renders the user queue rule in Role Instructions for owner and orch only", () => {
    for (const threadRole of ["owner", "orch"] as const) {
      for (const promptSnapshot of ["", GOVERNANCE_ROLE_DEFAULT_PROMPTS[threadRole], "Custom."]) {
        const rendered = renderThreadConstitutionPrompt(content({ threadRole, promptSnapshot }));
        const instructions = rendered.text.slice(rendered.text.indexOf("## Role Instructions"));
        expect(
          instructions.startsWith(`## Role Instructions\n\n${COORDINATOR_USER_QUEUE_RULE}`),
        ).toBe(true);
        expect(instructions).toContain(promptSnapshot);
      }
    }
    expect(COORDINATOR_USER_QUEUE_RULE).toMatch(/deva_needs_you, never in plain text/);
    expect(COORDINATOR_USER_QUEUE_RULE).toMatch(/open wait with deva_wait/);
    expect(COORDINATOR_USER_QUEUE_RULE).toMatch(/each decision with deva_decision/);
    expect(COORDINATOR_USER_QUEUE_RULE).toMatch(/no status footer/);
    for (const threadRole of ["worker", "reviewer", "answerer"] as const) {
      const rendered = renderThreadConstitutionPrompt(
        content({ threadRole, promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS[threadRole] }),
      );
      expect(rendered.text).not.toContain(COORDINATOR_USER_QUEUE_RULE);
    }
  });

  it("keeps the user queue rule when a long THREAD.md is truncated", () => {
    const rendered = renderThreadConstitutionPrompt(
      content({ threadRole: "owner", threadDoc: "Rule line.\n".repeat(3_000) }),
    );
    expect(rendered.truncated).toBe(true);
    expect(rendered.text).toContain(COORDINATOR_USER_QUEUE_RULE);
  });

  it("names custom roles and applies their deny list in the header", () => {
    const header = renderEffectiveAuthorityHeader(
      content({ threadRole: "owner", customRoleId: "release-lead" }),
      { id: "release-lead", name: "Release Lead", baseRole: "owner", deny: ["merge"], prompt: "" },
    );
    expect(header).toContain("Release Lead");
    expect(header).toContain("Merge: denied");
    expect(header).toContain("Write: allowed");
  });

  it("flags overSoftLimit past 3,200 bytes and keeps every section under 4,000 bytes", () => {
    const rendered = renderThreadConstitutionPrompt(
      content({ threadRole: "worker", threadDoc: "Rule line.\n".repeat(400) }),
    );
    expect(rendered.byteLength).toBeGreaterThan(THREAD_CONSTITUTION_SOFT_WARN_BYTES);
    expect(rendered.overSoftLimit).toBe(true);
    expect(rendered.truncated).toBe(false);
    expect(rendered.sections.length).toBeGreaterThanOrEqual(3);
    for (const section of rendered.sections) {
      expect(utf8ByteLength(section)).toBeLessThanOrEqual(
        THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
      );
    }
  });

  it("splits multi-byte UTF-8 and surrogate pairs cleanly", () => {
    const rendered = renderThreadConstitutionPrompt(
      content({ threadRole: "worker", threadDoc: "🚀日本語".repeat(700) }),
    );
    expect(rendered.sections.length).toBeGreaterThanOrEqual(3);
    for (const section of rendered.sections) {
      expect(utf8ByteLength(section)).toBeLessThanOrEqual(
        THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
      );
      expect(section.isWellFormed()).toBe(true);
    }
  });

  it("truncates THREAD.md past 16,000 bytes but never the authority header", () => {
    const hostileScope = {
      kind: "repo" as const,
      target: "x".repeat(200),
      paths: Array.from({ length: 50 }, (_, index) => `path/${index}/${"y".repeat(280)}`),
    };
    const stakeholders = Array.from({ length: 16 }, (_, index) => ({
      ownerThreadId: ThreadId.make(`owner-${index}-${"z".repeat(100)}`),
      orchMergeMode: "autonomous" as const,
    }));
    const constitution = content({
      threadRole: "orch",
      customRoleId: "release-lead",
      ownerScope: hostileScope,
      standingAuthority: "act-and-log",
      stakeholders,
      mainMergeGrant: buildMainMergeGrant("standard", {
        updatedAt: "2026-12-19T00:00:00.000Z",
        updatedBy: "user",
      }),
      promptSnapshot: "Role prompt line.\n".repeat(200),
      threadDoc: "🚀 Constraint paragraph with safety checks.\n\n".repeat(600),
    });
    const customRole = {
      id: "release-lead",
      name: "N".repeat(80),
      baseRole: "orch" as const,
      deny: [] as const,
      prompt: "",
    };
    const rendered = renderThreadConstitutionPrompt(constitution, { customRole });
    const header = renderEffectiveAuthorityHeader(constitution, customRole);

    expect(rendered.truncated).toBe(true);
    expect(utf8ByteLength(header)).toBeLessThanOrEqual(2000);
    expect(rendered.authorityHeader).toBe(header);
    expect(rendered.text.startsWith(header)).toBe(true);
    expect(rendered.byteLength).toBeLessThanOrEqual(THREAD_CONSTITUTION_HARD_MAX_BYTES);
    expect(rendered.text).toContain(
      `[Thread constitution truncated at ${THREAD_CONSTITUTION_HARD_MAX_BYTES} bytes]`,
    );
    expect(rendered.text.isWellFormed()).toBe(true);
    expect(rendered.sections[0]).toBe(header);
    for (const section of rendered.sections) {
      expect(utf8ByteLength(section)).toBeLessThanOrEqual(
        THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
      );
      expect(section.isWellFormed()).toBe(true);
    }
  });

  it("hashes prompt sources deterministically", () => {
    const hash = computePromptSourceHash(GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner);
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(computePromptSourceHash(GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner)).toBe(hash);
    expect(computePromptSourceHash(GOVERNANCE_ROLE_DEFAULT_PROMPTS.orch)).not.toBe(hash);
  });
});

describe("thread constitution schemas", () => {
  const constitution = decodeConstitution({
    threadId: ThreadId.make("thread-1"),
    threadRole: "owner",
    customRoleId: "release-lead",
    ownerScope: { kind: "repo", target: "deva-code" },
    stakeholders: [],
    mainMergeGrant: buildMainMergeGrant("strict", {
      updatedAt: "2026-12-19T00:00:00.000Z",
      updatedBy: "user",
    }),
    promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner,
    promptRevision: 2,
    promptSourceHash: computePromptSourceHash(GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner),
    threadDoc: "Never push without checks.",
    revision: 3,
    updatedAt: "2026-12-19T00:00:00.000Z",
  });

  it("summarizes without threadDoc or promptSnapshot", () => {
    expect(constitution.standingAuthority).toBe("ask-first");
    expect(
      renderEffectiveAuthorityHeader({ ...constitution, standingAuthority: "act-and-log" }),
    ).toContain(
      "Standing authority: act-and-log (advisory). Act on routine work and log each choice with deva_decision.",
    );
    const summary = summarizeThreadConstitution(constitution, { customRoleName: "Release Lead" });
    expect(decodeSummary(summary)).toEqual({
      threadRole: "owner",
      customRoleId: "release-lead",
      customRoleName: "Release Lead",
      revision: 3,
      promptRevision: 2,
      hasThreadDoc: true,
      mainMergePreset: "strict",
      ownerScopeTarget: "deva-code",
    });
    expect("threadDoc" in summary).toBe(false);
    expect("promptSnapshot" in summary).toBe(false);
  });

  it("accepts threadRole on update input and rejects legacy role ids there", () => {
    expect(
      decodeUpdateInput({ threadId: "thread-1", threadRole: "reviewer", expectedRevision: 3 })
        .threadRole,
    ).toBe("reviewer");
    expect(() => decodeUpdateInput({ threadId: "thread-1", threadRole: "build" })).toThrow();
  });

  it("decodes a stored legacy constitution summary and drops a malformed one", () => {
    expect(OrchestrationV2AppThread.fields.constitutionSummary).toBeDefined();
    const decodeHolder = Schema.decodeUnknownSync(
      Schema.Struct({ constitutionSummary: Schema.optional(PersistedThreadConstitutionSummary) }),
    );
    expect(
      decodeHolder({
        constitutionSummary: {
          role: "build",
          revision: 4,
          hasThreadDoc: true,
          customLabel: "Lead",
        },
      }).constitutionSummary,
    ).toEqual({
      threadRole: "worker",
      customRoleName: "Lead",
      revision: 4,
      promptRevision: 0,
      hasThreadDoc: true,
    });
    expect(decodeHolder({ constitutionSummary: { role: 7 } }).constitutionSummary).toBeUndefined();
    const current = { threadRole: "orch", revision: 1, promptRevision: 1, hasThreadDoc: false };
    expect(decodeHolder({ constitutionSummary: current }).constitutionSummary).toEqual(current);
  });

  it("keeps the role id list in sync with the default prompt record", () => {
    const roles: ReadonlyArray<GovernanceRoleId> = GOVERNANCE_ROLE_IDS;
    expect(Object.keys(GOVERNANCE_ROLE_DEFAULT_PROMPTS).sort()).toEqual([...roles].sort());
  });
});

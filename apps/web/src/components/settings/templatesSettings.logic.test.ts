import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEVA_TOOLKIT_IDS,
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  type EnvironmentTemplate,
} from "@deva/contracts";
import {
  resolveTemplateTitlePreview,
  estimateTemplateStartupBudget,
  findJitUnlockableComposerSkills,
} from "@deva/shared/environmentTemplates";
import { describe, expect, it } from "vite-plus/test";

import {
  DEVA_TOOLKIT_META,
  PROVIDER_SUPPRESSION_ORDER,
  buildDraftThreadToolOverrides,
  buildNextThreadSkillOverrides,
  buildTemplatePickerOptions,
  countKnownProviderSkills,
  createBlankTemplateDraft,
  createClonedTemplateDraft,
  draftFromTemplate,
  formatCompactTemplateBudget,
  parseTokenList,
  templateFromDraft,
  validateTemplateDraft,
} from "./templatesSettings.logic";

describe("templatesSettings.logic", () => {
  it("limits menu text to the name, plain description and startup estimate", () => {
    const options = buildTemplatePickerOptions({
      templates: [
        { ...BUILTIN_ENVIRONMENT_TEMPLATES.coder, starterPrompt: "Private instructions" },
      ],
      configuredMcpServerNames: [],
      knownSkillCount: 0,
    });
    expect(options).toEqual([
      {
        id: "coder",
        name: "Coder",
        description: "Builds a change in the code",
        budget: expect.stringMatching(/^~[\d,.]+ tokens$/),
      },
    ]);
    expect(JSON.stringify(options)).not.toMatch(/\{\{|\btok\b|KB|Private instructions/);
  });

  it("covers every Deva toolkit in DEVA_TOOLKIT_META", () => {
    expect(DEVA_TOOLKIT_META.map((entry) => entry.id)).toEqual([...DEVA_TOOLKIT_IDS]);
    for (const entry of DEVA_TOOLKIT_META) {
      expect(entry.toolCount).toBeGreaterThan(0);
    }
  });

  it("lists each provider of the native suppression matrix one time", () => {
    expect([...PROVIDER_SUPPRESSION_ORDER].sort()).toEqual(
      Object.keys(PROVIDER_TEMPLATE_SUPPRESSION_MATRIX).sort(),
    );
    const levels = PROVIDER_SUPPRESSION_ORDER.map(
      (driver) => PROVIDER_TEMPLATE_SUPPRESSION_MATRIX[driver].nativeMcps,
    );
    expect([...new Set(levels)].sort()).toEqual(["advisory", "enforced", "partial"]);
  });

  it("formats startup token budgets clearly", () => {
    expect(formatCompactTemplateBudget({ totalTokens: 420 })).toBe("~420 tok");
    expect(formatCompactTemplateBudget({ totalTokens: 1_550 })).toBe("~1.6k tok");

    const minimalBudget = estimateTemplateStartupBudget({
      template: BUILTIN_ENVIRONMENT_TEMPLATES.minimal,
      configuredMcpServerNames: ["github", "linear"],
      knownSkillCount: 20,
    });
    const defaultBudget = estimateTemplateStartupBudget({
      template: BUILTIN_ENVIRONMENT_TEMPLATES.default,
      configuredMcpServerNames: ["github", "linear"],
      knownSkillCount: 20,
    });
    expect(minimalBudget.totalTokens).toBeLessThan(defaultBudget.totalTokens);
  });

  it("deduplicates known skills across providers and workspace snapshots", () => {
    expect(
      countKnownProviderSkills([
        {
          skills: [
            { name: "test-t3-app", path: "/a", description: "", enabled: true },
            { name: "Agent-Browser", path: "/b", description: "", enabled: true },
          ],
          workspaceSnapshots: [
            {
              cwd: "/repo",
              checkedAt: "2026-01-01T00:00:00Z",
              slashCommands: [],
              skills: [
                { name: "agent-browser", path: "/c", description: "", enabled: true },
                { name: "custom-skill", path: "/d", description: "", enabled: true },
              ],
            },
          ],
        },
      ]),
    ).toBe(3);
  });

  it("copies a built-in role with the sentence of the list and leaves the ID to the save", () => {
    const cloned = createClonedTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder);
    expect(cloned.id).toBe("");
    expect(cloned.name).toBe("Coder Copy");
    expect(cloned.description).toBe("Builds a change in the code");
    expect(cloned.mode).toBe("allowlist");
    expect(cloned.suppressNativeMcps).toBe(true);
    expect(cloned.devaToolkits.worktree).toBe("deferred");
    expect(cloned.devaToolkits.message).toBe("eager");
    expect(cloned.devaToolkits.orchestrator).toBe("hidden");
    expect(cloned.skillTagsText).toBe("coding, testing");
    expect(cloned.defaultRole).toBe("implementation");
  });

  it("refuses a role without a name", () => {
    const blank = createBlankTemplateDraft();
    expect(validateTemplateDraft(blank)).toEqual({ field: "name", reason: "empty" });
    expect(validateTemplateDraft({ ...blank, name: "Security reviewer" })).toBeUndefined();
  });

  it("serializes and round-trips drafts cleanly with sparse toolkit maps", () => {
    const draft = {
      ...createBlankTemplateDraft(),
      id: "qa-custom",
      name: "QA Custom",
      description: "Focused QA profile",
      mcpServers: ["playwright"],
      skillAllowlistText: "test-t3-app, agent-browser, test-t3-app",
      skillTagsText: "qa\nbrowser",
      childPolicyKind: "explicit" as const,
      explicitChildTemplateIds: ["minimal", "research"],
      defaultRole: "test" as const,
    };

    const template: EnvironmentTemplate = templateFromDraft(draft);
    expect(template).toEqual({
      id: "qa-custom",
      name: "QA Custom",
      description: "Focused QA profile",
      builtIn: false,
      mode: "allowlist",
      mcpServers: ["playwright"],
      devaToolkits: { message: "eager" },
      skills: {
        allowlist: ["test-t3-app", "agent-browser"],
        tags: ["qa", "browser"],
        includeNativeSkills: false,
      },
      suppressNativeMcps: true,
      extendedTools: false,
      allowChildTemplates: ["minimal", "research"],
      defaultRole: "test",
    });

    const roundTripped = draftFromTemplate(template);
    expect(roundTripped.childPolicyKind).toBe("explicit");
    expect(roundTripped.explicitChildTemplateIds).toEqual(["minimal", "research"]);
    expect(roundTripped.mcpServers).toEqual(["playwright"]);
    expect(parseTokenList("a, b\nA, c")).toEqual(["a", "b", "c"]);
  });

  it("keeps extendedTools through blank, clone, and save", () => {
    expect(createBlankTemplateDraft().extendedTools).toBe(false);
    expect(createClonedTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder).extendedTools).toBe(
      false,
    );
    const source: EnvironmentTemplate = {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
      id: "admin",
      name: "Admin",
      builtIn: false,
      extendedTools: true,
    };
    const cloned = createClonedTemplateDraft(source);
    expect(cloned.extendedTools).toBe(true);
    expect(templateFromDraft(cloned).extendedTools).toBe(true);
    expect(templateFromDraft({ ...cloned, extendedTools: false }).extendedTools).toBe(false);
  });

  describe("starterPrompt", () => {
    const validDraft = () => ({
      ...createBlankTemplateDraft(),
      id: "starter-custom",
      name: "Starter Custom",
    });

    it("starts blank and omits the field from the wire shape when empty or whitespace", () => {
      const blank = validDraft();
      expect(blank.starterPrompt).toBe("");
      expect(Object.hasOwn(templateFromDraft(blank), "starterPrompt")).toBe(false);
      expect(
        Object.hasOwn(templateFromDraft({ ...blank, starterPrompt: " \n\t " }), "starterPrompt"),
      ).toBe(false);
    });

    it("trims and round-trips a non-empty starter prompt through draft and clone", () => {
      const template = templateFromDraft({
        ...validDraft(),
        starterPrompt: "  Review for security issues first.  ",
      });
      expect(template.starterPrompt).toBe("Review for security issues first.");

      const roundTripped = draftFromTemplate(template);
      expect(roundTripped.starterPrompt).toBe("Review for security issues first.");

      const cloned = createClonedTemplateDraft(template);
      expect(cloned.starterPrompt).toBe("Review for security issues first.");

      expect(draftFromTemplate(BUILTIN_ENVIRONMENT_TEMPLATES.coder).starterPrompt).toBe("");
    });

    it("validates the maximum length on the trimmed value", () => {
      const atLimit = "a".repeat(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS);
      expect(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS).toBe(2_000);
      expect(validateTemplateDraft({ ...validDraft(), starterPrompt: atLimit })).toBeUndefined();
      expect(
        validateTemplateDraft({ ...validDraft(), starterPrompt: ` ${atLimit} ` }),
      ).toBeUndefined();
      expect(validateTemplateDraft({ ...validDraft(), starterPrompt: `${atLimit}a` })).toEqual({
        field: "starterPrompt",
        reason: "too-long",
      });
    });

    it("grows the live startup budget when a starter prompt is present", () => {
      const budgetFor = (starterPrompt: string) =>
        estimateTemplateStartupBudget({
          template: templateFromDraft({ ...validDraft(), starterPrompt }),
          configuredMcpServerNames: [],
          knownSkillCount: 0,
        });
      const without = budgetFor("");
      const withPrompt = budgetFor("Always run the tests before you report back.");
      expect(without.starterPromptBytes).toBe(0);
      expect(withPrompt.starterPromptBytes).toBeGreaterThan(0);
      expect(withPrompt.totalBytes).toBe(without.totalBytes + withPrompt.starterPromptBytes);
      expect(withPrompt.totalTokens).toBeGreaterThanOrEqual(without.totalTokens);
    });
  });

  it("pins a JIT-unlocked skill onto ThreadToolOverrides while preserving templateId, mcpServers, and base template", () => {
    const baseTemplate = BUILTIN_ENVIRONMENT_TEMPLATES.minimal;
    const baseAllowlistBefore = [...baseTemplate.skills.allowlist];
    const currentOverrides = {
      templateId: "minimal",
      mcpServers: { github: true },
      skills: { existing: false, Playwright: false },
    };

    const beforePin = findJitUnlockableComposerSkills({
      text: "Run $playwright and $agent-browser against this page",
      template: baseTemplate,
      threadOverrides: currentOverrides,
    });
    expect(beforePin).toEqual(["playwright", "agent-browser"]);

    const nextOverrides = buildNextThreadSkillOverrides({
      currentOverrides,
      skillName: "playwright",
    });

    expect(nextOverrides).toEqual({
      templateId: "minimal",
      mcpServers: { github: true },
      skills: { existing: false, playwright: true },
    });
    // Neither the previous overrides object nor the base template is mutated.
    expect(currentOverrides.skills).toEqual({ existing: false, Playwright: false });
    expect(nextOverrides.mcpServers).not.toBe(currentOverrides.mcpServers);
    expect(baseTemplate.skills.allowlist).toEqual(baseAllowlistBefore);

    // Once pinned, findJitUnlockableComposerSkills immediately excludes the pinned skill.
    const afterPin = findJitUnlockableComposerSkills({
      text: "Run $playwright and $agent-browser against this page",
      template: baseTemplate,
      threadOverrides: nextOverrides,
    });
    expect(afterPin).toEqual(["agent-browser"]);
  });

  it("builds draft ThreadToolOverrides including both templateId and pinned skills", () => {
    expect(buildDraftThreadToolOverrides(null)).toBeUndefined();
    expect(buildDraftThreadToolOverrides({})).toBeUndefined();
    expect(buildDraftThreadToolOverrides({ templateId: "coder" })).toEqual({
      templateId: "coder",
    });
    expect(
      buildDraftThreadToolOverrides({
        skillOverrides: { "agent-browser": true },
      }),
    ).toEqual({
      skills: { "agent-browser": true },
    });
    expect(
      buildDraftThreadToolOverrides({
        templateId: "minimal",
        skillOverrides: { "agent-browser": true, playwright: true },
      }),
    ).toEqual({
      templateId: "minimal",
      skills: { "agent-browser": true, playwright: true },
    });
  });
});

it("round trips naming through clones, edits, and preview and checks length limits", () => {
  const fields = { titlePrefix: "Team:", titlePattern: "Team: {{area}}", hierarchyRole: "build" };
  const draft = {
    ...createClonedTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder),
    titlePrefix: " Team: ",
    titlePattern: "Team: {{area}}",
  };
  const template = templateFromDraft(draft);
  expect(template).toMatchObject(fields);
  expect(draftFromTemplate(template)).toMatchObject(fields);
  expect(resolveTemplateTitlePreview({ template, sampleTitle: "Login" }).preview).toBe(
    "Team: Login",
  );
  for (const [field, max] of [
    ["titlePrefix", 32],
    ["titlePattern", 120],
  ] as const) {
    const invalid = { ...draft, [field]: "x".repeat(max + 1) };
    expect(validateTemplateDraft(invalid)).toEqual({
      field,
      reason: "too-long",
    });
  }
});

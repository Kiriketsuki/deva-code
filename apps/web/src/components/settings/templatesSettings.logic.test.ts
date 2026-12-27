import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEVA_TOOLKIT_IDS,
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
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
  buildDraftThreadToolOverrides,
  buildNextThreadSkillOverrides,
  buildNextThreadToolOverrides,
  buildTemplatePickerOptions,
  countKnownProviderSkills,
  createBlankTemplateDraft,
  createClonedTemplateDraft,
  draftFromTemplate,
  formatCompactTemplateBudget,
  formatTemplateBudget,
  isNonDefaultTemplate,
  parseTokenList,
  summarizeTemplateToolkits,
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

  it("formats startup token and byte budgets clearly", () => {
    expect(formatTemplateBudget({ totalTokens: 640, totalBytes: 2_560 })).toBe(
      "~640 tokens · 2.5 KB",
    );
    expect(formatTemplateBudget({ totalTokens: 2_450, totalBytes: 9_800 })).toBe(
      "~2.5k tokens · 9.6 KB",
    );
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

  it("summarizes eager, deferred, and hidden toolkits accurately", () => {
    const minimal = summarizeTemplateToolkits(BUILTIN_ENVIRONMENT_TEMPLATES.minimal);
    expect(minimal.eager).toBe(1);
    expect(minimal.deferred).toBe(0);
    expect(minimal.hidden).toBe(DEVA_TOOLKIT_IDS.length - 1);
    expect(minimal.eagerIds).toEqual(["message"]);

    const inherited = summarizeTemplateToolkits(BUILTIN_ENVIRONMENT_TEMPLATES.default);
    expect(inherited.eager).toBe(0);
    expect(inherited.deferred).toBe(DEVA_TOOLKIT_IDS.length);
    expect(inherited.hidden).toBe(0);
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

  it("creates non-colliding clone drafts from built-in templates", () => {
    const existing = new Set<string>(["coder-custom"]);
    const cloned = createClonedTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder, existing);
    expect(cloned.id).toBe("coder-custom-2");
    expect(cloned.name).toBe("Coder Copy");
    expect(cloned.mode).toBe("allowlist");
    expect(cloned.suppressNativeMcps).toBe(true);
    expect(cloned.devaToolkits.worktree).toBe("deferred");
    expect(cloned.devaToolkits.message).toBe("eager");
    expect(cloned.devaToolkits.orchestrator).toBe("hidden");
    expect(cloned.skillTagsText).toBe("coding, testing");
    expect(cloned.defaultRole).toBe("implementation");
  });

  it("validates custom template drafts for name, ID format, built-in collision, and duplicates", () => {
    const existing = new Set<string>(["my-profile"]);
    const blank = createBlankTemplateDraft(existing);

    const legacy = { ...blank, id: "review", name: "Mine" };
    const persisted = new Set(["review", "minimal"]);
    expect(validateTemplateDraft(legacy, persisted, "edit")).toBeUndefined();
    for (const problem of [
      validateTemplateDraft(legacy, persisted, "create"),
      validateTemplateDraft(legacy, existing, "edit"),
      validateTemplateDraft({ ...legacy, id: "minimal" }, persisted, "edit"),
    ])
      expect(problem).toEqual({ field: "id", reason: "built-in" });

    expect(validateTemplateDraft(blank, existing, "create")).toEqual({
      field: "name",
      reason: "empty",
    });

    expect(
      validateTemplateDraft({ ...blank, name: "Sec", id: "coder" }, existing, "create"),
    ).toEqual({
      field: "id",
      reason: "built-in",
    });

    expect(
      validateTemplateDraft({ ...blank, name: "Sec", id: "my-profile" }, existing, "create"),
    ).toEqual({
      field: "id",
      reason: "duplicate",
    });

    expect(
      validateTemplateDraft({ ...blank, name: "Sec", id: "my-profile" }, existing, "edit"),
    ).toBeUndefined();

    expect(
      validateTemplateDraft({ ...blank, name: "Sec", id: "Invalid ID!" }, existing, "create"),
    ).toEqual({
      field: "id",
      reason: "invalid-format",
    });

    expect(
      validateTemplateDraft(
        { ...blank, name: "Security Reviewer", id: "security-reviewer" },
        existing,
        "create",
      ),
    ).toBeUndefined();
  });

  it("serializes and round-trips drafts cleanly with sparse toolkit maps", () => {
    const existing = new Set<string>();
    const draft = {
      ...createBlankTemplateDraft(existing),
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
    const existing = new Set<string>();
    expect(createBlankTemplateDraft(existing).extendedTools).toBe(false);
    expect(
      createClonedTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder, existing).extendedTools,
    ).toBe(false);
    const source: EnvironmentTemplate = {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
      id: "admin",
      name: "Admin",
      builtIn: false,
      extendedTools: true,
    };
    const cloned = createClonedTemplateDraft(source, existing);
    expect(cloned.extendedTools).toBe(true);
    expect(templateFromDraft(cloned).extendedTools).toBe(true);
    expect(templateFromDraft({ ...cloned, extendedTools: false }).extendedTools).toBe(false);
  });

  describe("starterPrompt", () => {
    const existing = new Set<string>();
    const validDraft = () => ({
      ...createBlankTemplateDraft(existing),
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

      const cloned = createClonedTemplateDraft(template, new Set<string>());
      expect(cloned.starterPrompt).toBe("Review for security issues first.");

      expect(draftFromTemplate(BUILTIN_ENVIRONMENT_TEMPLATES.coder).starterPrompt).toBe("");
    });

    it("validates the maximum length on the trimmed value", () => {
      const atLimit = "a".repeat(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS);
      expect(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS).toBe(2_000);
      expect(
        validateTemplateDraft({ ...validDraft(), starterPrompt: atLimit }, existing, "create"),
      ).toBeUndefined();
      expect(
        validateTemplateDraft(
          { ...validDraft(), starterPrompt: ` ${atLimit} ` },
          existing,
          "create",
        ),
      ).toBeUndefined();
      expect(
        validateTemplateDraft(
          { ...validDraft(), starterPrompt: `${atLimit}a` },
          existing,
          "create",
        ),
      ).toEqual({ field: "starterPrompt", reason: "too-long" });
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

  it("computes thread toolOverrides updates cleanly when switching or reverting templates", () => {
    // Switching from default to coder preserves existing mcpServers/skills overrides.
    expect(
      buildNextThreadToolOverrides({
        currentOverrides: { mcpServers: { github: true }, skills: { review: false } },
        nextTemplateId: "coder",
        inheritedDefaultTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID,
      }),
    ).toEqual({
      mcpServers: { github: true },
      skills: { review: false },
      templateId: "coder",
    });

    // Reverting to default when inherited default is default clears templateId cleanly.
    expect(
      buildNextThreadToolOverrides({
        currentOverrides: { templateId: "coder", mcpServers: { github: true } },
        nextTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID,
        inheritedDefaultTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID,
      }),
    ).toEqual({
      mcpServers: { github: true },
    });

    // Reverting to default when project default is "coder" explicitly pins templateId: "default".
    expect(
      buildNextThreadToolOverrides({
        currentOverrides: { templateId: "minimal" },
        nextTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID,
        inheritedDefaultTemplateId: "coder",
      }),
    ).toEqual({
      templateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID,
    });

    // Passing null always clears templateId.
    expect(
      buildNextThreadToolOverrides({
        currentOverrides: { templateId: "minimal" },
        nextTemplateId: null,
        inheritedDefaultTemplateId: "coder",
      }),
    ).toEqual({});

    expect(isNonDefaultTemplate(undefined)).toBe(false);
    expect(isNonDefaultTemplate(DEFAULT_ENVIRONMENT_TEMPLATE_ID)).toBe(false);
    expect(isNonDefaultTemplate("coder")).toBe(true);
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
    ...createClonedTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder, new Set()),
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
    expect(validateTemplateDraft(invalid, new Set(), "create")).toEqual({
      field,
      reason: "too-long",
    });
  }
});

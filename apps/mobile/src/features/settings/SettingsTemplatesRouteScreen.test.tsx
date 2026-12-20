import {
  BUILTIN_ENVIRONMENT_TEMPLATE_IDS,
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEFAULT_SERVER_SETTINGS,
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  type EnvironmentId,
  type EnvironmentTemplate,
  type ProjectId,
  type ServerSettings,
} from "@deva/contracts";
import {
  resolveTemplateTitlePreview,
  estimateTemplateStartupBudget,
  findJitUnlockableComposerSkills,
  listEnvironmentTemplates,
} from "@deva/shared/environmentTemplates";
import { describe, expect, it } from "vite-plus/test";
import { pinSkillInToolOverrides } from "../../lib/threadToolOverrides";

import {
  createCloneTemplateDraft,
  createEditTemplateDraft,
  createEmptyCustomTemplateDraft,
  draftToPreviewTemplate,
  formatTemplateCompactBudget,
  formatTemplateStartupBudget,
  planCustomTemplateDeletePatch,
  planCustomTemplateSavePatch,
  PROVIDER_SUPPRESSION_ORDER,
  resolveTemplatesScreenPermissions,
  templateUsesNativeSuppression,
  validateCustomTemplateDraft,
} from "./environment-template-helpers";
import type { SettingsTarget } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";

const localEnvId = "local" as EnvironmentId;
const remoteEnvId = "remote" as EnvironmentId;
const projectId = "project" as ProjectId;

function makeSettingsTarget(
  environmentId: EnvironmentId,
  settings: ServerSettings,
  managedPolicy?: { readonly organization: string; readonly lockedSettings: readonly string[] },
): SettingsTarget {
  return {
    environmentId,
    label: String(environmentId),
    serverConfig: {
      settings,
      environment: { capabilities: { projectSettingsOverrides: true } },
      ...(managedPolicy ? { managedPolicy } : {}),
    },
  } as unknown as SettingsTarget;
}

describe("SettingsTemplatesRouteScreen logic", () => {
  it("lists all built-in presets with live startup token and byte budgets", () => {
    const templates = listEnvironmentTemplates(DEFAULT_SERVER_SETTINGS);
    expect(templates.map((template) => template.id)).toEqual([...BUILTIN_ENVIRONMENT_TEMPLATE_IDS]);

    const minimalBudget = estimateTemplateStartupBudget({
      template: BUILTIN_ENVIRONMENT_TEMPLATES.minimal,
      configuredMcpServerNames: ["github", "postgres"],
    });
    const defaultBudget = estimateTemplateStartupBudget({
      template: BUILTIN_ENVIRONMENT_TEMPLATES.default,
      configuredMcpServerNames: ["github", "postgres"],
    });

    expect(minimalBudget.totalTokens).toBeLessThan(defaultBudget.totalTokens);
    expect(formatTemplateStartupBudget(minimalBudget)).toMatch(/^~[\d,]+ tok · \d+\.\d KB$/);
    expect(formatTemplateCompactBudget(minimalBudget)).toMatch(/^~[\d,]+ tok$/);
  });

  it("exposes all 6 providers in the native suppression enforcement matrix", () => {
    expect(PROVIDER_SUPPRESSION_ORDER).toEqual([
      "claudeAgent",
      "codex",
      "pi",
      "opencode",
      "antigravity",
      "acpRegistry",
    ]);
    const capabilities = PROVIDER_SUPPRESSION_ORDER.map(
      (driver) => PROVIDER_TEMPLATE_SUPPRESSION_MATRIX[driver],
    );
    expect(capabilities.some((entry) => entry.nativeMcps === "enforced")).toBe(true);
    expect(capabilities.some((entry) => entry.nativeMcps === "partial")).toBe(true);
    expect(capabilities.some((entry) => entry.nativeMcps === "advisory")).toBe(true);
    expect(templateUsesNativeSuppression(BUILTIN_ENVIRONMENT_TEMPLATES.default)).toBe(false);
    expect(templateUsesNativeSuppression(BUILTIN_ENVIRONMENT_TEMPLATES.coder)).toBe(true);
    expect(templateUsesNativeSuppression(BUILTIN_ENVIRONMENT_TEMPLATES.minimal)).toBe(true);
  });

  it("clones a built-in preset into a non-colliding custom template save patch", () => {
    const existingIds = new Set<string>(BUILTIN_ENVIRONMENT_TEMPLATE_IDS);
    const draft = createCloneTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder, existingIds, [
      "github",
    ]);

    expect(draft.id).toBe("coder-copy");
    expect(draft.name).toBe("Coder Copy");
    expect(draft.idLocked).toBe(false);
    expect(draft.mode).toBe("allowlist");
    expect(draft.suppressNativeMcps).toBe(true);

    const validated = validateCustomTemplateDraft(draft, new Set());
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const patch = planCustomTemplateSavePatch(validated.template);
    expect(patch).toEqual({
      environmentTemplates: {
        "coder-copy": expect.objectContaining({
          id: "coder-copy",
          name: "Coder Copy",
          builtIn: false,
          mode: "allowlist",
          suppressNativeMcps: true,
        }),
      },
    });
  });

  it("creates and validates a custom template with toolkits, MCPs, skills, and child policy", () => {
    const base = createEmptyCustomTemplateDraft(new Set(BUILTIN_ENVIRONMENT_TEMPLATE_IDS));
    const edited = {
      ...base,
      id: "frontend-reviewer",
      name: "Frontend Reviewer",
      description: "Focused UI review profile",
      mode: "allowlist" as const,
      devaToolkits: {
        ...base.devaToolkits,
        html: "eager" as const,
        pullRequests: "deferred" as const,
      },
      mcpServers: ["github"],
      extraMcpServersText: "playwright",
      skillsAllowlistText: "test-t3-app, agent-browser",
      skillsTagsText: "ui, review",
      includeNativeSkills: false,
      suppressNativeMcps: true,
      childPolicyMode: "specific" as const,
      allowedChildTemplateIds: ["minimal", "research"],
    };

    const liveBudget = estimateTemplateStartupBudget({
      template: draftToPreviewTemplate(edited),
      configuredMcpServerNames: ["github", "playwright"],
    });
    expect(liveBudget.eagerToolkitCount).toBe(2);
    expect(liveBudget.deferredToolkitCount).toBe(1);
    expect(liveBudget.enabledMcpCount).toBe(2);

    const validated = validateCustomTemplateDraft(edited, new Set());
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    expect(planCustomTemplateSavePatch(validated.template)).toEqual({
      environmentTemplates: {
        "frontend-reviewer": expect.objectContaining({
          id: "frontend-reviewer",
          name: "Frontend Reviewer",
          description: "Focused UI review profile",
          builtIn: false,
          mcpServers: ["github", "playwright"],
          skills: {
            allowlist: ["test-t3-app", "agent-browser"],
            tags: ["ui", "review"],
            includeNativeSkills: false,
          },
          allowChildTemplates: ["minimal", "research"],
        }),
      },
    });

    // Built-in IDs and reserved MCP names are rejected.
    const builtInCollision = validateCustomTemplateDraft({ ...edited, id: "coder" }, new Set());
    expect(builtInCollision.ok).toBe(false);
    const reservedMcp = validateCustomTemplateDraft(
      { ...edited, extraMcpServersText: "deva-code" },
      new Set(),
    );
    expect(reservedMcp.ok).toBe(false);
  });

  it("edits an existing custom template with locked ID and deletes custom templates cleanly", () => {
    const existing: EnvironmentTemplate = {
      id: "qa-custom",
      name: "QA Custom",
      description: "Initial description",
      builtIn: false,
      mode: "allowlist",
      mcpServers: ["github"],
      devaToolkits: { html: "eager", message: "eager" },
      skills: { allowlist: [], tags: ["qa"], includeNativeSkills: false },
      suppressNativeMcps: true,
      allowChildTemplates: "attenuated",
    };
    const draft = createEditTemplateDraft(existing, ["github"]);
    expect(draft.idLocked).toBe(true);
    expect(draft.mcpServers).toEqual(["github"]);

    const validated = validateCustomTemplateDraft(
      { ...draft, name: "QA Updated", description: "Updated description" },
      new Set(["qa-custom"]),
    );
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(planCustomTemplateSavePatch(validated.template)).toEqual({
      environmentTemplates: {
        "qa-custom": expect.objectContaining({
          id: "qa-custom",
          name: "QA Updated",
          description: "Updated description",
          builtIn: false,
        }),
      },
    });

    // Deleting a non-default custom template only removes it.
    expect(
      planCustomTemplateDeletePatch({
        templateId: "qa-custom",
        currentDefaultTemplateId: "coder",
      }),
    ).toEqual({
      environmentTemplates: { "qa-custom": null },
    });

    // Deleting the active default custom template resets the default to "default".
    expect(
      planCustomTemplateDeletePatch({
        templateId: "qa-custom",
        currentDefaultTemplateId: "qa-custom",
      }),
    ).toEqual({
      environmentTemplates: { "qa-custom": null },
      defaultEnvironmentTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID,
    });

    const legacy = createEditTemplateDraft({ ...existing, id: "review", name: "Mine" }, []);
    const persisted = new Set(["review"]);
    expect(validateCustomTemplateDraft(legacy, persisted).ok).toBe(true);
    expect(validateCustomTemplateDraft(legacy, new Set()).ok).toBe(false);
    expect(validateCustomTemplateDraft({ ...legacy, idLocked: false }, persisted).ok).toBe(false);
    const removal = { templateId: "review", currentDefaultTemplateId: "coder" };
    expect(planCustomTemplateDeletePatch(removal)).toBeNull();
    expect(planCustomTemplateDeletePatch({ ...removal, allowLegacyBuiltInDelete: true })).toEqual({
      environmentTemplates: { review: null },
    });
    expect(
      planCustomTemplateDeletePatch({
        ...removal,
        templateId: "minimal",
        allowLegacyBuiltInDelete: true,
      }),
    ).toBeNull();

    // Built-in presets cannot be deleted.
    expect(
      planCustomTemplateDeletePatch({
        templateId: "coder",
        currentDefaultTemplateId: "coder",
      }),
    ).toBeNull();
  });

  it("plans default template selection across environment and project scopes", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      defaultEnvironmentTemplateId: "default",
      projectSettingsOverrides: {
        [projectId]: { defaultEnvironmentTemplateId: "coder" },
      },
    };
    const envTarget = makeSettingsTarget(localEnvId, settings);

    // Environment scope writes server-wide defaultEnvironmentTemplateId.
    const envTargets = resolveMobileSettingsTargets([envTarget], null);
    expect(uniformMobileSetting(envTargets, "defaultEnvironmentTemplateId")).toBe("default");
    expect(
      planMobileScopedSettingsPatch(envTargets, false, { defaultEnvironmentTemplateId: "minimal" }),
    ).toEqual([{ environmentId: localEnvId, patch: { defaultEnvironmentTemplateId: "minimal" } }]);

    // Project scope writes into projectSettingsOverrides and clears cleanly.
    const projectTargets = resolveMobileSettingsTargets(
      [envTarget],
      [{ environmentId: localEnvId, id: projectId }],
    );
    expect(uniformMobileSetting(projectTargets, "defaultEnvironmentTemplateId")).toBe("coder");
    expect(
      planMobileScopedSettingsPatch(projectTargets, true, {
        defaultEnvironmentTemplateId: "browser-qa",
      }),
    ).toEqual([
      {
        environmentId: localEnvId,
        patch: {
          projectSettingsOverrides: {
            [projectId]: { defaultEnvironmentTemplateId: "browser-qa" },
          },
        },
      },
    ]);
    expect(planMobileScopedSettingsClear(projectTargets, ["defaultEnvironmentTemplateId"])).toEqual(
      [
        {
          environmentId: localEnvId,
          patch: { projectSettingsOverrides: { [projectId]: null } },
        },
      ],
    );
  });

  it("gates mutations by settings-write permission, project scope, and managed policy", () => {
    const managedTarget = makeSettingsTarget(remoteEnvId, DEFAULT_SERVER_SETTINGS, {
      organization: "Acme Corp",
      lockedSettings: ["defaultEnvironmentTemplateId"],
    });
    const managedTargets = resolveMobileSettingsTargets([managedTarget], null);
    const managedReason = managedSettingReason(managedTargets, ["defaultEnvironmentTemplateId"]);
    expect(managedReason).toBe("Managed by Acme Corp.");

    expect(
      resolveTemplatesScreenPermissions({
        targetEnvironmentIds: [localEnvId],
        writableEnvironments: new Set(),
        projectSelected: false,
        pendingWrites: 0,
        managedDefaultReason: undefined,
        managedTemplatesReason: undefined,
      }),
    ).toEqual({
      canWriteSettings: false,
      canWriteDefaultTemplate: false,
      canWriteCustomTemplates: false,
    });

    expect(
      resolveTemplatesScreenPermissions({
        targetEnvironmentIds: [localEnvId],
        writableEnvironments: new Set([localEnvId]),
        projectSelected: true,
        pendingWrites: 0,
        managedDefaultReason: undefined,
        managedTemplatesReason: undefined,
      }),
    ).toEqual({
      canWriteSettings: true,
      canWriteDefaultTemplate: true,
      canWriteCustomTemplates: false,
    });

    expect(
      resolveTemplatesScreenPermissions({
        targetEnvironmentIds: [remoteEnvId],
        writableEnvironments: new Set([remoteEnvId]),
        projectSelected: false,
        pendingWrites: 0,
        managedDefaultReason: managedReason,
        managedTemplatesReason: undefined,
      }),
    ).toEqual({
      canWriteSettings: true,
      canWriteDefaultTemplate: false,
      canWriteCustomTemplates: true,
    });
  });

  it("round-trips starterPrompt through clone, edit, and preview drafts", () => {
    const existing: EnvironmentTemplate = {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
      id: "prompted",
      name: "Prompted",
      builtIn: false,
      starterPrompt: "Review the diff first.",
    };

    expect(createEmptyCustomTemplateDraft(new Set()).starterPrompt).toBe("");
    expect(createEditTemplateDraft(existing, []).starterPrompt).toBe("Review the diff first.");
    expect(createCloneTemplateDraft(existing, new Set(), []).starterPrompt).toBe(
      "Review the diff first.",
    );
    expect(createEditTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder, []).starterPrompt).toBe("");

    const draft = createEditTemplateDraft(existing, []);
    expect(draftToPreviewTemplate({ ...draft, starterPrompt: "  Trim me.  " }).starterPrompt).toBe(
      "Trim me.",
    );
  });

  it("omits an empty starterPrompt so the saved template stays sparse", () => {
    const base = createEmptyCustomTemplateDraft(new Set(BUILTIN_ENVIRONMENT_TEMPLATE_IDS));
    const draft = { ...base, id: "sparse", name: "Sparse", starterPrompt: "   \n  " };

    expect("starterPrompt" in draftToPreviewTemplate(draft)).toBe(false);
    const validated = validateCustomTemplateDraft(draft, new Set());
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect("starterPrompt" in validated.template).toBe(false);
    expect(
      "starterPrompt" in
        planCustomTemplateSavePatch(validated.template).environmentTemplates!.sparse!,
    ).toBe(false);
  });

  it("accepts a 2_000 character starterPrompt and rejects 2_001", () => {
    const base = createEmptyCustomTemplateDraft(new Set(BUILTIN_ENVIRONMENT_TEMPLATE_IDS));
    const named = { ...base, id: "long-prompt", name: "Long prompt" };

    const atLimit = validateCustomTemplateDraft(
      { ...named, starterPrompt: "a".repeat(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS) },
      new Set(),
    );
    expect(atLimit.ok).toBe(true);

    const overLimit = validateCustomTemplateDraft(
      { ...named, starterPrompt: "a".repeat(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS + 1) },
      new Set(),
    );
    expect(overLimit.ok).toBe(false);
    if (overLimit.ok) return;
    expect(overLimit.error).toContain("2,000");

    // Surrounding whitespace does not count toward the limit.
    const padded = validateCustomTemplateDraft(
      {
        ...named,
        starterPrompt: `  ${"a".repeat(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS)}  `,
      },
      new Set(),
    );
    expect(padded.ok).toBe(true);
  });

  it("counts the starterPrompt in the startup budget estimate", () => {
    const base = createEmptyCustomTemplateDraft(new Set(BUILTIN_ENVIRONMENT_TEMPLATE_IDS));
    const without = estimateTemplateStartupBudget({
      template: draftToPreviewTemplate(base),
      configuredMcpServerNames: [],
    });
    const withPrompt = estimateTemplateStartupBudget({
      template: draftToPreviewTemplate({ ...base, starterPrompt: "x".repeat(400) }),
      configuredMcpServerNames: [],
    });

    expect(without.starterPromptBytes).toBe(0);
    expect(withPrompt.starterPromptBytes).toBe(400);
    expect(withPrompt.totalBytes).toBe(without.totalBytes + 400);
    expect(withPrompt.totalTokens).toBeGreaterThan(without.totalTokens);
  });

  it("pins a JIT-unlocked skill for the thread without mutating the base template", () => {
    const baseTemplate = BUILTIN_ENVIRONMENT_TEMPLATES["browser-qa"];
    const baseAllowlistBefore = [...baseTemplate.skills.allowlist];
    const existingOverrides = {
      templateId: baseTemplate.id,
      mcpServers: { playwright: true },
    };

    expect(
      findJitUnlockableComposerSkills({
        text: "Run $test-t3-app and $secret-skill",
        template: baseTemplate,
        threadOverrides: existingOverrides,
      }),
    ).toEqual(["secret-skill"]);

    const updatedOverrides = pinSkillInToolOverrides(existingOverrides, "secret-skill");
    expect(updatedOverrides).toEqual({
      templateId: baseTemplate.id,
      mcpServers: { playwright: true },
      skills: { "secret-skill": true },
    });
    expect(existingOverrides).toEqual({
      templateId: baseTemplate.id,
      mcpServers: { playwright: true },
    });
    expect(baseTemplate.skills.allowlist).toEqual(baseAllowlistBefore);
    expect(
      findJitUnlockableComposerSkills({
        text: "Run $test-t3-app and $secret-skill",
        template: baseTemplate,
        threadOverrides: updatedOverrides,
      }),
    ).toEqual([]);
  });
});

it("round trips naming through clones, edits, and preview and checks length limits", () => {
  const fields = { titlePrefix: "Team:", titlePattern: "Team: {{area}}", hierarchyRole: "build" };
  const draft = {
    ...createCloneTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder, new Set(), []),
    titlePrefix: " Team: ",
    titlePattern: "Team: {{area}}",
  };
  const template = draftToPreviewTemplate(draft);
  expect(template).toMatchObject(fields);
  expect(createEditTemplateDraft(template, [])).toMatchObject(fields);
  expect(resolveTemplateTitlePreview({ template, sampleTitle: "Login" }).preview).toBe(
    "Team: Login",
  );
  for (const [field, max] of [
    ["titlePrefix", 32],
    ["titlePattern", 120],
  ] as const) {
    const invalid = { ...draft, [field]: "x".repeat(max + 1) };
    expect(validateCustomTemplateDraft(invalid, new Set()).ok).toBe(false);
  }
});

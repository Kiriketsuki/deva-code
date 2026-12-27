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
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { pinSkillInToolOverrides } from "../../lib/threadToolOverrides";

import {
  createCloneTemplateDraft,
  createEditTemplateDraft,
  createEmptyCustomTemplateDraft,
  draftToPreviewTemplate,
  formatTemplateCompactBudget,
  formatTemplateStartupBudget,
  groupTemplateTiles,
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

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: { targets: [] as unknown[], writeSettings: vi.fn() },
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views (react-native, the symbol, chip, menu, scroll and segmented controls), navigation (the Settings screen, the environment filter and menu) or device state (environment scopes and the settings writer). The screen, the role editor and inspector, the draft rules, Button, SettingsSection, SettingsSwitchRow, AppText and the settings writer input stay real. */
vi.mock("react-native", () => {
  const Box = (tag: "div" | "span") =>
    function Box(props: { children?: ReactNode; className?: string; accessibilityLabel?: string }) {
      const Tag = tag;
      return (
        <Tag className={props.className} aria-label={props.accessibilityLabel}>
          {props.children}
        </Tag>
      );
    };
  return {
    View: Box("div"),
    Text: Box("span"),
    ActivityIndicator: () => null,
    StyleSheet: { hairlineWidth: 1, create: (styles: unknown) => styles },
    Platform: {
      OS: "ios",
      select: (o: { ios?: unknown; default?: unknown }) => o.ios ?? o.default,
    },
    I18nManager: { isRTL: false },
    useWindowDimensions: () => ({ width: 390, height: 800, fontScale: 1 }),
    Pressable: (props: {
      children?: ReactNode;
      accessibilityLabel?: string;
      accessibilityRole?: string;
      accessibilityHint?: string;
      accessibilityState?: { checked?: boolean; disabled?: boolean };
      disabled?: boolean;
      onPress?: () => void;
    }) => (
      <button
        role={props.accessibilityRole}
        aria-checked={props.accessibilityState?.checked}
        aria-disabled={props.accessibilityState?.disabled}
        aria-description={props.accessibilityHint}
        aria-label={props.accessibilityLabel}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    ),
    Switch: (props: {
      accessibilityLabel?: string;
      value: boolean;
      disabled?: boolean;
      onValueChange: (value: boolean) => void;
    }) => (
      <input
        type="checkbox"
        role="switch"
        aria-label={props.accessibilityLabel}
        checked={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onValueChange(event.target.checked)}
      />
    ),
    TextInput: (props: {
      accessibilityLabel?: string;
      value?: string;
      editable?: boolean;
      onChangeText?: (text: string) => void;
    }) => (
      <input
        aria-label={props.accessibilityLabel}
        value={props.value}
        disabled={props.editable === false}
        onChange={(event) => props.onChangeText?.(event.target.value)}
      />
    ),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Chip", () => ({
  Chip: (props: { label: string; selected: boolean; onPress: () => void }) => (
    <button role="checkbox" aria-checked={props.selected} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({ Menu: Children }));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn() }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    selected: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    onSelect: (value: string) => void;
  }) => (
    <div role="radiogroup">
      {props.options.map((option) => (
        <button
          key={option.value}
          role="radio"
          aria-checked={option.value === props.selected}
          onClick={() => props.onSelect(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(["local"]),
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({
    title: "Filter",
    icon: "line.3.horizontal.decrease",
    items: [],
  }),
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    availableTargets: mocks.targets,
    projectGroups: [],
    selectedProjectKey: null,
  }),
}));
vi.mock("./useSettingsWriter", () => ({ useSettingsWriter: () => mocks.writeSettings }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SettingsTemplatesRouteScreen } from "./SettingsTemplatesRouteScreen";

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
  it("groups presets in picker order and keeps custom overrides out of the built-in groups", () => {
    const presets = Object.values(BUILTIN_ENVIRONMENT_TEMPLATES).reverse();
    const ids = (templates: EnvironmentTemplate[]) =>
      groupTemplateTiles(templates).map((group) => group.templates.map((item) => item.id));
    expect(ids(presets)).toEqual([
      ["default", "minimal"],
      ["owner", "orchestrator", "answerer"],
      ["coder", "fix", "review", "plan", "research", "browser-qa"],
    ]);
    const custom = { ...BUILTIN_ENVIRONMENT_TEMPLATES.owner, builtIn: false, name: "Custom" };
    expect(ids([BUILTIN_ENVIRONMENT_TEMPLATES.answerer, custom])).toEqual([
      ["answerer"],
      ["owner"],
    ]);
  });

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

  it("exposes all 7 providers in the native suppression enforcement matrix", () => {
    expect(PROVIDER_SUPPRESSION_ORDER).toEqual([
      "claudeAgent",
      "codex",
      "pi",
      "deepseekHarness",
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

  it("clones a built-in preset into a non-colliding custom role save patch", () => {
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

  it("creates and validates a custom role with toolkits, MCPs, skills, and child policy", () => {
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

  it("edits an existing custom role with locked ID and deletes custom roles cleanly", () => {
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
      extendedTools: false,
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

    // Deleting a non-default custom role only removes it.
    expect(
      planCustomTemplateDeletePatch({
        templateId: "qa-custom",
        currentDefaultTemplateId: "coder",
      }),
    ).toEqual({
      environmentTemplates: { "qa-custom": null },
    });

    // Deleting the active default custom role resets the default to "default".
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

  it("plans default role selection across environment and project scopes", () => {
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

  it("round-trips extendedTools through empty, clone, edit, and save", () => {
    const existing: EnvironmentTemplate = {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
      id: "admin",
      name: "Admin",
      builtIn: false,
      extendedTools: true,
    };

    expect(createEmptyCustomTemplateDraft(new Set()).extendedTools).toBe(false);
    expect(
      createCloneTemplateDraft(BUILTIN_ENVIRONMENT_TEMPLATES.coder, new Set(), []).extendedTools,
    ).toBe(false);
    expect(createCloneTemplateDraft(existing, new Set(), []).extendedTools).toBe(true);
    const draft = createEditTemplateDraft(existing, []);
    expect(draft.extendedTools).toBe(true);
    const validated = validateCustomTemplateDraft({ ...draft, extendedTools: false }, new Set());
    expect(draftToPreviewTemplate(draft).extendedTools).toBe(true);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.template.extendedTools).toBe(false);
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

describe("SettingsTemplatesRouteScreen field labels", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    root = createRoot(container);
    mocks.writeSettings.mockReset();
    mocks.writeSettings.mockResolvedValue(undefined);
    mocks.targets = [
      makeSettingsTarget(localEnvId, {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: { github: { enabled: true } },
      } as unknown as ServerSettings),
    ];
    act(() => root.render(<SettingsTemplatesRouteScreen />));
  });

  afterEach(() => {
    act(() => root.unmount());
  });

  const texts = () =>
    [...container.querySelectorAll("span, button")].map((node) => node.textContent ?? "");
  const named = (name: string) => {
    const node = container.querySelector(`[aria-label="${name}"]`);
    if (node === null) throw new Error(`No control named ${name}. Found: ${texts().join(" | ")}`);
    return node as HTMLInputElement;
  };
  const button = (label: string) => {
    const node = [...container.querySelectorAll("button")].find(
      (candidate) =>
        candidate.textContent === label || candidate.getAttribute("aria-label") === label,
    );
    if (node === undefined) throw new Error(`No button ${label}. Found: ${texts().join(" | ")}`);
    return node;
  };
  const type = (name: string, value: string) => {
    const input = named(name);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("copies the thread prompt, restrictions and tools to one machine", async () => {
    act(() =>
      root.render(
        <SettingsTemplatesRouteScreen
          key="copy"
          seed={{
            environmentId: localEnvId,
            template: BUILTIN_ENVIRONMENT_TEMPLATES.owner,
            threadRole: "owner",
            prompt: "Check first.",
            deny: ["merge"],
          }}
        />,
      ),
    );
    expect(named("Role prompt").value).toBe("Check first.");
    expect(mocks.writeSettings).not.toHaveBeenCalled();
    type("Name", "Lead");
    await act(async () => button("Create role").click());
    expect(mocks.writeSettings.mock.calls[0]?.[1]).toMatchObject([
      {
        environmentId: localEnvId,
        patch: {
          environmentTemplates: { lead: { skills: BUILTIN_ENVIRONMENT_TEMPLATES.owner.skills } },
          threadCustomRoles: [
            {
              id: "lead",
              name: "Lead",
              baseRole: "owner",
              prompt: "Check first.",
              deny: ["merge"],
            },
          ],
        },
      },
    ]);
  });

  it("offers accessible template choices without internal data and returns after selection", async () => {
    const custom = {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
      builtIn: false,
      id: "notes",
      name: "Notes",
      description: "",
      starterPrompt: "Private instructions",
    };
    mocks.targets = [
      makeSettingsTarget(localEnvId, {
        ...DEFAULT_SERVER_SETTINGS,
        environmentTemplates: { notes: custom },
      }),
    ];
    act(() => root.render(<SettingsTemplatesRouteScreen />));
    act(() => button("Default role, Default").click());
    expect(container.textContent).toContain("Your roles");
    expect(container.textContent).not.toMatch(/\{\{|tok|KB|Private instructions/);
    expect(button("Notes").textContent).toBe("Notes");
    expect(button("Default").getAttribute("role")).toBe("radio");
    expect(button("Default").getAttribute("aria-checked")).toBe("true");
    expect(button("Coder").getAttribute("aria-checked")).toBe("false");
    expect(button("Coder").getAttribute("aria-description")).toBe("Builds a change in the code");
    await act(async () => button("Coder").click());
    expect(mocks.writeSettings.mock.calls[0]?.[1]).toEqual([
      { environmentId: localEnvId, patch: { defaultEnvironmentTemplateId: "coder" } },
    ]);
    expect(container.querySelector('[role="radio"]')).toBeNull();
    button("Default role, Default");
  });

  it("blocks changes when the selected environment is read only", () => {
    mocks.targets = [makeSettingsTarget(remoteEnvId, DEFAULT_SERVER_SETTINGS)];
    act(() => root.render(<SettingsTemplatesRouteScreen />));
    act(() => button("Default role, Default").click());
    expect(button("Coder").getAttribute("aria-disabled")).toBe("true");
    expect(button("Coder").disabled).toBe(true);
    act(() => button("Coder").click());
    expect(mocks.writeSettings).not.toHaveBeenCalled();
  });

  it("names the allowed MCP servers, native provider switches and child spawning in the editor", () => {
    act(() => button("New custom role").click());

    expect(texts()).toEqual(
      expect.arrayContaining(["Allowed MCP servers", "Skills", "Child roles"]),
    );
    expect(named("Suppress native provider MCP servers").checked).toBe(true);
    expect(named("Include native provider skills").checked).toBe(false);
    expect(named("github").checked).toBe(false);
    named("Additional allowed MCP servers");
    named("Allowed skill names (comma-separated)");
    named("Allowed skill tags (comma-separated)");
    expect(button("Attenuated only").getAttribute("aria-checked")).toBe("true");
    button("All roles");
    button("Specific roles");
  });

  it("saves the same values under the new labels", async () => {
    act(() => button("New custom role").click());
    type("Name", "Reviewer");
    act(() => named("Include native provider skills").click());
    act(() => named("Suppress native provider MCP servers").click());
    act(() => named("github").click());
    type("Additional allowed MCP servers", "playwright");
    type("Allowed skill names (comma-separated)", "test-t3-app, agent-browser");
    type("Allowed skill tags (comma-separated)", "ui, review");
    act(() => button("Specific roles").click());
    act(() => button("Coder").click());
    await act(async () => button("Create role").click());

    expect(mocks.writeSettings).toHaveBeenCalledTimes(1);
    const [, writes] = mocks.writeSettings.mock.calls[0] as [unknown, Array<{ patch: unknown }>];
    expect(writes).toEqual([
      {
        environmentId: localEnvId,
        patch: {
          environmentTemplates: {
            reviewer: expect.objectContaining({
              mcpServers: ["github", "playwright"],
              suppressNativeMcps: false,
              skills: {
                allowlist: ["test-t3-app", "agent-browser"],
                tags: ["ui", "review"],
                includeNativeSkills: true,
              },
              allowChildTemplates: ["coder"],
            }),
          },
        },
      },
    ]);
  });

  it.each([
    { option: "Attenuated only", saved: "attenuated" },
    { option: "All roles", saved: "all" },
  ])("saves allowChildTemplates $saved from the $option option", async ({ option, saved }) => {
    act(() => button("New custom role").click());
    type("Name", "Wide");
    act(() => button(option).click());
    await act(async () => button("Create role").click());

    const [, writes] = mocks.writeSettings.mock.calls[0] as [unknown, Array<{ patch: unknown }>];
    expect(writes).toEqual([
      {
        environmentId: localEnvId,
        patch: {
          environmentTemplates: { wide: expect.objectContaining({ allowChildTemplates: saved }) },
        },
      },
    ]);
  });

  it("uses the editor names in the role details", () => {
    const row = [...container.querySelectorAll("button")].find((candidate) =>
      candidate.getAttribute("aria-label")?.startsWith("Coder, Allowlist, "),
    );
    if (row === undefined) throw new Error("The Coder preset row is missing.");
    act(() => row.click());
    expect(texts()).toEqual(
      expect.arrayContaining([
        "Allowed MCP servers",
        "Native provider MCP servers: Suppressed where supported",
        "Native provider skills: Suppressed where supported",
        "Allowed skill names: None",
        "Child roles",
        "Attenuated only (same or narrower)",
      ]),
    );
    expect(texts().some((text) => text.startsWith("Allowed skill tags: "))).toBe(true);
  });
});

describe("SettingsSwitchRow accessible names", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onValueChange = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    root = createRoot(container);
    onValueChange.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
  });

  const renderRow = (props: { value: boolean | null; accessibilityLabel?: string }) =>
    act(() =>
      root.render(
        <SettingsSwitchRow
          label="Local merge guard"
          value={props.value}
          onValueChange={onValueChange}
          accessibilityLabel={props.accessibilityLabel}
        />,
      ),
    );
  const switchControl = () => container.querySelector<HTMLInputElement>('[role="switch"]')!;
  const mixedButton = () => container.querySelector<HTMLButtonElement>('button[role="button"]')!;

  it("names the switch by its label when the caller passes no name", () => {
    renderRow({ value: true });

    expect(switchControl().getAttribute("aria-label")).toBe("Local merge guard");
  });

  it("names the switch by the passed name and keeps the visible label", () => {
    renderRow({ value: true, accessibilityLabel: "Enable Local merge guard now" });

    expect(switchControl().getAttribute("aria-label")).toBe("Enable Local merge guard now");
    expect(container.textContent).toBe("Local merge guard");
    act(() => switchControl().click());
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("keeps both names of the mixed action, with or without a passed name", () => {
    for (const accessibilityLabel of [undefined, "Enable Local merge guard now"]) {
      renderRow({ value: null, accessibilityLabel });

      expect(mixedButton().getAttribute("aria-label")).toBe(
        "Set Local merge guard on for selected environments",
      );
      expect(container.textContent).toContain("Mixed · Set on");
      act(() => mixedButton().click());
      expect(mixedButton().getAttribute("aria-label")).toBe(
        "Set Local merge guard off for selected environments",
      );
      expect(container.textContent).toContain("Mixed · Set off");
      expect(container.textContent).toContain("Local merge guard");
      act(() => root.render(null));
    }
  });
});

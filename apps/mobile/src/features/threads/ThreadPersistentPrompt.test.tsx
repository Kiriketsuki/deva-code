import catalogue from "../../i18n/translations/en.json";
import {
  buildMainMergeGrant,
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  summarizeThreadConstitution,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  type ServerSettings,
  type ThreadConstitution,
  type ThreadConstitutionSummary,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, useImperativeHandle, type ReactNode, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const commands = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  tools: vi.fn(),
  policy: vi.fn(),
  alert: vi.fn(),
  choose: vi.fn(),
  draft: vi.fn(),
  local: vi.fn(),
  navigate: vi.fn(),
  openLink: vi.fn(),
  markdown: null as
    | import("../../native/SelectableMarkdownText.types").SelectableMarkdownTextProps
    | null,
  selectEnvironment: vi.fn(),
  shell: vi.fn(),
  scrollTo: vi.fn(),
  denied: false,
  scope: true,
  barOverlap: 0,
  hardwareBack: null as (() => boolean) | null,
  onLayout: null as ((event: { nativeEvent: { layout: { y: number } } }) => void) | null,
}));

type ButtonProps = {
  children?: ReactNode;
  label?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { readonly checked?: boolean; readonly disabled?: boolean };
  className?: string;
  style?: { readonly top?: number };
  disabled?: boolean;
  onPress: () => void;
};
// The real Button names itself with accessibilityLabel and falls back to its label.
function Button({
  children,
  label,
  accessibilityLabel,
  accessibilityRole,
  accessibilityState,
  className,
  style,
  disabled,
  onPress,
}: ButtonProps) {
  return (
    <button
      type="button"
      role={accessibilityRole}
      aria-label={accessibilityLabel ?? label}
      aria-checked={accessibilityState?.checked}
      aria-disabled={accessibilityState?.disabled ?? (disabled ? true : undefined)}
      className={className}
      data-top={style?.top}
      disabled={disabled}
      onClick={() => onPress()}
    >
      {label ?? children}
    </button>
  );
}

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. Keep the real registry and command runner. */
vi.mock("react-native", () => ({
  Platform: { OS: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios" },
  useWindowDimensions: () => ({ width: 411, fontScale: 1 }),
  View: ({
    children,
    accessibilityLabel,
    accessibilityRole,
    className,
    style,
    onLayout,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    className?: string;
    style?: { marginTop?: number };
    onLayout?: (event: { nativeEvent: { layout: { y: number } } }) => void;
  }) => {
    if (onLayout) commands.onLayout = onLayout;
    return (
      <div
        role={accessibilityRole}
        aria-label={accessibilityLabel}
        className={className}
        data-overlap={style?.marginTop}
      >
        {children}
      </div>
    );
  },
  ScrollView: ({
    children,
    ref,
  }: {
    children?: ReactNode;
    ref?: Ref<{ scrollTo: (options: { y: number; animated?: boolean }) => void }>;
  }) => {
    useImperativeHandle(ref, () => ({ scrollTo: commands.scrollTo }));
    return <div>{children}</div>;
  },
  Pressable: Button,
  Switch: ({ accessibilityLabel }: { accessibilityLabel: string }) => (
    <span>{accessibilityLabel}</span>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: commands.navigate }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/backHandler", () => ({
  useHardwareBack: (active: boolean, onBack: () => boolean) => {
    commands.hardwareBack = active ? onBack : null;
  },
}));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: ({
    confirm,
    onBack,
    sheet,
  }: {
    confirm?: ButtonProps;
    onBack: () => void;
    sheet?: boolean;
  }) => (
    <div data-inset={sheet ? "embedded" : "route"}>
      <Button label="Back" onPress={onBack} />
      {confirm ? <Button {...confirm} /> : null}
    </div>
  ),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ appearance: { baseFontSize: 16 }, themeVariables: {} }),
}));
vi.mock("../files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
}));
vi.mock("../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => commands.openLink }));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: NonNullable<typeof commands.markdown>) => {
    commands.markdown = props;
    return <div>{props.markdown}</div>;
  },
}));
vi.mock("../../lib/mobileTheme", () => ({ themeColorWithAlpha: () => "transparent" }));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ smallIconSize: 16 }),
}));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: "div" }));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: ({ confirm, onClose }: { confirm?: ButtonProps; onClose: () => void }) => (
    <>
      <Button label="Back" onPress={onClose} />
      {confirm ? <Button {...confirm} /> : null}
    </>
  ),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: "div" }));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn() }));
vi.mock("../../components/ui/Dialog", () => ({ alert: commands.alert, choose: commands.choose }));
vi.mock("../../state/use-composer-drafts", () => ({
  useComposerDraftSettings: commands.local,
  updateComposerDraftSettings: commands.draft,
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => commands.scope,
  readEnvironmentScope: () => commands.scope,
  useEnvironmentScopeDenied: () => commands.denied,
}));
vi.mock("../../state/threads", () => ({
  threadEnvironment: {
    setToolOverrides: { run: commands.tools },
    setSettlePolicy: { run: commands.policy },
  },
}));
vi.mock("../../state/use-thread-detail", () => ({ useQuietThreadStructure: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({ useBarOverlap: () => commands.barOverlap }));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name, tintColorClassName }: { name: string; tintColorClassName?: string }) => (
    <span data-symbol={name} data-tint-color-class={tintColorClassName} />
  ),
}));
vi.mock("../../components/ui/Button", () => ({ Button }));
vi.mock("./TuneWithAgent", () => ({ TuneWithAgent: () => <i>Tune</i> }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    accessibilityLabel,
    children,
  }: {
    accessibilityLabel?: string;
    children: ReactNode;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    editable,
    value,
    onChangeText,
  }: {
    accessibilityLabel?: string;
    editable: boolean;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={accessibilityLabel}
      readOnly={!editable}
      value={value}
      onInput={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: commands.shell }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: () => settings,
    configValueAtom: () => serverConfigAtom,
  },
}));
vi.mock("../../state/threadConstitution", () => ({
  threadConstitutionEnvironment: {
    cachedAtom: () => cached,
    get: { run: commands.get },
    update: { run: commands.update, permissionAtom: () => permission },
  },
}));
vi.mock("../settings/settings-environment-filter", () => ({
  useSelectSettingsEnvironment: () => commands.selectEnvironment,
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { computeMainMergesScrollY, ThreadConstitutionSheet } from "./ThreadConstitutionSheet";
import { ThreadHeaderActions } from "./ThreadHeaderActions";
import { ThreadPersistentPromptCard } from "./ThreadPersistentPromptCard";

const settings = Atom.make<ServerSettings | null>(null);
const serverConfigAtom = Atom.make<{
  readonly environment: {
    readonly databaseMigration?: number | null;
    readonly capabilities?: { threadSettlePolicy: boolean };
  };
} | null>(null);
const cached = Atom.make<ThreadConstitution | null>(null);
const permission = Atom.make(true).pipe(Atom.keepAlive);
const params = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const original: ThreadConstitution = {
  threadId: params.threadId,
  threadRole: "worker",
  stakeholders: [],
  mainMergeGrant: null,
  promptSnapshot: "",
  promptRevision: NonNegativeInt.make(1),
  promptSourceHash: "",
  threadDoc: "Write tests first.",
  revision: NonNegativeInt.make(1),
  updatedAt: IsoDateTime.make("2026-12-19T00:00:00.000Z"),
};
const latest = { ...original, threadDoc: "New instructions.", revision: NonNegativeInt.make(2) };

function setup(
  initial: ThreadConstitution | null,
  canEdit = true,
  initialSettings: ServerSettings | null = DEFAULT_SERVER_SETTINGS,
  initialServerConfig: {
    readonly environment: {
      readonly databaseMigration?: number | null;
      readonly capabilities?: { threadSettlePolicy: boolean };
    };
  } | null = { environment: { databaseMigration: 175 } },
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  registry.set(settings, initialSettings);
  registry.set(serverConfigAtom, initialServerConfig);
  registry.set(cached, initial);
  registry.set(permission, canEdit);
  const respond = (constitution: ThreadConstitution) =>
    Effect.sync(() => {
      registry.set(cached, constitution);
      return { constitution };
    });
  commands.get.mockReset().mockReturnValue(respond(initial ?? original));
  commands.update.mockReset().mockReturnValue(respond(latest));
  commands.alert.mockReset();
  commands.choose.mockReset();
  commands.tools.mockReset().mockReturnValue(Effect.void);
  commands.policy.mockReset().mockReturnValue(Effect.void);
  commands.local.mockReset().mockReturnValue({});
  commands.draft.mockReset();
  commands.navigate.mockReset();
  commands.selectEnvironment.mockReset();
  commands.shell.mockReset();
  commands.scrollTo.mockReset();
  commands.scope = true;
  commands.denied = false;
  commands.barOverlap = 0;
  commands.onLayout = null;
  commands.openLink.mockReset();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (element: ReactNode) =>
    act(async () => {
      root.render(<RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>);
    });
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent?.endsWith(label));
  const named = (name: string) =>
    [...container.querySelectorAll("[aria-label]")].find(
      (item) => item.getAttribute("aria-label") === name,
    );
  return {
    container,
    button,
    named,
    respond,
    leave: () => render(null),
    render,
    newSheet: () =>
      render(<ThreadConstitutionSheet route={{ params: { ...params, draftKey: "draft" } }} />),
    tap: (label: string) => act(async () => (named(label) as HTMLButtonElement).click()),
    card: (
      summary?: ThreadConstitutionSummary,
      template: import("@deva/contracts").EnvironmentTemplate = BUILTIN_ENVIRONMENT_TEMPLATES.default,
    ) => render(<ThreadPersistentPromptCard {...params} summary={summary} template={template} />),
    sheet: (
      focusSection?: import("./thread-settings-routes").ThreadConstitutionRouteParams["focusSection"],
    ) => render(<ThreadConstitutionSheet route={{ params: { ...params, focusSection } }} />),
    press: (label: string) => act(async () => button(label)!.click()),
    edit: (text: string) =>
      act(() => {
        const input = container.querySelector("textarea")!;
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

describe("ThreadPersistentPromptCard", () => {
  it("uses one name throughout the phone catalogue", () => {
    // A pull request template is a repository file. Roles use the name Constitution.
    expect(JSON.stringify(catalogue)).not.toMatch(/(?<!pull request )\btemplates?\b/i);
  });
  it("names Owner once and describes the job", async () => {
    using screen = setup({ ...original, threadRole: "owner" });
    await screen.card(undefined, BUILTIN_ENVIRONMENT_TEMPLATES.owner);
    expect(screen.container.textContent?.match(/Owner/g)).toHaveLength(1);
    expect(screen.container.textContent).toContain("Leads a project and starts other threads");
  });
  it("distinguishes a saved role from another role's tools", async () => {
    using screen = setup(original);
    await screen.card(undefined, BUILTIN_ENVIRONMENT_TEMPLATES.owner);
    expect(screen.container.textContent).toContain("Worker");
    expect(screen.container.textContent).toContain("Tools and skills from Owner");
    expect(screen.named("View Constitution, Worker")).toBeDefined();
  });

  it("opens an empty read-only Constitution without fetching body text for the card", async () => {
    using screen = setup(null, false);
    await screen.card();
    await screen.tap("View Constitution, Default");
    expect(commands.navigate).toHaveBeenCalledWith("ThreadSettingsConstitution", params);
    expect(commands.get).not.toHaveBeenCalled();
  });
});

describe("ThreadConstitutionSheet", () => {
  it.runIf(process.env.T3_MOBILE_TEST_PLATFORM === "android")(
    "lets the Android route supply the status bar inset",
    async () => {
      using screen = setup(original);
      await screen.sheet();
      expect(screen.container.querySelector('[data-inset="route"]')).not.toBeNull();
    },
  );

  it("reports both totals for a role with an explicit skill list", async () => {
    const sample = {
      ...BUILTIN_ENVIRONMENT_TEMPLATES.owner,
      id: "sample",
      builtIn: false,
      skills: {
        allowlist: Array.from({ length: 12 }, (_, index) => `skill-${index}`),
        tags: [],
        includeNativeSkills: false,
      },
    };
    using screen = setup({ ...original, threadRole: "owner" }, true, {
      ...DEFAULT_SERVER_SETTINGS,
      environmentTemplates: { sample },
    });
    commands.shell.mockReturnValue({ toolOverrides: { templateId: sample.id } });
    await screen.sheet();
    expect(screen.named("Tools and skills, 63 tools, 12 skills")).toBeDefined();
  });

  it("keeps the shell role name on both read-only surfaces without a local role definition", async () => {
    const doc = { ...original, customRoleId: "missing" };
    const longName = "Planner of very long translated role names ".repeat(3).trim();
    const summary = { ...summarizeThreadConstitution(doc), customRoleName: longName };
    using screen = setup(doc, false);
    commands.shell.mockReturnValue({ constitutionSummary: summary });
    await screen.card(summary);
    expect(screen.container.textContent).toContain(longName);
    await screen.tap(`View Constitution, ${longName}`);
    expect(commands.navigate).toHaveBeenCalledWith("ThreadSettingsConstitution", params);
    await screen.sheet();
    expect(screen.container.textContent).toContain(longName);
    expect(screen.button("Change")).toBeUndefined();
    expect(screen.named("Write, not allowed")).toBeDefined();
    expect(screen.named("Merge, not allowed")).toBeDefined();
    expect(screen.named("Start threads, not allowed")).toBeDefined();
    expect(screen.container.textContent).toContain("This Constitution is read-only.");
    expect(screen.button("Edit")).toBeUndefined();
    expect(screen.button("Save as my own role")).toBeUndefined();
    expect(screen.button("Save")).toBeUndefined();
    expect(commands.update).not.toHaveBeenCalled();
  });

  it("counts explicit tools and skill pins and explains a denied merge", async () => {
    using screen = setup({ ...original, threadRole: "reviewer" });
    commands.shell.mockReturnValue({
      toolOverrides: { templateId: "minimal", skills: { sample: true, other: false } },
    });
    await screen.sheet();
    expect(screen.named("Tools and skills, 1 tool, 1 skill")).toBeDefined();
    expect(screen.named("Merge rules, No merges")).toBeDefined();
  });

  it("shows only known counts and applies the stakeholder rule to the merge mark", async () => {
    using screen = setup({ ...original, threadRole: "orch" });
    commands.shell.mockReturnValue({ toolOverrides: { templateId: "orchestrator" } });
    await screen.sheet();
    expect(screen.named("Write, allowed")).toBeDefined();
    expect(screen.named("Merge, not allowed")).toBeDefined();
    expect(screen.container.textContent).toMatch(/\d+ tools/);
    expect(screen.container.textContent).not.toMatch(/\d+ skills/);
  });

  it("keeps text when returning to the model list and reopening the page", async () => {
    using screen = setup(original);
    await screen.sheet();
    await screen.tap("Edit Instructions (THREAD.md)");
    screen.edit("Keep this text");
    await screen.leave();
    await screen.sheet();
    expect(screen.container.textContent).toContain("Keep this text");
  });

  it("uses SelectionRows for Main merges presets, updates Effective permissions heading on draft, and links to computer settings", async () => {
    using screen = setup({ ...original, threadRole: "owner" });
    await screen.sheet("main-merges");
    expect(screen.container.textContent).toContain("Main merges");
    expect(screen.container.textContent).toContain("Main merges preset");
    expect(screen.container.textContent).toContain("Effective permissions");
    expect(screen.container.textContent).not.toContain("Effective permissions after you save");
    const appliesNowLabel = "Applies now. Human only. You approve each merge into main. Default.";
    expect(screen.named(appliesNowLabel)).toBeDefined();

    const radios = () => [
      ...screen.container.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ];
    expect(radios()).toHaveLength(4);
    const radioByTitle = (title: string) =>
      radios().find((row) => row.getAttribute("aria-label")?.startsWith(`${title}, `));

    const humanRow = radioByTitle("Human only")!;
    expect(humanRow.getAttribute("aria-checked")).toBe("true");
    expect(humanRow.disabled).toBe(false);
    expect(humanRow.className).toContain(
      process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "min-h-18" : "min-h-14",
    );
    expect(humanRow.querySelector('[data-symbol="checkmark"]')).not.toBeNull();
    expect(radioByTitle("Standard")?.getAttribute("aria-checked")).toBe("false");
    expect(radioByTitle("Standard")?.querySelector('[data-symbol="checkmark"]')).toBeNull();

    // Tapping the already-chosen row must not mark the draft dirty.
    await act(async () => {
      humanRow.click();
    });
    expect(screen.button("Save")?.disabled).toBe(true);
    expect(screen.container.textContent).not.toContain("Effective permissions after you save");

    const autonomousRow = radioByTitle("Autonomous")!;
    expect(autonomousRow.textContent).toContain(
      "Merges into main without asking you, when its saved requirements pass.",
    );
    await act(async () => {
      autonomousRow.click();
    });
    expect(radioByTitle("Autonomous")?.getAttribute("aria-checked")).toBe("true");
    expect(radioByTitle("Autonomous")?.querySelector('[data-symbol="checkmark"]')).not.toBeNull();
    expect(radioByTitle("Human only")?.getAttribute("aria-checked")).toBe("false");
    expect(radioByTitle("Autonomous")?.textContent).toContain(
      "Merges into main without asking you, when CI checks pass and the PR is clean.",
    );
    expect(screen.container.textContent).toContain(
      "Each merge targets the exact commit and appears in the audit log.",
    );
    expect(screen.container.textContent).toContain("CI checks passing");
    expect(screen.container.textContent).toContain("Daily merge limit: Unlimited");
    expect(screen.container.textContent).toContain("Effective permissions after you save");
    // Unsaved draft edits must not change the Applies now row.
    expect(screen.named(appliesNowLabel)).toBeDefined();

    // Changing Autonomous limits updates the chosen Autonomous row subtitle live.
    const lineLimitInput = screen.named("Line limit") as HTMLTextAreaElement;
    act(() => {
      lineLimitInput.value = "250";
      lineLimitInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(radioByTitle("Autonomous")?.textContent).toContain("at most 250 lines");

    expect(screen.named("Open computer settings")).toBeDefined();
    await screen.press("Open computer settings");
    expect(commands.selectEnvironment).toHaveBeenCalledWith(params.environmentId);
    expect(commands.navigate).toHaveBeenCalledWith("SettingsGovernance", {
      environmentId: params.environmentId,
    });

    await screen.press("Revert");
    expect(screen.container.textContent).toContain("Effective permissions");
    expect(screen.container.textContent).not.toContain("Effective permissions after you save");

    await act(async () => {
      radioByTitle("Autonomous")!.click();
    });
    await screen.press("Save");
    expect(commands.update.mock.calls[0]?.[1].input.mainMergeGrant).toEqual({
      preset: "autonomous",
    });
  });

  it("disables preset SelectionRows when read-only while keeping the selected checkmark clear", async () => {
    const standardOwner: ThreadConstitution = {
      ...original,
      threadRole: "owner",
      mainMergeGrant: buildMainMergeGrant("standard", {
        updatedAt: "2026-12-19T00:00:00.000Z",
        updatedBy: "user",
      }),
    };
    using screen = setup(standardOwner, false);
    await screen.sheet("main-merges");
    const radios = [...screen.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios).toHaveLength(4);
    for (const row of radios) {
      expect(row.disabled).toBe(true);
      expect(row.getAttribute("aria-disabled")).toBe("true");
    }
    const standardRow = radios.find((row) =>
      row.getAttribute("aria-label")?.startsWith("Standard, "),
    )!;
    expect(standardRow.getAttribute("aria-checked")).toBe("true");
    const checkmark = standardRow.querySelector('[data-symbol="checkmark"]');
    expect(checkmark).not.toBeNull();
    // Only the text wrapper carries opacity-45; the checkmark itself stays at full contrast.
    expect(standardRow.className).not.toContain("opacity-45");
    expect(checkmark?.closest(".opacity-45")).toBeNull();
  });

  it("ignores a stale cached constitution in Applies now when the shell summary has a higher revision", async () => {
    const staleCached: ThreadConstitution = {
      ...original,
      threadRole: "owner",
      mainMergeGrant: null,
      revision: NonNegativeInt.make(1),
    };
    using screen = setup(staleCached);
    // Keep the refetch pending so the editor still holds the stale cache.
    commands.get.mockReturnValue(Effect.never);
    commands.shell.mockReturnValue({
      constitutionSummary: {
        threadRole: "owner",
        revision: NonNegativeInt.make(2),
        promptRevision: NonNegativeInt.make(1),
        hasThreadDoc: false,
        mainMergePreset: "standard",
      },
    });
    await screen.sheet("main-merges");
    expect(
      screen.named(
        "Applies now. Standard. At most 400 changed lines and 3 automatic merges a day. CI, coverage, and independent review must pass. Set in: this thread.",
      ),
    ).toBeDefined();
    expect(
      screen.named("Applies now. Human only. You approve each merge into main. Default."),
    ).toBeUndefined();
  });

  it("shows Rule not reported instead of Human only when cache is stale on an older server", async () => {
    const staleCached: ThreadConstitution = {
      ...original,
      threadRole: "owner",
      mainMergeGrant: null,
      revision: NonNegativeInt.make(1),
    };
    using screen = setup(staleCached, true, DEFAULT_SERVER_SETTINGS, { environment: {} });
    commands.get.mockReturnValue(Effect.never);
    commands.shell.mockReturnValue({
      constitutionSummary: {
        threadRole: "owner",
        revision: NonNegativeInt.make(2),
        promptRevision: NonNegativeInt.make(1),
        hasThreadDoc: false,
      },
    });
    await screen.sheet("main-merges");
    expect(
      screen.named(
        "Applies now. Rule not reported. This server does not report the merge rule here. Open this thread to check it. Older server.",
      ),
    ).toBeDefined();
    expect(
      screen.named("Applies now. Human only. You approve each merge into main. Default."),
    ).toBeUndefined();
  });

  it("holds Applies now in loading when cache is stale and server config is not loaded yet", async () => {
    const staleCached: ThreadConstitution = {
      ...original,
      threadRole: "owner",
      mainMergeGrant: null,
      revision: NonNegativeInt.make(1),
    };
    using screen = setup(staleCached, true, DEFAULT_SERVER_SETTINGS, null);
    commands.get.mockReturnValue(Effect.never);
    commands.shell.mockReturnValue({
      constitutionSummary: {
        threadRole: "owner",
        revision: NonNegativeInt.make(2),
        promptRevision: NonNegativeInt.make(1),
        hasThreadDoc: false,
      },
    });
    await screen.sheet("main-merges");
    expect(screen.container.textContent).toContain("Loading merge rule…");
    expect(
      screen.named("Applies now. Human only. You approve each merge into main. Default."),
    ).toBeUndefined();
  });

  it("holds the Applies now row in loading state until server settings arrive", async () => {
    using screen = setup({ ...original, threadRole: "owner" }, true, null);
    await screen.sheet("main-merges");
    expect(screen.container.textContent).toContain("Loading merge rule…");
    expect(
      screen.named("Applies now. Human only. You approve each merge into main. Default."),
    ).toBeUndefined();
  });

  it("shows Paused in Applies now when main merges are paused on the machine", async () => {
    using screen = setup({ ...original, threadRole: "owner" }, true, {
      ...DEFAULT_SERVER_SETTINGS,
      governanceMainAutoMergePaused: true,
    });
    await screen.sheet("main-merges");
    expect(
      screen.named(
        "Applies now. Paused. Main merges are paused on this machine. Saved rule: Human only.",
      ),
    ).toBeDefined();
    expect(screen.container.textContent).not.toContain("Paused on this machine");
  });

  it("computes Main merges scroll offset with top padding and bar overlap", () => {
    expect(computeMainMergesScrollY(109, 0)).toBe(93);
    expect(computeMainMergesScrollY(10, 0)).toBe(0);
    expect(computeMainMergesScrollY(109, 56)).toBe(37);
    expect(computeMainMergesScrollY(40, 56)).toBe(-32);
    expect(computeMainMergesScrollY(10, 56)).toBe(-56);
  });

  it("waits for initial load before scrolling to Main merges and accounts for bar overlap", async () => {
    const ownerDoc: ThreadConstitution = { ...original, threadRole: "owner" };
    {
      using screen = setup(ownerDoc);
      let resolveGet: (value: { readonly constitution: ThreadConstitution }) => void = () => {};
      commands.get.mockReturnValue(
        Effect.promise(
          () =>
            new Promise<{ readonly constitution: ThreadConstitution }>((resolve) => {
              resolveGet = resolve;
            }),
        ),
      );

      await screen.sheet("main-merges");
      expect(screen.container.textContent).toContain("Loading…");
      expect(commands.onLayout).not.toBeNull();
      // While Loading… sits above Main merges, layout.y is inflated and must not lock the scroll.
      act(() => {
        commands.onLayout?.({ nativeEvent: { layout: { y: 140 } } });
      });
      expect(commands.scrollTo).not.toHaveBeenCalled();

      await act(async () => {
        resolveGet({ constitution: ownerDoc });
        await Promise.resolve();
      });
      expect(screen.container.textContent).not.toContain("Loading…");
      act(() => {
        commands.onLayout?.({ nativeEvent: { layout: { y: 109 } } });
      });
      expect(commands.scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 93, animated: true });
      // Subsequent layout passes must not yank the user's scroll position.
      act(() => {
        commands.onLayout?.({ nativeEvent: { layout: { y: 109 } } });
      });
      expect(commands.scrollTo).toHaveBeenCalledTimes(1);
    }

    // On iOS, a translucent sheet header overlaps the top of the scroll view.
    {
      using iosScreen = setup(ownerDoc);
      commands.barOverlap = 56;
      await iosScreen.sheet("main-merges");
      act(() => {
        commands.onLayout?.({ nativeEvent: { layout: { y: 109 } } });
      });
      expect(commands.scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 37, animated: true });
    }
  });
  it("clears the native title even while the draft is preparing", async () => {
    using screen = setup(original);
    for (const overlap of [96, 0]) {
      commands.barOverlap = overlap;
      await screen.render(<ThreadHeaderActions target={null} />);
      const button = screen.container.querySelector("button")!;
      expect(button.disabled).toBe(true);
      expect(button.parentElement?.dataset.overlap).toBe(String(overlap));
    }
  });

  it("keeps Constitution first and opens the right saved, draft or queued thread", async () => {
    using screen = setup(original);
    const files = vi.fn();
    const actions = [{ icon: "folder" as const, accessibilityLabel: "Files", onPress: files }];
    const menus = [{ icon: "terminal" as const, title: "Terminal", items: [] }];
    for (const target of [
      params,
      { ...params, draftKey: "draft" },
      { ...params, queued: {} },
      null,
    ]) {
      commands.navigate.mockClear();
      const role = target === params ? "Owner" : null;
      await screen.render(
        <ThreadHeaderActions
          target={target}
          role={role}
          actions={actions}
          menus={menus}
          width={role ? 390 : 320}
        />,
      );
      const first = screen.container.querySelector("button")!;
      expect(first.textContent).toContain("Constitution");
      if (role) expect(first.textContent).toContain(role);
      expect(screen.named("Files")).toBeDefined();
      expect(screen.named("Terminal")).toBeDefined();
      await act(async () => first.click());
      if (target)
        expect(commands.navigate).toHaveBeenCalledExactlyOnceWith("ThreadConstitution", target);
      else expect(first.disabled).toBe(true);
      expect(files).not.toHaveBeenCalled();
    }
  });

  it("names the editor, its document field and the separate Role prompt", async () => {
    using screen = setup({ ...original, promptSnapshot: "Review every change." });
    await screen.sheet();
    expect(screen.container.textContent).toContain("Worker");
    expect(screen.container.textContent).toContain("Instructions (THREAD.md)");
    expect(screen.container.textContent).toContain("Role prompt");
    expect(screen.container.textContent).toContain("Review every change.");
    expect(screen.container.textContent).toMatch(
      /Instructions .*Settle policy.*Decision authority.*Role prompt/s,
    );
  });

  it("keeps the long Instructions warning off the separate policy write", async () => {
    using screen = setup(
      { ...original, threadDoc: "Keep this instruction. ".repeat(1_000) },
      true,
      DEFAULT_SERVER_SETTINGS,
      {
        environment: { capabilities: { threadSettlePolicy: true } },
      },
    );
    commands.shell.mockReturnValue({ hierarchyRole: "owner" });
    await screen.sheet();
    expect(screen.container.textContent).toContain("exceeds the byte limit");
    await screen.tap("Settle policy, Immune from Owner");
    expect(screen.container.textContent).not.toContain("exceeds the byte limit");
    expect(screen.container.textContent).toContain("Saves immediately");
  });

  it("keeps an authority edit with the document and saves only the thread policy immediately", async () => {
    using screen = setup(original, true, DEFAULT_SERVER_SETTINGS, {
      environment: { capabilities: { threadSettlePolicy: true } },
    });
    commands.shell.mockReturnValue({ hierarchyRole: "owner", group: { id: "group" } });
    await screen.sheet();
    await screen.tap("Edit Instructions (THREAD.md)");
    screen.edit("Keep this draft");
    await screen.tap("Back");
    await screen.tap("Decision authority, Ask first");
    await screen.tap("Act on routine and log, Handle routine work and record each choice.");
    await screen.tap("Back");
    await screen.tap("Settle policy, Immune from Owner");
    expect(screen.button("Save")).toBeUndefined();
    expect(screen.container.textContent).toContain("Saves immediately");
    expect(screen.named("Inherit from role, Immune from Owner")?.getAttribute("aria-checked")).toBe(
      "true",
    );
    const choices = [...screen.container.querySelectorAll('[role="radio"]')];
    expect(choices.map((row) => row.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "Inherit from role",
      "Immune",
      "Explicit only",
      "Auto",
    ]);
    expect(screen.container.textContent).toContain(
      "Pins, open child threads, open waits and Needs You cards also keep it open.",
    );
    await screen.tap("Inherit from role, Immune from Owner");
    expect(commands.policy).not.toHaveBeenCalled();
    await screen.tap("Explicit only, Settles only when someone settles it.");
    expect(commands.policy).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      environmentId: params.environmentId,
      input: { threadId: params.threadId, settlePolicy: "explicit" },
    });
    expect(commands.update).not.toHaveBeenCalled();
    await screen.tap("Back");
    await screen.press("Save");
    expect(commands.update).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      environmentId: params.environmentId,
      input: {
        threadId: params.threadId,
        expectedRevision: original.revision,
        standingAuthority: "act-and-log",
        threadDoc: "Keep this draft",
      },
    });
  });

  it("resets only the chosen thread to its role default and reports a failed write", async () => {
    using screen = setup(original, true, DEFAULT_SERVER_SETTINGS, {
      environment: { capabilities: { threadSettlePolicy: true } },
    });
    commands.shell.mockReturnValue({ hierarchyRole: "orch", settlePolicy: "auto" });
    await screen.sheet("settle-policy");
    expect(
      screen.named("Auto, Follows the auto-settle settings.")?.getAttribute("aria-checked"),
    ).toBe("true");
    commands.policy.mockReturnValueOnce(Effect.fail("offline"));
    await screen.tap("Inherit from role, Explicit only from Orchestrator");
    expect(commands.alert).toHaveBeenCalledWith(
      "Could not update the settle policy",
      expect.any(String),
    );
    await screen.tap("Inherit from role, Explicit only from Orchestrator");
    expect(commands.policy).toHaveBeenCalledTimes(2);
    expect(commands.policy).toHaveBeenLastCalledWith(expect.anything(), {
      environmentId: params.environmentId,
      input: { threadId: params.threadId, settlePolicy: "inherit" },
    });
    expect(commands.update).not.toHaveBeenCalled();
  });

  it("opens either shortcut without a write and blocks a read-only or unsupported change", async () => {
    using screen = setup({ ...original, standingAuthority: "autonomous" }, false);
    commands.shell.mockReturnValue({ hierarchyRole: "orch" });
    await screen.sheet("decision-authority");
    const selected = screen.container.querySelector<HTMLButtonElement>(
      '[role="radio"][aria-checked="true"]',
    );
    expect(selected?.textContent).toContain("Decide within limits");
    expect(selected?.disabled).toBe(true);
    await screen.sheet("settle-policy");
    expect(screen.container.textContent).toContain("does not support per-thread settle policies");
    expect(screen.container.querySelector('[role="radio"]')).toBeNull();
    expect(commands.policy).not.toHaveBeenCalled();
    expect(commands.update).not.toHaveBeenCalled();
  });

  it("shows a text that a person applied elsewhere, and keeps own edits", async () => {
    using screen = setup(original);
    const shellWith = (constitution: ThreadConstitution) =>
      commands.shell.mockReturnValue({
        constitutionSummary: summarizeThreadConstitution(constitution),
      });
    shellWith(original);
    await screen.sheet();
    expect(commands.get).toHaveBeenCalledOnce();
    expect(screen.container.textContent).toContain("Tune");

    commands.get.mockReturnValue(screen.respond(latest));
    shellWith(latest);
    await screen.sheet();
    expect(commands.get).toHaveBeenCalledTimes(2);
    expect(screen.container.textContent).toContain("New instructions.");
    expect(screen.container.textContent).not.toContain("Loading");

    await screen.tap("Edit Role prompt");
    await screen.edit("My own prompt");
    const applied = { ...latest, threadDoc: "Applied.", revision: NonNegativeInt.make(3) };
    commands.get.mockReturnValue(screen.respond(applied));
    shellWith(applied);
    await screen.sheet();
    expect(screen.container.querySelector("textarea")!.value).toBe("My own prompt");
    await screen.press("Back");
    expect(screen.container.textContent).toContain("Applied.");
  });

  it("is read-only and offers no helper on a draft or on a helper thread", async () => {
    using screen = setup(original);
    commands.shell.mockReturnValue({
      constitutionSummary: {
        ...summarizeThreadConstitution(original),
        tunesThreadId: ThreadId.make("target"),
      },
    });
    await screen.sheet();
    expect(screen.container.textContent).toContain("This Constitution is read-only.");
    expect(screen.container.textContent).not.toContain("Tune");
    await screen.newSheet();
    expect(screen.container.textContent).not.toContain("Tune");
  });

  it("reports a failed load as a Constitution error", async () => {
    using screen = setup(null);
    commands.get.mockReturnValue(Effect.fail("offline"));
    await screen.sheet();
    expect(screen.container.textContent).toContain("Could not load the Constitution.");
    expect(screen.container.querySelector("textarea")).toBeNull();
  });

  it("reports a failed save and keeps the edit", async () => {
    using screen = setup(original);
    commands.update.mockReturnValue(Effect.fail({ reason: "offline" }));
    await screen.sheet();
    await screen.tap("Edit Instructions (THREAD.md)");
    screen.edit("Unsent changes");
    await screen.press("Save");
    expect(screen.container.textContent).toContain("Could not save the Constitution.");
    expect(screen.container.querySelector("textarea")?.value).toBe("Unsent changes");
  });

  it("saves only the changed document against the original revision", async () => {
    using screen = setup(original);
    await screen.sheet();
    expect(screen.button("Save")?.disabled).toBe(true);
    await screen.tap("Edit Instructions (THREAD.md)");
    screen.edit(latest.threadDoc);
    await screen.press("Save");
    expect(commands.update).toHaveBeenCalledWith(expect.anything(), {
      environmentId: params.environmentId,
      input: {
        threadId: params.threadId,
        expectedRevision: original.revision,
        threadDoc: latest.threadDoc,
      },
    });
    expect(screen.button("Save")?.disabled).toBe(true);
    expect(screen.container.querySelector("textarea")?.value).toBe(latest.threadDoc);
  });

  it("rebases after a conflict, preserves edits on reload and clears the conflict on Revert", async () => {
    using screen = setup(original);
    await screen.sheet();
    await screen.tap("Edit Instructions (THREAD.md)");
    screen.edit("Unsent changes");
    commands.get.mockReturnValue(screen.respond(latest));
    commands.update.mockReturnValueOnce(
      Effect.fail(
        new ThreadConstitutionRevisionConflictError({
          threadId: params.threadId,
          expectedRevision: original.revision,
          actualRevision: latest.revision,
        }),
      ),
    );
    await screen.press("Save");
    expect(screen.container.textContent).toContain("The server has a newer revision");
    expect(screen.button("Save")?.disabled).toBe(false);
    await screen.press("Reload");
    expect(screen.container.querySelector("textarea")?.value).toBe("Unsent changes");
    await screen.press("Revert");
    expect(screen.container.textContent).not.toContain("The server has a newer revision");
    expect(screen.container.querySelector("textarea")?.value).toBe(latest.threadDoc);
    screen.edit("New edit");
    await screen.press("Save");
    expect(commands.update.mock.lastCall?.[1].input).toEqual({
      threadId: params.threadId,
      expectedRevision: 2,
      threadDoc: "New edit",
    });
  });

  it("keeps the old prompt available to copy when the server changes roles", async () => {
    using screen = setup(original);
    await screen.sheet();
    await screen.tap("Edit Role prompt");
    screen.edit("For the worker");
    commands.get.mockReturnValue(
      screen.respond({ ...latest, threadRole: "owner", promptSnapshot: "For the lead" }),
    );
    await screen.press("Reload");
    expect(screen.container.querySelector("textarea")?.value).toBe("For the lead");
    expect(screen.container.textContent).toContain("For the worker");
    expect(screen.button("Save")?.disabled).toBe(true);
    screen.edit("Lead again");
    expect(screen.container.textContent).toContain("For the worker");
    await screen.press("Save");
    expect(screen.container.textContent).toContain("For the worker");
    await screen.press("Dismiss");
    expect(screen.container.textContent).not.toContain("For the worker");
  });
  it("alerts after leaving during Save and restores the refused text", async () => {
    using screen = setup(original);
    const pending = Promise.withResolvers<void>();
    commands.update.mockReturnValue(
      Effect.promise(() => pending.promise).pipe(Effect.andThen(Effect.fail("offline"))),
    );
    await screen.sheet();
    await screen.tap("Edit Instructions (THREAD.md)");
    screen.edit("Keep me");
    await screen.press("Save");
    await screen.leave();
    pending.resolve();
    await vi.waitFor(() => expect(commands.alert).toHaveBeenCalledOnce());
    await screen.sheet();
    expect(screen.container.textContent).toContain("Keep me");
    expect(screen.button("Try again")).toBeDefined();
  });

  it("keeps an edited prompt and retries tools without writing the role twice", async () => {
    using screen = setup({ ...original, promptSnapshot: "Keep me" });
    commands.update.mockReturnValue(
      screen.respond({ ...latest, threadRole: "owner", promptSnapshot: "Keep me" }),
    );
    commands.tools.mockReturnValueOnce(Effect.fail("offline"));
    await screen.sheet();
    await screen.press("Change");
    await screen.tap("Owner");
    expect(commands.update).not.toHaveBeenCalled();
    const options = commands.choose.mock.calls[0]![1] as Array<{
      text: string;
      onPress: () => void;
    }>;
    await act(async () => options.find((item) => item.text === "Keep my text")!.onPress());
    expect(commands.update.mock.lastCall?.[1].input).toEqual({
      threadId: params.threadId,
      expectedRevision: 1,
      threadRole: "owner",
      customRoleId: null,
      promptSnapshot: "Keep me",
    });
    expect(screen.container.textContent).toContain("Could not save tools and skills.");
    await screen.press("Try again");
    expect(commands.update).toHaveBeenCalledOnce();
    expect(commands.tools).toHaveBeenCalledTimes(2);
    expect(commands.tools.mock.lastCall?.[1].input.toolOverrides).toEqual({ templateId: "owner" });
  });

  it("shows the late project role for a queued thread without an explicit role", async () => {
    using screen = setup(null, true, {
      ...DEFAULT_SERVER_SETTINGS,
      defaultEnvironmentTemplateId: "review",
    });
    await screen.render(
      <ThreadPersistentPromptCard
        {...params}
        queued={{}}
        template={BUILTIN_ENVIRONMENT_TEMPLATES.review}
        summary={undefined}
      />,
    );
    await screen.tap("View Constitution, Review");
    await screen.render(
      <ThreadConstitutionSheet route={{ params: commands.navigate.mock.lastCall![1] }} />,
    );
    expect(screen.container.textContent).not.toContain("Tools and skills from Review");
    expect(screen.named("Write, not allowed")).toBeDefined();
    expect(commands.update).not.toHaveBeenCalled();
  });

  it("reads the queued message on the card and page without touching draft settings", async () => {
    using screen = setup(null);
    const queued = {
      constitution: {
        threadRole: "reviewer",
        promptSnapshot: "Queued prompt",
        threadDoc: "Queued rules",
      },
      toolOverrides: { templateId: "review" },
    } as const;
    commands.local.mockReturnValue({ templateId: "owner", constitution: { threadRole: "owner" } });
    await screen.render(
      <ThreadPersistentPromptCard
        {...params}
        queued={queued}
        template={BUILTIN_ENVIRONMENT_TEMPLATES.review}
        summary={undefined}
      />,
    );
    await screen.tap("View Constitution, Review");
    await screen.render(
      <ThreadConstitutionSheet route={{ params: commands.navigate.mock.lastCall![1] }} />,
    );
    expect(screen.container.textContent).toContain("Queued prompt");
    expect(screen.container.textContent).toContain("Queued rules");
    expect(screen.container.textContent).toContain("queued");
    expect(screen.button("Change")).toBeUndefined();
    expect(screen.button("Save")).toBeUndefined();
    expect(commands.draft).not.toHaveBeenCalled();
    expect(commands.get).not.toHaveBeenCalled();
  });

  it("keeps Plan without asking to replace its prompt on a repeat tap", async () => {
    using screen = setup(null);
    commands.local.mockReturnValue({
      templateId: "plan",
      constitution: { threadRole: "none", promptSnapshot: "" },
    });
    await screen.newSheet();
    expect(screen.container.textContent).toContain("Plan");
    expect(screen.container.textContent).not.toContain("Tools and skills from Plan");
    await screen.press("Change");
    await screen.tap("Plan");
    expect(commands.draft).not.toHaveBeenCalled();
    expect(commands.choose).not.toHaveBeenCalled();
  });

  it.each([
    ["retry", "reopen"],
    ["same", "reopen"],
    ["another", "reopen"],
    ["keep again", "retry"],
    ["blocked edit", "blocked save"],
    ["revert", "edit"],
    ["revert", "reopen"],
    ["reload", "another"],
    ["reopen", "same"],
    ["writer", "retry"],
    ["writer", "another"],
    ["tools", "retry"],
  ] as const)("retains kept text through %s then %s", async (first, second) => {
    let server: ThreadConstitution = { ...original, threadRole: "none" };
    using screen = setup(server);
    const mine = "My unsaved prompt";
    const toolsOnly = first === "tools";
    commands.get.mockImplementation(() => screen.respond(server));
    commands.update.mockImplementation((_, { input }) => {
      server = {
        ...server,
        threadRole: input.threadRole ?? server.threadRole,
        promptSnapshot: input.promptSnapshot ?? server.promptSnapshot,
      };
      return screen.respond(server);
    });
    if (toolsOnly) commands.tools.mockReturnValueOnce(Effect.fail("offline"));
    else commands.update.mockReturnValueOnce(Effect.fail("offline"));
    const answer = async (label: string) => {
      const options = commands.choose.mock.lastCall![1] as Array<{
        text: string;
        onPress: () => void;
      }>;
      await act(async () => options.find((item) => item.text === label)!.onPress());
      commands.choose.mockClear();
    };
    const check = () => {
      if (server.promptSnapshot !== mine) expect(screen.container.textContent).toContain(mine);
    };
    await screen.sheet();
    await screen.tap("Edit Role prompt");
    screen.edit(mine);
    await screen.press("Back");
    await screen.press("Change");
    await screen.tap("Owner");
    await answer("Keep my text");
    expect(screen.button("Try again")).toBeDefined();
    expect(server.promptSnapshot === mine).toBe(toolsOnly);
    check();
    for (const step of [first, second]) {
      if (step === "same" || step === "another" || step === "keep again") {
        await screen.press("Change");
        await screen.tap(step === "another" ? "Review" : "Owner");
        expect(commands.choose).toHaveBeenCalledOnce();
        if (step === "keep again") commands.update.mockReturnValueOnce(Effect.fail("offline"));
        await answer(step === "keep again" ? "Keep my text" : "Use new prompt");
        if (step !== "keep again") expect(server.promptSnapshot).not.toBe(mine);
      } else if (step === "retry") {
        await screen.press("Try again");
        if (first === "writer") await answer("Keep my text");
        expect(server.promptSnapshot).toBe(mine);
      } else if (step === "reopen") {
        await screen.leave();
        await screen.sheet();
      } else if (step === "revert") {
        await screen.press("Revert");
      } else if (step === "edit") {
        await screen.tap("Edit Role prompt");
        screen.edit("New text");
        check();
        await screen.press("Save");
        expect(server.promptSnapshot).toBe("New text");
      } else if (step === "blocked edit" || step === "blocked save") {
        const label = step === "blocked edit" ? "Edit Role prompt" : "Save";
        expect(screen.named(label)).toHaveProperty("disabled", true);
        await screen.tap(label);
      } else if (step === "writer" || step === "reload") {
        if (step === "writer") server = { ...latest, promptSnapshot: "Other writer" };
        await screen.press("Reload");
      }
      check();
    }
    if (toolsOnly) expect(commands.update).toHaveBeenCalledOnce();
    if (server.promptSnapshot === mine) {
      expect(screen.container.textContent?.split(mine)).toHaveLength(2);
      if (first === "writer") expect(screen.container.textContent).toContain("Other writer");
      else expect(screen.button("Dismiss")).toBeUndefined();
    } else if (first !== "blocked edit") {
      expect(screen.container.textContent).toContain("Previous role prompt");
      await screen.press("Dismiss");
      expect(screen.container.textContent).not.toContain(mine);
    }
  });

  it.each([
    ["default", "", "", "conflict", ""],
    ["kept", "Mine", "", "conflict", ""],
    ["same edited server text", "Mine", "Original", "conflict", ""],
    ["concurrent edit", "Mine", "Other", "conflict", "Keep my text"],
    ["default and concurrent edit", "", "Other", "conflict", "Use server prompt"],
    ["offline then reload", "Mine", "Other", "reload", "Use server prompt"],
    ["offline then reopen", "Mine", "Other", "reopen", "Keep my text"],
  ])("retries the exact role choice after %s", async (_, mine, server, retry, answer) => {
    using screen = setup({
      ...original,
      threadRole: "none",
      promptSnapshot: server === "Original" ? server : "",
    });
    await screen.sheet();
    commands.get.mockReturnValue(
      screen.respond({ ...latest, threadRole: "none", promptSnapshot: server }),
    );
    commands.update.mockReturnValueOnce(
      Effect.fail(
        retry === "conflict"
          ? new ThreadConstitutionRevisionConflictError({
              threadId: params.threadId,
              expectedRevision: original.revision,
              actualRevision: latest.revision,
            })
          : "offline",
      ),
    );
    const respond = async (label: string) => {
      const options = commands.choose.mock.lastCall![1] as Array<{
        text: string;
        onPress: () => void;
      }>;
      await act(async () => options.find((item) => item.text === label)!.onPress());
    };
    if (mine) {
      await screen.tap("Edit Role prompt");
      screen.edit(mine);
      await screen.press("Back");
    }
    await screen.press("Change");
    await screen.tap("Owner");
    if (mine) await respond("Keep my text");
    const chosen = commands.update.mock.lastCall![1].input.promptSnapshot;
    if (mine) expect(chosen).toBe(mine);
    else expect(chosen).toBeTruthy();
    commands.choose.mockClear();
    if (retry === "reload") await screen.press("Reload");
    if (retry === "reopen") {
      await screen.leave();
      await screen.sheet();
    }
    const keepServer = answer === "Use server prompt";
    const expected = keepServer ? server : chosen;
    commands.update.mockReturnValue(
      screen.respond({ ...latest, threadRole: "owner", promptSnapshot: expected }),
    );
    await screen.press("Try again");
    if (answer) {
      expect(commands.choose).toHaveBeenCalledOnce();
      expect(commands.update).toHaveBeenCalledOnce();
      await respond(answer);
    } else expect(commands.choose).not.toHaveBeenCalled();
    expect(commands.update).toHaveBeenCalledTimes(2);
    expect(commands.update.mock.lastCall?.[1].input).toMatchObject({
      threadRole: "owner",
      promptSnapshot: expected,
      expectedRevision: 2,
    });
    if (answer) {
      const lost = keepServer ? chosen : server;
      expect(screen.container.textContent).toContain(lost);
      await screen.press("Dismiss");
      expect(screen.container.textContent).not.toContain(lost);
    }
  });

  it("leaves the project role open when writing rules before settings load", async () => {
    using screen = setup(null, true, null);
    await screen.newSheet();
    await screen.tap("Edit Instructions (THREAD.md)");
    screen.edit("Rules");
    expect(commands.draft).toHaveBeenCalledWith("draft", { constitution: { threadDoc: "Rules" } });
  });

  it("shows the project role on a rules-only draft", async () => {
    using screen = setup(null);
    commands.local.mockReturnValue({ constitution: { threadDoc: "Rules" } });
    await screen.render(
      <ThreadPersistentPromptCard
        {...params}
        draftKey="draft"
        template={BUILTIN_ENVIRONMENT_TEMPLATES.review}
        summary={undefined}
      />,
    );
    expect(screen.named("View Constitution, Review")).toBeDefined();
  });

  it.each([true, false])(
    "checks a missing custom role only with settings loaded (%s)",
    async (loaded) => {
      using screen = setup(null, true, loaded ? DEFAULT_SERVER_SETTINGS : null);
      commands.local.mockReturnValue({ constitution: { customRoleId: "unavailable-1234" } });
      await screen.render(
        <ThreadPersistentPromptCard
          {...params}
          draftKey="draft"
          template={BUILTIN_ENVIRONMENT_TEMPLATES.default}
          summary={undefined}
        />,
      );
      expect(screen.container.textContent).toContain(loaded ? "Deleted role" : "Role unavailable");
      expect(screen.container.textContent).not.toContain("unavailable-1234");
    },
  );

  it("allows a local choice with unknown permission but blocks a denial", async () => {
    using screen = setup(null, false);
    commands.scope = false;
    await screen.newSheet();
    await screen.press("Change");
    await screen.tap("Owner");
    expect(commands.draft).toHaveBeenCalledOnce();
    commands.denied = true;
    await screen.newSheet();
    expect(screen.button("Change")).toBeUndefined();
  });
  it.each([
    ["Role prompt", "promptSnapshot"],
    ["Instructions (THREAD.md)", "threadDoc"],
  ])("persists %s in the composer before Back", async (name, field) => {
    using screen = setup(null);
    await screen.newSheet();
    await screen.tap(`Edit ${name}`);
    screen.edit("For the first message");
    await screen.press("Back");
    expect(commands.draft).toHaveBeenCalledWith(
      "draft",
      expect.objectContaining({
        constitution: expect.objectContaining({ [field]: "For the first message" }),
      }),
    );
    // The Back key of Android leads to the same page as the arrow, and there it leaves the sheet.
    expect(commands.hardwareBack).toBeNull();
    await screen.tap(`Edit ${name}`);
    await act(async () => expect(commands.hardwareBack?.()).toBe(true));
    expect(screen.named(`Edit ${name}`)).toBeDefined();
    expect(commands.hardwareBack).toBeNull();
  });
  it("shows the rules formatted without a request, and edits the plain text", async () => {
    const threadDoc = "# Rules\n\n- One  \n![pixel](https://example.com/a.png)\n<b>raw</b>\n";
    using screen = setup({ ...original, threadDoc });
    await screen.sheet();
    const { markdown, resolveImageSource, onLinkPress, linkFilePaths } = commands.markdown!;
    expect(linkFilePaths).toBe(false);
    expect(markdown).toContain("# Rules");
    expect(markdown).not.toMatch(/!\[|<b>/);
    // An empty address is the one answer that keeps the native view from the original address.
    expect(
      resolveImageSource!({ href: "https://example.com/a.png", alt: null, title: null }),
    ).toEqual({ uri: "" });
    expect(commands.openLink).not.toHaveBeenCalled();
    onLinkPress!("https://example.com/a.png");
    expect(commands.openLink).toHaveBeenCalledWith("https://example.com/a.png");

    const measure = (height: number) => {
      const layout = { y: 0, height };
      return act(async () => commands.onLayout!({ nativeEvent: { layout } }));
    };
    await measure(60);
    expect(screen.button("Show more")).toBeUndefined();
    await measure(600);
    await screen.tap("Show more, Instructions (THREAD.md)");
    await screen.tap("Show less, Instructions (THREAD.md)");

    // The cover starts at the last line that ends inside the fold, and fades over a tall block.
    const cover = () => screen.container.querySelector<HTMLButtonElement>("button.absolute");
    const report = (...boxes: ReadonlyArray<readonly [y: number, height: number]>) => {
      const highlights = boxes.map(([y, height], index) => ({ index, x: 0, y, width: 1, height }));
      return act(async () => commands.markdown!.onHighlightLayout!({ highlights }));
    };
    expect(commands.markdown!.highlights).toBeUndefined();
    await act(async () => commands.markdown!.onRenderedTextChange!({ text: "", blocks: [] }));
    expect(commands.markdown!.highlights).toBeDefined();
    await report([10, 20], [110, 19], [132, 19]);
    expect(cover()?.dataset.top).toBe("121");
    await report([0, 400]);
    expect(cover()?.dataset.top).toBe("95");
    commands.openLink.mockClear();
    await act(async () => cover()!.click());
    expect(commands.openLink).not.toHaveBeenCalled();
    expect(cover()).toBeNull();
    expect(screen.named("Show less, Instructions (THREAD.md)")).toBeDefined();

    await screen.tap("Edit Instructions (THREAD.md)");
    expect(screen.container.querySelector("textarea")!.value).toBe(threadDoc);
    expect(screen.button("Save")?.disabled).toBe(true);
  });
  it("sets a new draft without a server write", async () => {
    using screen = setup(null);
    await screen.newSheet();
    await screen.press("Change");
    await screen.tap("Owner");
    expect(commands.draft).toHaveBeenCalledWith("draft", {
      templateId: "owner",
      constitution: expect.objectContaining({
        threadRole: "owner",
        promptSnapshot: expect.stringContaining("Owner"),
      }),
    });
    expect(commands.update).not.toHaveBeenCalled();
    expect(commands.get).not.toHaveBeenCalled();
  });
});

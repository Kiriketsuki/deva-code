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
  navigate: vi.fn(),
  selectEnvironment: vi.fn(),
  shell: vi.fn(),
  scrollTo: vi.fn(),
  barOverlap: 0,
  onLayout: null as ((event: { nativeEvent: { layout: { y: number } } }) => void) | null,
}));

type ButtonProps = {
  children?: ReactNode;
  label?: string;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { readonly checked?: boolean; readonly disabled?: boolean };
  className?: string;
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
      disabled={disabled}
      onClick={() => onPress()}
    >
      {label ?? children}
    </button>
  );
}

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. Keep the real registry and command runner. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({
    children,
    accessibilityLabel,
    accessibilityRole,
    className,
    onLayout,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    className?: string;
    onLayout?: (event: { nativeEvent: { layout: { y: number } } }) => void;
  }) => {
    if (onLayout) commands.onLayout = onLayout;
    return (
      <div role={accessibilityRole} aria-label={accessibilityLabel} className={className}>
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
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/NavigationRow", () => ({ NavigationRow: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: "div" }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({ useBarOverlap: () => commands.barOverlap }));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name, tintColorClassName }: { name: string; tintColorClassName?: string }) => (
    <span data-symbol={name} data-tint-color-class={tintColorClassName} />
  ),
}));
vi.mock("../../components/ui/Button", () => ({ Button }));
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
import { ThreadPersistentPromptCard } from "./ThreadPersistentPromptCard";

const settings = Atom.make<ServerSettings | null>(null);
const serverConfigAtom = Atom.make<{
  readonly environment: { readonly databaseMigration?: number | null };
} | null>(null);
const cached = Atom.make<ThreadConstitution | null>(null);
const permission = Atom.make(true);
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
    readonly environment: { readonly databaseMigration?: number | null };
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
  commands.navigate.mockReset();
  commands.selectEnvironment.mockReset();
  commands.shell.mockReset();
  commands.scrollTo.mockReset();
  commands.barOverlap = 0;
  commands.onLayout = null;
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
    card: (summary?: ThreadConstitutionSummary) =>
      render(
        <ThreadPersistentPromptCard
          {...params}
          summary={summary}
          template={BUILTIN_ENVIRONMENT_TEMPLATES.default}
        />,
      ),
    sheet: (focusSection?: "main-merges") =>
      render(<ThreadConstitutionSheet route={{ params: { ...params, focusSection } }} />),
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
  it.each([true, false])(
    "gates an empty Constitution without fetching it (canEdit=%s)",
    async (canEdit) => {
      using screen = setup(null, canEdit);
      await screen.card();
      const label = canEdit ? "Add Constitution" : "No Constitution";
      expect(screen.button(label)?.disabled).toBe(!canEdit);
      await screen.press(label);
      if (canEdit) expect(commands.navigate).toHaveBeenCalledWith("ThreadConstitution", params);
      else expect(commands.navigate).not.toHaveBeenCalled();
      expect(commands.get).not.toHaveBeenCalled();
    },
  );

  it("tints the empty Constitution icon with an accent utility", async () => {
    using screen = setup(null);
    await screen.card();
    const icon = screen.container.querySelector('[data-symbol="doc.text"]');
    expect(icon?.getAttribute("data-tint-color-class")).toBe("accent-icon-muted");
  });

  it("shows short text without an expansion action", async () => {
    using screen = setup(original);
    await screen.card();
    expect(screen.container.textContent).toContain("Constitution");
    expect(screen.container.textContent).toContain(original.threadDoc);
    expect(screen.container.textContent).not.toContain("Role prompt");
    expect(screen.button("Show more")).toBeUndefined();
    expect(screen.container.querySelectorAll("button")).toHaveLength(1);
    expect(screen.named("Edit Constitution")?.textContent).toBe("Edit");
  });

  it("names the saved role text Role prompt only when it replaces an empty document", async () => {
    using screen = setup({ ...original, threadDoc: "", promptSnapshot: "Review every change." });
    await screen.card();
    expect(screen.container.textContent).toContain("Role prompt");
    expect(screen.container.textContent).toContain("Review every change.");
  });

  it("does not infer a Role prompt from the presence of a role", async () => {
    using screen = setup({ ...original, threadDoc: "", promptSnapshot: "" });
    await screen.card();
    expect(screen.container.textContent).toContain("Worker");
    expect(screen.container.textContent).not.toContain("Role prompt");
  });

  it("keeps the document unlabeled when a role prompt also exists", async () => {
    using screen = setup({ ...original, promptSnapshot: "Review every change." });
    await screen.card();
    expect(screen.container.textContent).toContain(original.threadDoc);
    expect(screen.container.textContent).not.toContain("Role prompt");
    expect(screen.container.textContent).not.toContain("Review every change.");
  });

  it("expands and collapses a truncated document", async () => {
    using screen = setup({ ...original, threadDoc: "One\nTwo\nThree\nFour" });
    await screen.card();
    expect(screen.container.textContent).not.toContain("Four");
    await screen.press("Show more");
    expect(screen.container.textContent).toContain("Four");
    await screen.press("Show less");
    expect(screen.container.textContent).not.toContain("Four");
  });

  it("hides an older revision until Retry fetches the advertised prompt", async () => {
    using screen = setup(null);
    commands.get
      .mockReturnValueOnce(screen.respond(original))
      .mockReturnValue(screen.respond(latest));
    await screen.card(summarizeThreadConstitution(latest));
    expect(screen.container.textContent).toContain("Could not load the Constitution.");
    expect(screen.container.textContent).not.toContain(original.threadDoc);
    await screen.press("Retry");
    expect(screen.container.textContent).toContain(latest.threadDoc);
    expect(screen.button("Retry")).toBeUndefined();
    expect(commands.get).toHaveBeenCalledTimes(2);
  });
});

describe("ThreadConstitutionSheet", () => {
  it("keeps the shell role name on both read-only surfaces without a local role definition", async () => {
    const doc = { ...original, customRoleId: "missing" };
    const longName = "Planner of very long translated role names ".repeat(3).trim();
    const summary = { ...summarizeThreadConstitution(doc), customRoleName: longName };
    using screen = setup(doc, false);
    commands.shell.mockReturnValue({ constitutionSummary: summary });
    await screen.card(summary);
    expect(screen.container.textContent).toContain(longName);
    expect(screen.named("View Constitution")?.textContent).toBe("View");
    await screen.press("View");
    expect(commands.navigate).toHaveBeenCalledWith("ThreadConstitution", params);
    await screen.sheet();
    expect(screen.container.textContent).toContain(longName);
    expect(screen.named(`Role: ${longName}`)).toBeDefined();
    expect(screen.container.textContent).toContain("This Constitution is read-only.");
    expect(screen.container.querySelector("textarea")?.readOnly).toBe(true);
    expect(screen.button("Save")).toBeUndefined();
    expect(commands.update).not.toHaveBeenCalled();
  });

  it("uses SelectionRows for Main merges presets, updates Effective permissions heading on draft, and links to Merge rules", async () => {
    using screen = setup({ ...original, threadRole: "owner" });
    await screen.sheet();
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
    expect(humanRow.className).toContain("min-h-14");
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

    await screen.press("Merge rules");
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
    await screen.sheet();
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
    await screen.sheet();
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
    await screen.sheet();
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
    await screen.sheet();
    expect(screen.container.textContent).toContain("Loading merge rule…");
    expect(
      screen.named("Applies now. Human only. You approve each merge into main. Default."),
    ).toBeUndefined();
  });

  it("holds the Applies now row in loading state until server settings arrive", async () => {
    using screen = setup({ ...original, threadRole: "owner" }, true, null);
    await screen.sheet();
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
    await screen.sheet();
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
  it("names the editor, its document field and the separate Role prompt", async () => {
    using screen = setup({ ...original, promptSnapshot: "Review every change." });
    await screen.sheet();
    expect(screen.named("Role: Worker")).toBeDefined();
    expect(screen.container.textContent).toContain("Instructions (THREAD.md)");
    expect(screen.named("Instructions (THREAD.md)")?.tagName).toBe("TEXTAREA");
    expect(screen.container.textContent).toContain("Role prompt");
    expect(screen.container.textContent).toContain("Review every change.");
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
    screen.edit("Unsent changes");
    await screen.press("Save");
    expect(screen.container.textContent).toContain("Could not save the Constitution.");
    expect(screen.container.querySelector("textarea")?.value).toBe("Unsent changes");
  });

  it("saves only the changed document against the original revision", async () => {
    using screen = setup(original);
    await screen.sheet();
    expect(screen.button("Save")?.disabled).toBe(true);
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

  it("preserves conflicting edits until Reload replaces them with the latest revision", async () => {
    using screen = setup(original);
    commands.update.mockReturnValue(
      Effect.fail(
        new ThreadConstitutionRevisionConflictError({
          threadId: params.threadId,
          expectedRevision: original.revision,
          actualRevision: latest.revision,
        }),
      ),
    );
    await screen.sheet();
    screen.edit("Unsent changes");
    await screen.press("Save");
    expect(screen.container.textContent).toContain("The server has a newer revision");
    expect(screen.container.querySelector("textarea")?.value).toBe("Unsent changes");
    expect(screen.button("Save")?.disabled).toBe(true);
    commands.get.mockReturnValue(screen.respond(latest));
    await screen.press("Reload");
    expect(screen.container.textContent).not.toContain("The server has a newer revision");
    expect(screen.container.querySelector("textarea")?.value).toBe(latest.threadDoc);
    expect(screen.button("Revert")?.disabled).toBe(true);
  });
});

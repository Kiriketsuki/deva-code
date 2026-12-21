import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  summarizeThreadConstitution,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  type ThreadConstitution,
  type ThreadConstitutionSummary,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const commands = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  navigate: vi.fn(),
  shell: vi.fn(),
}));

type ButtonProps = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  onPress: () => void;
};
function Button({ children, label, disabled, onPress }: ButtonProps) {
  return (
    <button type="button" disabled={disabled} onClick={() => onPress()}>
      {label ?? children}
    </button>
  );
}

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. Keep the real registry and command runner. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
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
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: "div" }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    editable,
    value,
    onChangeText,
  }: {
    editable: boolean;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      readOnly={!editable}
      value={value}
      onInput={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../state/entities", () => ({ useQuietThreadShell: commands.shell }));
vi.mock("../../state/server", () => ({ serverEnvironment: { settingsValueAtom: () => settings } }));
vi.mock("../../state/threadConstitution", () => ({
  threadConstitutionEnvironment: {
    cachedAtom: () => cached,
    get: { run: commands.get },
    update: { run: commands.update, permissionAtom: () => permission },
  },
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { ThreadConstitutionSheet } from "./ThreadConstitutionSheet";
import { ThreadPersistentPromptCard } from "./ThreadPersistentPromptCard";

const settings = Atom.make(null);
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

function setup(initial: ThreadConstitution | null, canEdit = true) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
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
  commands.shell.mockReset();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (element: ReactNode) =>
    act(async () => {
      root.render(<RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>);
    });
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent?.endsWith(label));
  return {
    container,
    button,
    respond,
    card: (summary?: ThreadConstitutionSummary) =>
      render(
        <ThreadPersistentPromptCard
          {...params}
          summary={summary}
          template={BUILTIN_ENVIRONMENT_TEMPLATES.default}
        />,
      ),
    sheet: () => render(<ThreadConstitutionSheet route={{ params }} />),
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
    "gates an empty prompt without fetching it (canEdit=%s)",
    async (canEdit) => {
      using screen = setup(null, canEdit);
      await screen.card();
      const label = canEdit ? "Add persistent prompt" : "No persistent prompt";
      expect(screen.button(label)?.disabled).toBe(!canEdit);
      await screen.press(label);
      if (canEdit) expect(commands.navigate).toHaveBeenCalledWith("ThreadConstitution", params);
      else expect(commands.navigate).not.toHaveBeenCalled();
      expect(commands.get).not.toHaveBeenCalled();
    },
  );

  it("shows short text without an expansion action", async () => {
    using screen = setup(original);
    await screen.card();
    expect(screen.container.textContent).toContain(original.threadDoc);
    expect(screen.button("Show more")).toBeUndefined();
    expect(screen.container.querySelectorAll("button")).toHaveLength(1);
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
    expect(screen.container.textContent).toContain("Could not load persistent prompt.");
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
    const summary = { ...summarizeThreadConstitution(doc), customRoleName: "Planner" };
    using screen = setup(doc, false);
    commands.shell.mockReturnValue({ constitutionSummary: summary });
    await screen.card(summary);
    expect(screen.container.textContent).toContain("Planner");
    await screen.press("View");
    expect(commands.navigate).toHaveBeenCalledWith("ThreadConstitution", params);
    await screen.sheet();
    expect(screen.container.textContent).toContain("Planner");
    expect(screen.container.querySelector("textarea")?.readOnly).toBe(true);
    expect(screen.button("Save")).toBeUndefined();
    expect(commands.update).not.toHaveBeenCalled();
  });

  it("previews the Owner policy and saves Autonomous", async () => {
    using screen = setup({ ...original, threadRole: "owner" });
    await screen.sheet();
    expect(screen.container.textContent).toContain("Owner main-branch merge policy");
    await screen.press("Autonomous");
    expect(screen.container.textContent).toContain("CI checks passing");
    expect(screen.container.textContent).toContain("Daily merge limit: Unlimited");
    await screen.press("Save");
    expect(commands.update.mock.calls[0]?.[1].input.mainMergeGrant).toEqual({
      preset: "autonomous",
    });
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

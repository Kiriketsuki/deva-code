import { mergeOverrideArmed } from "@deva/client-runtime/state/thread-governance";
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type ViewProps = {
  children?: ReactNode;
  className?: string;
  accessibilityLabel?: string;
  onPress?: () => void;
};

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real chip, action and switch atom. */
vi.mock("react-native", () => ({
  View: ({ children, className }: ViewProps) => <div className={className}>{children}</div>,
  Pressable: ({ children, accessibilityLabel, onPress }: ViewProps) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("expo-glass-effect", () => ({ GlassView: () => null }));
vi.mock("uniwind", () => ({ withUniwind: (component: unknown) => component }));
vi.mock("../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: false }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: ViewProps) => <span className={className}>{children}</span>,
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { ComposerMergeChip } from "./ComposerMergeChip";

it("shows only while the thread's switch is on, and turns it off", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (threadKey: string, editedMessage: { allowsMerge: boolean } | null = null) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <ComposerMergeChip threadKey={threadKey} editedMessage={editedMessage} />
        </RegistryContext.Provider>,
      ),
    );

  await show("env:owner");
  expect(container.textContent).toBe("");
  await act(async () => registry.set(mergeOverrideArmed("env:owner"), true));
  expect(container.textContent).toBe("Merge allowed for this turnTurn off");
  const texts = [...container.querySelectorAll("span")];
  expect(texts.map((text) => text.className.match(/font-t3-\w+/)?.[0])).toEqual([
    "font-t3-semibold",
    "font-t3-semibold",
  ]);
  // The composer surface is white in light mode, so a card background does not show on it.
  expect(texts[0]?.parentElement?.className).toContain("bg-subtle");
  expect(texts[0]?.parentElement?.className).not.toContain("bg-grouped-card");

  await show("env:other");
  expect(container.textContent).toBe("");

  // An edit shows only what its own queued message carries, and cannot change the next draft.
  await show("env:owner", { allowsMerge: false });
  expect(container.textContent).toBe("");
  await show("env:other", { allowsMerge: true });
  expect(container.textContent).toBe("Merge allowed for this turn");
  expect(container.querySelector("button")).toBeNull();

  await show("env:owner");
  const actions = container.querySelectorAll("button");
  expect(actions).toHaveLength(1);
  expect(actions[0]?.getAttribute("aria-label")).toBe("Turn off: Allow merge for this turn");

  await act(async () => actions[0]?.click());
  expect(container.textContent).toBe("");
  expect(registry.get(mergeOverrideArmed("env:owner"))).toBe(false);
  await act(async () => root.unmount());
});

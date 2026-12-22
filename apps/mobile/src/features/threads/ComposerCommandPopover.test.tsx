import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type NativeProps = {
  children?: ReactNode;
  className?: string;
  numberOfLines?: number;
  onPress?: () => void;
};

const screen = vi.hoisted(() => ({ fontScale: 1 }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real row and its state label. */
vi.mock("react-native", () => ({
  View: ({ children, className }: NativeProps) => <div className={className}>{children}</div>,
  ScrollView: ({ children }: NativeProps) => <div>{children}</div>,
  Pressable: ({ children, onPress }: NativeProps) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  StyleSheet: { hairlineWidth: 1 },
  useWindowDimensions: () => ({ width: 320, height: 640, fontScale: screen.fontScale }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className, numberOfLines }: NativeProps) => (
    <span className={className} data-lines={numberOfLines}>
      {children}
    </span>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/GlassSurface", () => ({
  GlassSurface: ({ children }: NativeProps) => <div>{children}</div>,
}));
vi.mock("../../components/ui/useBarInset", () => ({ usePreventHeaderMinimization: () => {} }));
vi.mock("../../components/PierreEntryIcon", () => ({ PierreEntryIcon: () => null }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { ComposerCommandPopover, type ComposerCommandItem } from "./ComposerCommandPopover";

const MERGE_ROW: ComposerCommandItem = {
  id: "allow-merge",
  type: "slash-command",
  command: "allow-merge",
  label: "/allow-merge",
  description: "Allow merge for this turn",
  isOn: false,
};
const PLAIN_ROW: ComposerCommandItem = {
  id: "plan",
  type: "slash-command",
  command: "plan",
  label: "/plan",
  description: "Switch this thread into plan mode",
};

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  screen.fontScale = 1;
});

async function renderRow(item: ComposerCommandItem, fontScale: number) {
  screen.fontScale = fontScale;
  // A new key drops the memoized row, which a real text size change re-renders through its hook.
  await act(async () =>
    root.render(
      <ComposerCommandPopover
        key={fontScale}
        items={[item]}
        triggerKind="slash-command"
        isLoading={false}
        onSelect={() => {}}
      />,
    ),
  );
  const row = container.querySelector("button")!;
  const text = (value: string) =>
    [...row.querySelectorAll("span")].find((node) => node.textContent === value)!;
  return { row, text };
}

it("keeps a row with a state on one line at a normal text size", async () => {
  const { row, text } = await renderRow(MERGE_ROW, 1);
  expect(text(MERGE_ROW.label).parentElement).toBe(row);
  expect(text(MERGE_ROW.description).parentElement).toBe(row);
  expect(text(MERGE_ROW.description).dataset.lines).toBe("2");
});

it("puts the full description of a row with a state below its command at a large text size", async () => {
  const { row, text } = await renderRow(MERGE_ROW, 2);
  const column = text(MERGE_ROW.label).parentElement!;
  expect(column).not.toBe(row);
  expect(column.className).not.toContain("flex-row");
  expect([...column.children].map((node) => node.textContent)).toEqual([
    MERGE_ROW.label,
    MERGE_ROW.description,
  ]);
  expect(text(MERGE_ROW.label).dataset.lines).toBeUndefined();
  expect(text(MERGE_ROW.description).dataset.lines).toBeUndefined();
  expect(column.contains(text("Off"))).toBe(false);
  expect(row.textContent).toBe("/allow-mergeAllow merge for this turnOff");
});

it("does not change a row without a state at a large text size", async () => {
  const normal = (await renderRow(PLAIN_ROW, 1)).row.outerHTML;
  const large = (await renderRow(PLAIN_ROW, 2)).row.outerHTML;
  expect(large).toBe(normal);
});

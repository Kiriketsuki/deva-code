import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const motion = vi.hoisted(() => ({ reduced: false, change: (_: boolean) => {} }));
/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom has no native spinner, symbol or motion setting. */
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: (_event: string, listener: (reduced: boolean) => void) => {
      motion.change = listener;
    },
    isReduceMotionEnabled: async () => motion.reduced,
  },
  View: (props: { children?: React.ReactNode; accessibilityElementsHidden?: boolean }) => (
    <div data-hidden={props.accessibilityElementsHidden}>{props.children}</div>
  ),
}));
vi.mock("./AppActivityIndicator", () => ({ AppActivityIndicator: () => <b>spinner</b> }));
vi.mock("./AppSymbol", () => ({ SymbolView: ({ name }: { name: string }) => <i>{name}</i> }));
vi.unmock("./BusyMark");
/* oxlint-enable deva/no-mock-soup-in-tests */

import { BusyMark } from "./BusyMark";

afterEach(() => vi.unstubAllGlobals());

it("spins, and stands still when the user reduces motion", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<BusyMark colorClassName="accent-foreground" />));
  expect(container.textContent).toBe("spinner");
  expect(container.querySelector("[data-hidden=true]")).not.toBeNull();
  await act(async () => motion.change(true));
  expect(container.textContent).toBe("ellipsis");
  await act(async () => motion.change(false));
  expect(container.textContent).toBe("spinner");
  act(() => root.unmount());
});

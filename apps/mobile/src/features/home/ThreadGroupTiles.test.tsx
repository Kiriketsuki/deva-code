import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import type { ThreadGroupTile } from "@deva/client-runtime/state/thread-group-rollup";
import { ThreadId } from "@deva/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

type NativeProps = { children?: ReactNode; accessibilityLabel?: string; onPress?: () => void };

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real tiles and lines. */
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ width: 411, height: 900, fontScale: 1 }),
  View: ({ children }: NativeProps) => <div>{children}</div>,
  Pressable: ({ children, accessibilityLabel, onPress }: NativeProps) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <i data-symbol={name} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../threads/ThreadGroupEditSheet", () => ({ ThreadGroupIcon: () => null }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { NeedsYouLine } from "./NeedsYouLine";
import { ParkedThreadsLine } from "./ParkedThreadsLine";
import { ThreadGroupTiles } from "./ThreadGroupTiles";

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const render = (node: ReactNode) => act(async () => root.render(node));
const buttons = () => [...container.querySelectorAll("button")];
const press = (index: number) => act(async () => buttons()[index]!.click());

const tile = (fields: Partial<ThreadGroupTile>): ThreadGroupTile => ({
  groupId: "farm",
  group: { id: "farm", name: "Farm" },
  count: 9,
  needsYou: 0,
  failed: 0,
  working: 0,
  done: 0,
  ...fields,
});
const tiles = (list: ReadonlyArray<ThreadGroupTile>, onOpen = vi.fn()) =>
  render(
    <ThreadGroupTiles
      item={{ type: "home-tiles", key: "home-tiles:0", tiles: list, columns: 2 }}
      onOpen={onOpen}
    />,
  );
const thread = (id: string): EnvironmentThreadShell =>
  makeThreadShellFixture({ id: ThreadId.make(id), title: `Thread ${id}` });

it("shows the two most urgent states and names them all", async () => {
  await tiles([tile({ needsYou: 1, failed: 2, working: 5, done: 1 })]);
  expect(container.textContent).toBe("Farm1 needs you2 failed9 threads");
  // Each state has its own icon beside its word, so none depends on the color.
  expect([...container.querySelectorAll("i")].map((icon) => icon.dataset.symbol)).toEqual([
    "exclamationmark.circle.fill",
    "xmark.circle",
  ]);
  expect(buttons()[0]!.getAttribute("aria-label")).toBe(
    "Farm, 1 needs you, 2 failed, 5 working, 1 done, 9 threads",
  );
});

it("shows only the count of a quiet group", async () => {
  await tiles([tile({ count: 1 })]);
  expect(container.textContent).toBe("Farm1 thread");
});

it("opens the group, and the threads with no group", async () => {
  const onOpen = vi.fn();
  await tiles([tile({}), tile({ groupId: null, group: null })], onOpen);
  expect(buttons()[1]!.textContent).toContain("No group");
  await press(0);
  await press(1);
  expect(onOpen.mock.calls).toEqual([["farm"], [null]]);
});

it("opens the one thread that needs the user, or lists them", async () => {
  const onOpen = vi.fn();
  await render(<NeedsYouLine threads={[]} onOpen={onOpen} />);
  expect(container.textContent).toBe("");
  const [first, second] = [thread("a"), thread("b")];
  await render(<NeedsYouLine threads={[first]} onOpen={onOpen} />);
  expect(container.textContent).toBe("Thread a needs you");
  await press(0);
  expect(onOpen).toHaveBeenLastCalledWith(first);
  await render(<NeedsYouLine threads={[first, second]} onOpen={onOpen} />);
  expect(container.textContent).toBe("2 threads need you");
  await press(0);
  await press(2);
  expect(onOpen).toHaveBeenLastCalledWith(second);
});

it("opens each shelf on its own, and says when the phone does not hold every settled thread", async () => {
  const onOpen = vi.fn();
  await render(<ParkedThreadsLine settled={0} snoozed={0} moreSettled onOpen={onOpen} />);
  expect(container.textContent).toBe("");
  await render(<ParkedThreadsLine settled={4} snoozed={2} moreSettled={false} onOpen={onOpen} />);
  expect(container.textContent).toBe("4 settled2 snoozed");
  await press(0);
  await press(1);
  expect(onOpen.mock.calls).toEqual([["settled"], ["snoozed"]]);
  await render(<ParkedThreadsLine settled={4} snoozed={0} moreSettled onOpen={onOpen} />);
  expect(container.textContent).toBe("4+ settled");
});

import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@deva/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

type NativeProps = {
  children?: ReactNode;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress?: () => void;
};

const mocks = vi.hoisted(() => ({
  digests: { value: [] as { key: string; count: number; canAck: boolean }[] },
  select: vi.fn(),
  clear: vi.fn(async () => {}),
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real line and its list. */
vi.mock("react-native", () => ({
  View: ({ children }: NativeProps) => <div>{children}</div>,
  Pressable: ({ children, accessibilityLabel, disabled, onPress }: NativeProps) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: { value: unknown }) => atom.value,
  useAtomSet: () => mocks.select,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../../state/awayNotifications", () => ({
  pendingDigestsAtom: mocks.digests,
  selectedDigestAtom: null,
}));
vi.mock("./useClearAwayUpdates", () => ({ useClearAwayUpdates: () => mocks.clear }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { UpdatesLine } from "./Dispatch";

const thread = (id: string) =>
  makeThreadShellFixture({
    environmentId: EnvironmentId.make("env"),
    id: ThreadId.make(id),
    title: `Thread ${id}`,
  });

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.digests.value = [];
  mocks.select.mockClear();
  mocks.clear.mockClear();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const render = (updates: EnvironmentThreadShell[], onOpen = vi.fn(), onExpanded = vi.fn()) =>
  act(async () =>
    root.render(<UpdatesLine updates={updates} onOpen={onOpen} onExpanded={onExpanded} />),
  );
const press = (text: string) =>
  act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent!.includes(text))!
      .click(),
  );

it("counts finished threads and digests, and says nothing for none", async () => {
  await render([]);
  expect(container.textContent).toBe("");
  await render([thread("a")]);
  expect(container.textContent).toBe("1 finished threadClear all");
  mocks.digests.value = [{ key: "digest", count: 4, canAck: true }];
  await render([thread("a")]);
  expect(container.textContent).toBe("5 finished threadsClear all");
});

it("opens every update and digest that the card could open", async () => {
  mocks.digests.value = [{ key: "digest", count: 1, canAck: true }];
  const threads = ["a", "b", "c", "d"].map(thread);
  const onOpen = vi.fn();
  const onExpanded = vi.fn();
  await render(threads, onOpen, onExpanded);
  expect(container.textContent).not.toContain("Thread a");
  await press("finished threads");
  expect(onExpanded).toHaveBeenCalledOnce();
  await press("Ready for review");
  expect(mocks.select).toHaveBeenCalledWith("digest");
  await press("Thread a");
  await press("More updates");
  await press("Thread d");
  expect(onOpen.mock.calls.map(([opened]) => opened.id)).toEqual(["a", "d"]);
});

it("clears the updates, but not a digest that this connection may not mark", async () => {
  const threads = [thread("a")];
  await render(threads);
  await press("Clear all");
  expect(mocks.clear).toHaveBeenCalledWith(threads);
  mocks.digests.value = [{ key: "digest", count: 1, canAck: false }];
  await render([]);
  const clear = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Clear all",
  )!;
  expect(clear.disabled).toBe(true);
});

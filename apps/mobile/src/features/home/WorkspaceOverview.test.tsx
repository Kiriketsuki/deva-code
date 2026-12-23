import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type NativeProps = { children?: ReactNode; accessibilityLabel?: string };

const platform = vi.hoisted(() => ({ OS: "android" }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real header. */
vi.mock("react-native", () => ({
  Platform: platform,
  View: ({ children }: NativeProps) => <div>{children}</div>,
  Pressable: ({ children, accessibilityLabel }: NativeProps) => (
    <button aria-label={accessibilityLabel}>{children}</button>
  ),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => [] }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../../state/awayNotifications", () => ({ pendingDigestsAtom: null }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ mobileLook: "dispatch" }),
}));
vi.mock("./Dispatch", () => ({ Dispatch: () => null, UpdateDigest: () => null }));
vi.mock("./Nexus", () => ({ Nexus: () => null }));
vi.mock("./Proof", () => ({ Proof: () => null }));
vi.mock("./workspaceOverview.logic", () => ({
  summarizeWorkspace: () => ({ count: 1, working: 0, decisions: [], updates: [] }),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { WorkspaceOverview } from "./WorkspaceOverview";

it("leaves the New thread button to the navigation on Android only", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const newThreadButtons = async (os: string) => {
    platform.OS = os;
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <WorkspaceOverview
          sections={{} as never}
          compact={false}
          onOpen={() => undefined}
          onCreate={() => undefined}
        />,
      ),
    );
    const count = container.querySelectorAll('[aria-label="New thread"]').length;
    await act(async () => root.unmount());
    return count;
  };

  expect(await newThreadButtons("android")).toBe(0);
  expect(await newThreadButtons("ios")).toBe(1);
  vi.unstubAllGlobals();
});

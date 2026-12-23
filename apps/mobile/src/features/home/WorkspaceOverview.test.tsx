import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type NativeProps = { children?: ReactNode; accessibilityLabel?: string };

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real header. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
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

// The test build fixes Platform.OS from this variable, as Metro does for each app.
const android = process.env.T3_MOBILE_TEST_PLATFORM === "android";

it("shows a New thread button in the header only where the navigation has none", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  expect(container.textContent).toContain("Threads");
  expect(container.querySelectorAll('[aria-label="New thread"]')).toHaveLength(android ? 0 : 1);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

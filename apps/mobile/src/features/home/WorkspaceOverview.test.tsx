import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { ThreadId } from "@deva/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { HomeView } from "../../persistence/mobile-preferences";
import { makeThreadShellFixture } from "../../test-fixtures";

type NativeProps = {
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { readonly selected?: boolean };
  onPress?: () => void;
};

const state = vi.hoisted(() => ({ look: "dispatch" as "dispatch" | "atlas" | "proof" }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real switch and its order. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: NativeProps) => <div>{children}</div>,
  Pressable: (props: NativeProps) => (
    <button
      type="button"
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      aria-selected={props.accessibilityState?.selected}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => [{ key: "digest" }] }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../../state/awayNotifications", () => ({ pendingDigestsAtom: null }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ mobileLook: state.look }),
}));
vi.mock("./Dispatch", () => ({
  Dispatch: () => <section>Dispatch card</section>,
  UpdateDigest: () => <section>Digest</section>,
}));
vi.mock("./Nexus", () => ({ Nexus: () => <section>Map</section> }));
vi.mock("./Proof", () => ({ Proof: () => <section>Proof card</section> }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { SidebarWorkspaceOverview, WorkspaceOverview } from "./WorkspaceOverview";

// The test build fixes Platform.OS from this variable, as Metro does for each app.
const android = process.env.T3_MOBILE_TEST_PLATFORM === "android";

const asks: EnvironmentThreadShell = makeThreadShellFixture({
  id: ThreadId.make("asks"),
  title: "Asks",
  hasPendingApprovals: true,
});
const shared = { sections: [[asks]], onOpen: () => undefined, onCreate: () => undefined };

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.look = "dispatch";
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const render = (node: ReactNode) => act(async () => root.render(node));
const tabs = () =>
  [...container.querySelectorAll('[role="tab"]')].map(
    (tab) =>
      `${tab.getAttribute("aria-label")}${tab.getAttribute("aria-selected") === "true" ? " *" : ""}`,
  );
const home = (view: HomeView, showsGroups = true, onSelectView = vi.fn()) =>
  render(
    <WorkspaceOverview
      {...shared}
      view={view}
      showsGroups={showsGroups}
      needsYou={[asks]}
      onSelectView={onSelectView}
    />,
  );

it("shows a New thread button in the header only where the navigation has none", async () => {
  await home("threads");
  expect(container.querySelectorAll('[aria-label="New thread"]')).toHaveLength(android ? 0 : 1);
});

describe("the phone", () => {
  it("reports the selected view, and tells which one the user picks", async () => {
    const onSelectView = vi.fn();
    await home("groups", true, onSelectView);
    expect(tabs()).toEqual(["Groups *", "Threads", "Nexus"]);
    for (const tab of container.querySelectorAll<HTMLElement>('[role="tab"]')) {
      await act(async () => tab.click());
    }
    expect(onSelectView.mock.calls).toEqual([["groups"], ["threads"], ["nexus"]]);
  });

  it("offers no Groups while there is no group", async () => {
    await home("threads", false);
    expect(tabs()).toEqual(["Threads *", "Nexus"]);
  });

  it.each(["dispatch", "atlas", "proof"] as const)(
    "puts the switch first, then one line in Groups and the card in Threads (%s)",
    async (look) => {
      state.look = look;
      await home("groups");
      expect(container.textContent).toMatch(/^GroupsThreadsNexus.*Asks needs you$/);
      expect(container.textContent).not.toContain("card");
      await home("threads");
      expect(container.textContent).toMatch(
        look === "proof"
          ? /^GroupsThreadsNexus.*Proof card$/
          : /^GroupsThreadsNexus.*Dispatch card$/,
      );
      expect(container.textContent).not.toContain("needs you");
      await home("nexus");
      expect(container.textContent).toContain("Map");
      expect(container.textContent).not.toContain("card");
    },
  );
});

describe("the tablet sidebar", () => {
  it.each([
    ["dispatch", "Dispatch cardThreadsNexus"],
    ["proof", "DigestProof cardThreadsNexus"],
    ["atlas", "DigestThreads1NexusMap"],
  ] as const)("keeps its order, its digest and its two views (%s)", async (look, text) => {
    state.look = look;
    await render(<SidebarWorkspaceOverview {...shared} />);
    expect(container.textContent).toBe(text);
    expect(tabs()).toEqual(look === "atlas" ? ["Threads", "Nexus *"] : ["Threads *", "Nexus"]);
  });
});

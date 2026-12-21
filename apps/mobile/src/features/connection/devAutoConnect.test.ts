import type { NavigationState, PartialState } from "@react-navigation/native";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  pair: vi.fn(),
  goBack: vi.fn(),
  dispatch: vi.fn(),
  columns: false,
  // The root stack the form sits on when pairing succeeds.
  rootState: {
    key: "root",
    index: 2,
    routes: [
      { key: "home", name: "Home" },
      { key: "settings", name: "Settings" },
      { key: "new", name: "SettingsEnvironmentNew" },
    ],
  },
  // Navigation that is not ready yet holds callbacks here until the test flushes them.
  deferred: null as Array<() => void> | null,
}));

vi.mock("@react-navigation/native", () => ({
  StackActions: {
    replace: (name: string, params: object) => ({ type: "REPLACE", payload: { name, params } }),
  },
  CommonActions: {
    replaceParams: (params: object) => ({ type: "REPLACE_PARAMS", payload: { params } }),
  },
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  pairEnvironment: harness.pair,
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => harness.columns,
}));
vi.mock("../../lib/rootNavigation", () => ({
  rootNavigationRef: {
    getCurrentRoute: () => harness.rootState.routes[harness.rootState.index],
    getRootState: () => harness.rootState,
    getState: () => harness.rootState,
    getParent: () => undefined,
    canGoBack: () => true,
    goBack: harness.goBack,
    dispatch: harness.dispatch,
  },
  whenRootNavigationReady: (navigate: () => void) => {
    if (harness.deferred) harness.deferred.push(navigate);
    else navigate();
  },
}));
import { pairingFormLinkAction, startDevAutoConnect, withoutPairingTarget } from "./devAutoConnect";

const PAIRING_URL = "http://192.168.1.10:3783/pair#token=abc";

it("keeps the expected computer and first connection flow exclusive to the app", () => {
  const input = settingsLink({
    routeFor: "machine",
    linked: "other",
    entry: "home",
    mode: "direct",
  });
  expect(withoutPairingTarget(input)).toEqual(settingsLink({ mode: "direct" }));
});

function settingsLink(params: object): PartialState<NavigationState> {
  return {
    routes: [
      { name: "Home" },
      { name: "Settings", state: { routes: [{ name: "SettingsEnvironmentNew", params }] } },
    ],
  };
}

it("only prefills without the flag, and ignores the flag in production builds", () => {
  harness.pair.mockClear();
  vi.stubGlobal("__DEV__", true);
  startDevAutoConnect(settingsLink({ pairingUrl: PAIRING_URL }));
  vi.stubGlobal("__DEV__", false);
  startDevAutoConnect(settingsLink({ pairingUrl: PAIRING_URL, autoConnect: "1" }));
  expect(harness.pair).not.toHaveBeenCalled();
});

it.each(["SettingsEnvironmentNew", "ConnectionsNew"])(
  "replaces an open %s form for every external pairing link",
  (name) => {
    const params = { mode: "direct", freshPairing: "1" };
    const link = { routes: [{ name: "ConnectionsNew", params }] };
    for (const previous of [{ routeFor: "machine" }, params]) {
      const current: NavigationState = {
        key: "root",
        index: 1,
        type: "stack",
        stale: false,
        routeNames: ["Home", name],
        routes: [
          { key: "home", name: "Home" },
          { key: "form", name, params: previous },
        ],
      };
      expect(pairingFormLinkAction(link, current)).toEqual({
        type: "REPLACE",
        source: "form",
        target: "root",
        payload: { name, params },
      });
      expect(pairingFormLinkAction(settingsLink({ pairingUrl: PAIRING_URL }), current)?.type).toBe(
        "REPLACE_PARAMS",
      );
    }
  },
);

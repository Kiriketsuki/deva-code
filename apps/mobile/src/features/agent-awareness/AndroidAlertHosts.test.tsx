import * as NodeFS from "node:fs";
import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({ os: "android", alerts: vi.fn() }));

/* oxlint-disable deva/no-mock-soup-in-tests -- The unit project keeps Platform.OS a runtime value. The closed sheets need no real views. */
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return harness.os;
    },
  },
}));
vi.mock("expo-notifications", () => ({}));
vi.mock("@react-navigation/native", async () => ({
  NavigationContainerRefContext: (await import("react")).createContext(null),
}));
vi.mock("../../components/ui/AppSymbol", () => ({}));
vi.mock("../../components/ui/AppText", () => ({}));
vi.mock("../../components/ui/Button", () => ({}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/Sheet", () => ({}));
vi.mock("../../components/ui/SheetScrollView", () => ({}));
vi.mock("../../lib/rootNavigation", () => ({ rootNavigationRef: null }));
vi.mock("../../state/atom-registry", () => ({}));
vi.mock("../../state/coordinatorQueues", () => ({}));
vi.mock("../../state/use-atom-command", () => ({}));
vi.mock("../../state/presentation", () => ({
  connectedEnvironmentIdsAtom: Atom.make(["first", "second"]),
}));
vi.mock("../../state/awayNotifications", () => ({
  away: { alertsAtom: harness.alerts },
  selectedDigestAtom: Atom.make(null),
  pendingDigestsAtom: Atom.make([]),
}));
vi.mock("../queues/MergeApprovalNeedsYouCard", () => ({}));
vi.mock("../queues/CardLinks", async () => ({
  CardSheetNavigation: (await import("react")).createContext(null),
}));
vi.mock("../queues/QuestionHistory", () => ({}));
vi.mock("../queues/VisualArtifactPreview", () => ({}));
vi.mock("../queues/visualLoading", () => ({}));
vi.mock("../threads/AgentText", () => ({}));
vi.mock("../threads/ThreadQuestionsCard", () => ({}));
vi.mock("./androidNotifications", () => ({}));
vi.mock("./awayAlerts", () => ({}));
vi.mock("./remoteRegistration", () => ({}));
vi.mock("./foregroundNotificationBehavior", () => ({}));
vi.mock("./notificationPayload", () => ({}));
vi.mock("./notificationNavigation", () => ({}));
vi.mock("./notificationPermissions", () => ({}));
vi.mock("./BackgroundAlertsHost", () => ({ BackgroundAlertsHost: () => "service host" }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { AndroidAlertHosts } from "./AndroidAlertHosts";
import { AwayNotificationsHost } from "./AwayNotificationsHost";

/** Renders one host and gives the servers whose alerts it follows. */
function follow(host: ReactNode) {
  harness.alerts.mockReset().mockImplementation(() => Atom.make(null));
  const html = renderToStaticMarkup(
    <RegistryContext.Provider value={AtomRegistry.make()}>{host}</RegistryContext.Provider>,
  );
  return { html, servers: harness.alerts.mock.calls.map(([id]) => id) };
}

it.each([
  ["android", { html: "service host", servers: ["first", "second"] }, []],
  ["ios", { html: "", servers: [] }, ["first", "second"]],
])("follows the alerts of each server once on %s", (os, android, sheets) => {
  harness.os = os;
  expect(follow(<AndroidAlertHosts />)).toEqual(android);
  expect(follow(<AwayNotificationsHost navigate={() => {}} />).servers).toEqual(sheets);
});

it("mounts the Android hosts outside the provider that waits for a drawn view", () => {
  const app = NodeFS.readFileSync(new URL("../../App.tsx", import.meta.url), "utf8");
  const [outside, inside = ""] = app
    .slice(app.indexOf("function AppContent()"))
    .split(/<\/?SafeAreaProvider>/);
  expect(outside).toContain("<AndroidAlertHosts />");
  expect(inside).toContain("<AwayNotificationsHost ");
  expect(app.match(/<(AndroidAlertHosts|BackgroundAlertsHost|AwayAlertSubscriptions)\b/g)).toEqual([
    "<AndroidAlertHosts",
  ]);
});

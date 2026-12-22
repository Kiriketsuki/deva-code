import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
} from "@deva/client-runtime/thread-row-layout";
import { EnvironmentId } from "@deva/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type NativeProps = { children?: ReactNode; className?: string };

const screen = vi.hoisted(() => ({ fontScale: 1 }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real row lines and layout. */
vi.mock("react-native", () => ({
  Platform: { OS: "android", select: () => undefined },
  View: ({ children, className }: NativeProps) => <div className={className}>{children}</div>,
  useWindowDimensions: () => ({ width: 320, height: 640, fontScale: screen.fontScale }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("./PriorityQuota", () => ({}));
vi.mock("../../components/ui/RowPressable", () => ({}));
vi.mock("./CustomSnoozeSheet", () => ({}));
vi.mock("../../state/atom-registry", () => ({}));
vi.mock("../../state/coordinatorQueues", () => ({}));
vi.mock("../../state/thread-order", () => ({}));
vi.mock("../../state/threads", () => ({}));
vi.mock("@react-native-menu/menu", () => ({}));
vi.mock("@react-navigation/native", () => ({}));
vi.mock("../../components/ui/AppSymbol", () => ({}));
vi.mock("../../components/ui/Menu", () => ({}));
vi.mock("./ThreadGroupEditSheet", () => ({}));
vi.mock("../../components/ProjectFavicon", () => ({}));
vi.mock("../../components/ProviderIcon", () => ({}));
vi.mock("../../lib/copyTextWithHaptic", () => ({}));
vi.mock("../../lib/copyThreadReference", () => ({}));
vi.mock("../../lib/useUniwindTheme", () => ({}));
vi.mock("../../components/ui/useControlTheme", () => ({}));
vi.mock("../../state/use-pending-new-tasks", () => ({}));
vi.mock("../../state/queries", () => ({}));
vi.mock("./use-new-task-project-defaults", () => ({}));
vi.mock("../../state/use-thread-pr", () => ({}));
vi.mock("../home/thread-swipe-actions", () => ({}));
vi.mock("./useThreadWorkspace", () => ({}));
vi.mock("./turnThreadIntoProject", () => ({}));
vi.mock("./threadGroupActions", () => ({}));
vi.mock("../home/threadArchive", () => ({}));
vi.mock("./thread-search-match", () => ({}));
vi.mock("./ThreadHostPressureIcon", () => ({}));
vi.mock("../settings/appearance/useScaledTextRole", () => ({}));
vi.mock("../../lib/mobileTheme", () => ({}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { ThreadRowLines, type ThreadRowItemContent } from "./thread-list-items";

const content: ThreadRowItemContent = {
  environmentId: EnvironmentId.make("env"),
  title: "Owner with a long title",
  titleClassName: "",
  project: null,
  branch: null,
  issues: undefined,
  pr: null,
  environmentLabel: null,
  agents: null,
  subagents: 0,
  timeLabel: "2m",
  metrics: {
    titleLineHeight: 20,
    metadataLineHeight: 16,
    projectIconSize: 20,
    machineIconSize: 12,
    onTitleTextLayout: undefined,
  },
  tone: { text: "", icon: "", mutedIcon: "", time: "", providerSurfaceColor: undefined },
};
const layout = resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT);

it("lets the badges give way to the run status only at a large text size", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const slotClasses = async (fontScale: number) => {
    screen.fontScale = fontScale;
    await act(async () =>
      root.render(
        <ThreadRowLines
          key={fontScale}
          content={content}
          layout={layout}
          topTrailing={<i>Needs you</i>}
          status={<b>Input</b>}
        />,
      ),
    );
    const slot = container.querySelector("b")!.parentElement!;
    expect(slot.textContent).toBe("Needs youInput");
    return slot.className.split(" ");
  };

  expect(await slotClasses(1)).not.toContain("shrink");
  expect(await slotClasses(2)).toContain("shrink");
  await act(async () => root.unmount());
});

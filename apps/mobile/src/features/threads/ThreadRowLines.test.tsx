import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
} from "@deva/client-runtime/thread-row-layout";
import { EnvironmentId } from "@deva/contracts";
import type { CSSProperties, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type NativeProps = { children?: ReactNode; className?: string; style?: unknown };

const screen = vi.hoisted(() => ({ fontScale: 1 }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real row lines and layout. */
vi.mock("react-native", () => ({
  Platform: { OS: "android", select: () => undefined },
  View: ({ children, className, style }: NativeProps) => (
    <div
      className={className}
      style={Object.assign({}, ...[style].flat().filter(Boolean)) as CSSProperties}
    >
      {children}
    </div>
  ),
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
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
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

it("lets the badges give way to the run status at each text size", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  for (const fontScale of [1, 2]) {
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
    expect(slot.className.split(" ")).toContain("shrink");
  }
  await act(async () => root.unmount());
});

const ITEMS = ["projectIcon", "projectName", "environment", "branch", "terminals"].concat([
  "pullRequest",
  "issues",
  "agents",
  "subagents",
]);

it("keeps the title and shrinks one kind of item at a time beside it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const lines = async (top: string[], squeezed: boolean) => {
    await act(async () =>
      root.render(
        <ThreadRowLines
          content={{ ...content, branch: "a-long-branch", project }}
          layout={resolveSidebarRowLayout({ top, hidden: ITEMS.filter((id) => !top.includes(id)) })}
          squeezed={squeezed}
          status={<b>Input</b>}
        />,
      ),
    );
    const classes = (text: string) => {
      const item = [...container.querySelectorAll("span")].find((x) => x.textContent === text);
      return item?.closest(".gap-2 > *")?.className.split(" ") ?? null;
    };
    const slot = container.querySelector("b")!.parentElement!.className.split(" ");
    return { classes, slot, items: [...container.querySelectorAll<HTMLElement>(".min-w-0")] };
  };
  const project = {
    title: "Sample",
    faviconPath: null,
    projectIcon: null,
    workspaceRoot: "/sample",
  } as unknown as ThreadRowItemContent["project"];

  const alone = await lines(["title", "time"], false);
  expect(alone.classes(content.title)).toEqual(expect.arrayContaining(["min-w-12", "flex-1"]));
  expect(alone.slot).toContain("shrink");

  // The branch gives way, so the status keeps its width.
  const beside = await lines(["title", "projectName", "branch:wide", "time"], false);
  expect(beside.classes("a-long-branch")).toContain("shrink");
  expect(beside.classes("Sample")).toContain("shrink");
  expect(beside.slot).not.toContain("shrink");

  // Only its icon is left, and the status ends early.
  const squeezed = await lines(["title", "projectName", "branch:wide", "time"], true);
  expect(squeezed.classes("Sample")).toBeNull();
  expect(squeezed.classes("a-long-branch")).toContain("shrink-0");
  expect(squeezed.items.some((item) => item.style.width === "12px")).toBe(true);
  expect(squeezed.slot).toContain("shrink");

  // A spacer makes the title an item that shrinks too, except on a squeezed line.
  expect((await lines(["title", "spacer", "time"], false)).slot).not.toContain("shrink");
  const spaced = await lines(["title", "spacer", "time"], true);
  expect(spaced.classes(content.title)).toContain("flex-1");
  expect(spaced.slot).toContain("shrink");
  await act(async () => root.unmount());
});

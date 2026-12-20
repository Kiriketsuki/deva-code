import "~/index.css";

import type {
  SwarmBoardMember,
  SwarmBoardMessage,
  SwarmBoardScreenshot,
  SwarmBoardSnapshot,
} from "@deva/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SwarmBoardView, type SwarmBoardViewProps } from "../swarm/SwarmBoardView";
import { SwarmHeaderPill } from "./SwarmHeaderPill";

const HTTP_BASE_URL = "http://swarm.test";

const member = (name: string, overrides: Partial<SwarmBoardMember> = {}): SwarmBoardMember => ({
  name,
  model: "gemini-pro",
  role: "worker",
  state: "waiting",
  wakeMode: "mentions",
  waitSince: 0,
  lastReadSeq: 0,
  unreadCount: 0,
  activity: "",
  activityKind: "",
  conversationId: `conv-${name}`,
  stepCount: 3,
  lastStepFailed: false,
  failureKind: null,
  failureText: "",
  postCount: 1,
  lastPostSeq: 0,
  lastPostTime: "",
  isRoleWorker: false,
  taskSummary: null,
  ...overrides,
});

const SHOT: SwarmBoardScreenshot = {
  id: "shot-1",
  seq: 2,
  agent: "builder",
  caption: "Settings pane after fix",
  fileName: "settings.png",
  relativeUrl: "/api/assets/signed/settings.png",
  time: "10:02",
};

const message = (seq: number, overrides: Partial<SwarmBoardMessage>): SwarmBoardMessage => ({
  seq,
  agent: "lead",
  text: "",
  time: `10:0${seq}`,
  timestampMs: null,
  mentions: [],
  mentionsAll: false,
  screenshots: [],
  ...overrides,
});

const SNAPSHOT: SwarmBoardSnapshot = {
  swarmId: "swarm-1",
  providerDriver: "antigravity",
  title: "Settings rework",
  currentMember: "builder",
  headSeq: 3,
  goal: { title: "Ship the settings rework", line: "Every pane loads under 100 ms." },
  planThreads: [
    {
      id: "t1",
      title: "Panes",
      goal: "One card per pane",
      tasks: ["builder", "tester", "Sweep the docs"],
    },
  ],
  members: [
    member("lead", { role: "coordinator", state: "working", postCount: 2 }),
    member("builder", {
      state: "working",
      activity: "Editing SettingsPane.tsx",
      activityKind: "tool",
      unreadCount: 2,
      taskSummary: "Audit panes",
    }),
    member("tester", {
      lastStepFailed: true,
      failureKind: "quota",
      failureText: "Daily limit hit.",
      taskSummary: "Run the pane suite",
    }),
    member("ghost", { state: "killed", postCount: 0 }),
    member("narrator", { role: "narrator", isRoleWorker: true }),
  ],
  messages: [
    message(1, {
      text: "@builder audit the panes, then ping @tester.",
      mentions: ["builder", "tester"],
    }),
    message(2, {
      agent: "builder",
      text: "Done, see screenshot. Ready for @all review.",
      mentionsAll: true,
      screenshots: [SHOT],
    }),
    message(3, {
      agent: "tester",
      text: "Quota hit while checking #2 for issue #57.",
      mentions: [],
    }),
  ],
  totalMessages: 3,
  edges: [
    { from: "lead", to: "builder", count: 1, direct: 1, viaAll: 0 },
    { from: "lead", to: "tester", count: 1, direct: 1, viaAll: 0 },
    { from: "builder", to: "lead", count: 1, direct: 0, viaAll: 1 },
  ],
  screenshots: [SHOT],
  etag: "etag-1",
  updatedAt: "2026-12-20T10:03:00Z",
};

function view(overrides: Partial<SwarmBoardViewProps> = {}) {
  const props: SwarmBoardViewProps = {
    snapshot: SNAPSHOT,
    httpBaseUrl: HTTP_BASE_URL,
    maximized: false,
    canRefresh: true,
    refreshing: false,
    onRefresh: () => {},
    onToggleMaximized: () => {},
    ...overrides,
  };
  return <SwarmBoardView {...props} />;
}

const postSeqs = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-swarm-seq]")].map((node) =>
    Number(node.getAttribute("data-swarm-seq")),
  );

describe("SwarmBoardView", () => {
  it("explains /swarm when the thread has no board", async () => {
    const onRefresh = vi.fn();
    await using screen = await render(view({ snapshot: null, onRefresh }));
    await expect.element(screen.getByText("No swarm on this thread")).toBeVisible();
    await expect.element(screen.getByText("/swarm")).toBeVisible();
    await screen.getByRole("button", { name: "Refresh swarm board" }).click();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows the header status and wires refresh and expand", async () => {
    const onRefresh = vi.fn();
    const onToggleMaximized = vi.fn();
    await using screen = await render(view({ onRefresh, onToggleMaximized }));
    await expect.element(screen.getByRole("heading", { name: "Settings rework" })).toBeVisible();
    await expect.element(screen.getByText("Live")).toBeVisible();
    expect(screen.container.querySelector('[data-slot="swarm-status-line"]')?.textContent).toBe(
      "2 working, 2 waiting, 1 killed",
    );
    await screen.getByRole("button", { name: "Refresh swarm board" }).click();
    await screen.getByRole("button", { name: "Expand swarm board" }).click();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onToggleMaximized).toHaveBeenCalledTimes(1);
  });

  it("offers collapse and hides refresh without permission", async () => {
    await using screen = await render(view({ maximized: true, canRefresh: false }));
    await expect
      .element(screen.getByRole("button", { name: "Collapse swarm board" }))
      .toBeVisible();
    expect(screen.container.querySelector('[aria-label="Refresh swarm board"]')).toBeNull();
  });

  it("renders the overview goal, outcome threads and screenshot timeline", async () => {
    await using screen = await render(view());
    await expect.element(screen.getByText("Ship the settings rework")).toBeVisible();
    await expect.element(screen.getByText("Every pane loads under 100 ms.")).toBeVisible();
    const thread = screen.container.querySelector('[data-slot="swarm-plan-thread"]')!;
    expect(thread.textContent).toContain("Panes");
    expect(thread.textContent).toContain("Audit panes");
    expect(thread.textContent).toContain("Run the pane suite");
    // A workstream line that names no member is plain text, not a filter.
    expect(thread.textContent).toContain("Sweep the docs");
    expect([...thread.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "builder",
      "tester",
    ]);
    // Working before waiting, the coordinator first, and killed members left out.
    const pills = [...screen.container.querySelectorAll('[data-slot="swarm-member-pill"]')];
    expect(pills.map((pill) => pill.getAttribute("aria-label"))).toEqual([
      "Show posts for lead",
      "Show posts for builder",
      "Show posts for narrator",
      "Show posts for tester",
    ]);
    expect(pills[1]?.textContent).toBe("builderyou2");
    const image = screen.container.querySelector<HTMLImageElement>(
      '[data-slot="swarm-screenshot"] img',
    )!;
    expect(image.src).toBe(`${HTTP_BASE_URL}${SHOT.relativeUrl}`);
  });

  it("opens a screenshot in the lightbox", async () => {
    await using screen = await render(view());
    await screen.getByRole("button", { name: "Open screenshot Settings pane after fix" }).click();
    const lightbox = page.getByRole("dialog", { name: "Screenshot preview" });
    await expect.element(lightbox).toBeVisible();
    await expect.element(lightbox.getByText("Posted by builder in #2")).toBeVisible();
    await page.getByRole("button", { name: "Close screenshot preview" }).click();
    await expect.element(lightbox).not.toBeInTheDocument();
  });

  it("filters the board by a member pill from the overview", async () => {
    await using screen = await render(view());
    await screen.getByRole("button", { name: "Show posts for lead" }).click();
    await expect.element(screen.getByRole("button", { name: "lead", pressed: true })).toBeVisible();
    // lead's own post and the @all post. tester's post does not call on lead.
    expect(postSeqs(screen.container)).toEqual([1, 2]);
  });

  it("highlights mentions and filters the board by chip and search", async () => {
    await using screen = await render(view());
    await screen.getByRole("button", { name: /Board/ }).click();
    expect(postSeqs(screen.container)).toEqual([1, 2, 3]);
    const tokens = [...screen.container.querySelectorAll("[data-token]")].map((node) => [
      node.getAttribute("data-token"),
      node.textContent,
    ]);
    expect(tokens).toEqual([
      ["mention", "@builder"],
      ["mention", "@tester"],
      ["all", "@all"],
      ["cite", "#2"],
    ]);
    // #57 is not a post on the board, so it stays plain text.
    expect(screen.container.textContent).toContain("issue #57");
    // builder is the current member, so posts that call on builder carry the accent border.
    const forMe = [...screen.container.querySelectorAll("[data-for-me]")].map((node) =>
      Number(node.getAttribute("data-swarm-seq")),
    );
    expect(forMe).toEqual([1, 2]);

    await screen.getByRole("button", { name: "lead" }).click();
    expect(postSeqs(screen.container)).toEqual([1, 2]);

    await screen.getByRole("searchbox", { name: "Search posts" }).fill("zebra");
    await expect.element(screen.getByText("No posts match these filters.")).toBeVisible();
    await screen.getByRole("button", { name: "Clear filters" }).click();
    expect(postSeqs(screen.container)).toEqual([1, 2, 3]);
    await expect.element(screen.getByRole("button", { name: "All", pressed: true })).toBeVisible();
  });

  it("jumps to a cited post", async () => {
    await using screen = await render(view());
    await screen.getByRole("button", { name: /Board/ }).click();
    await screen.getByRole("button", { name: "Go to post 2" }).click();
    await expect
      .poll(() =>
        screen.container.querySelector("[data-highlighted]")?.getAttribute("data-swarm-seq"),
      )
      .toBe("2");
  });

  it("draws the static mention graph and the roster", async () => {
    await using screen = await render(view());
    await screen.getByRole("button", { name: /Roster & Mentions/ }).click();
    const nodes = [...screen.container.querySelectorAll('[data-slot="swarm-graph-node"]')];
    expect(nodes.map((node) => node.getAttribute("aria-label"))).toEqual([
      "Show posts for lead",
      "Show posts for builder",
      "Show posts for ghost",
      "Show posts for tester",
    ]);
    const edges = screen.container.querySelectorAll('[data-slot="swarm-graph-edge"]');
    expect(edges).toHaveLength(3);
    expect(screen.container.querySelectorAll("[data-all-only]")).toHaveLength(1);
    expect(screen.container.querySelector("animate, animateTransform")).toBeNull();

    await screen.getByRole("button", { name: "Hide inactive" }).click();
    expect(screen.container.querySelectorAll('[data-slot="swarm-graph-node"]')).toHaveLength(3);

    const rows = () => [...screen.container.querySelectorAll('[data-slot="swarm-roster-row"]')];
    expect(rows().map((row) => row.getAttribute("data-state"))).not.toContain("killed");
    const builder = rows().find((row) => row.textContent?.includes("builder"))!;
    expect(builder.textContent).toContain("you");
    expect(builder.textContent).toContain("gemini-pro");
    expect(builder.textContent).toContain("Wake: mentions");
    expect(builder.querySelector('[data-slot="swarm-activity"]')?.textContent).toBe(
      "Editing SettingsPane.tsx",
    );
    expect(builder.querySelector('[aria-label="2 unread"]')).not.toBeNull();
    const tester = rows().find((row) => row.textContent?.includes("tester"))!;
    expect(tester.querySelector('[data-slot="swarm-failure"]')?.textContent).toContain(
      "Daily limit hit.",
    );

    await screen.getByRole("button", { name: "Show killed (1)" }).click();
    expect(rows().map((row) => row.getAttribute("data-state"))).toContain("killed");
  });

  it("jumps from a graph node to the filtered board", async () => {
    await using screen = await render(view());
    await screen.getByRole("button", { name: /Roster & Mentions/ }).click();
    await screen.getByRole("button", { name: "Show posts for builder" }).first().click();
    await expect
      .element(screen.getByRole("button", { name: "builder", pressed: true }))
      .toBeVisible();
    expect(postSeqs(screen.container)).toEqual([1, 2]);
  });
});

describe("SwarmHeaderPill", () => {
  it("shows the worker count and opens the board", async () => {
    const onOpen = vi.fn();
    await using screen = await render(
      <SwarmHeaderPill workerCount={4} workingCount={2} waitingCount={1} onOpen={onOpen} />,
    );
    const pill = screen.getByRole("button", { name: "Open swarm board: 2 working, 1 waiting" });
    await expect.element(pill).toHaveTextContent("Swarm · 4");
    expect(pill.element().querySelector(".bg-success")).not.toBeNull();
    await pill.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("marks a swarm with no working member as waiting", async () => {
    await using screen = await render(
      <SwarmHeaderPill workerCount={3} workingCount={0} waitingCount={3} onOpen={() => {}} />,
    );
    const pill = screen.getByRole("button", { name: /Open swarm board/ });
    expect(pill.element().querySelector(".bg-warning")).not.toBeNull();
  });
});

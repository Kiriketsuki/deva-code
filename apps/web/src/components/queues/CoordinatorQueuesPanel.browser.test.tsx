import { RegistryContext } from "@effect/atom-react";
import {
  CoordinatorDecisionId,
  CoordinatorNeedsYouId,
  CoordinatorWaitId,
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  type ScopedThreadRef,
} from "@deva/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { Atom } from "effect/reactivity";
import { environmentThreadShells } from "~/state/threads";
import type { useQuietThreadShell } from "~/state/entities";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import {
  createFixtureSnapshot,
  createPanelTestHarness,
  TARGET_THREAD_ID,
} from "../../../test/coordinatorQueuesHarness";
import { render } from "../../../test/render";
import { awayCardAtom } from "~/state/awayNotifications";
import { AwayNotificationsHost, AwayDigestDialog } from "./AwayNotificationsHost";
import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";
import { setCoordinatorQueuesSection } from "./coordinatorQueuesSectionStore";

describe("CoordinatorQueuesPanel", () => {
  it.each(["file", "thread", "side file"] as const)(
    "opens the %s from an alert and closes only the dialog",
    async (kind) => {
      const environmentId = EnvironmentId.make("alert");
      const threadId = ThreadId.make(kind === "side file" ? "unmounted-side" : "source");
      const fixture = createFixtureSnapshot(threadId);
      const target = kind !== "thread" ? "src/app.ts" : TARGET_THREAD_ID;
      const item = {
        ...fixture.needsYou[0]!,
        links: [{ kind: kind === "side file" ? ("file" as const) : kind, target }],
      };
      using harness = createPanelTestHarness({
        environmentId,
        threadId,
        snapshot: { ...fixture, needsYou: [item] },
        initialValues: [
          Atom.initialValue(
            environmentThreadShells.quietThreadShellAtom({ environmentId, threadId }),
            kind === "side file"
              ? ({
                  lineage: { sideChat: true, parentThreadId: ThreadId.make("parent") },
                } as ReturnType<typeof useQuietThreadShell>)
              : null,
            { skipInitialRun: true },
          ),
        ],
      });
      harness.registry.set(awayCardAtom, { environmentId, threadId, needsYouId: item.id });
      await using screen = await render(
        <RegistryContext value={harness.registry}>
          <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
            <AwayNotificationsHost />
          </CoordinatorQueuesRuntimeContext>
        </RegistryContext>,
      );
      using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);
      await userEvent.click(page.getByRole("button", { name: target, exact: true }));
      const panelThreadId = kind === "side file" ? ThreadId.make("parent") : threadId;
      if (kind !== "thread") {
        const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, {
          environmentId,
          threadId: panelThreadId,
        });
        expect(panel).toMatchObject({ isOpen: true, activeSurfaceId: "file:src/app.ts" });
      }
      expect(navigate).toHaveBeenCalledWith({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: kind !== "thread" ? panelThreadId : TARGET_THREAD_ID },
      });
      expect(harness.registry.get(awayCardAtom)).toBeNull();
      expect(harness.resolveCalls).toHaveLength(0);
      expect(harness.dismissCalls).toHaveLength(0);
    },
  );

  it("compares pictures without changing the answer and keeps them in the decision ledger", async () => {
    const environmentId = EnvironmentId.make("env-layout");
    const threadId = ThreadId.make("thread-layout");
    const threadRef = { environmentId, threadId };
    const fixture = createFixtureSnapshot(threadId);
    const image = (attachmentId: string) => ({
      kind: "image" as const,
      attachmentId,
      mimeType: "image/png",
    });
    const item = {
      ...fixture.needsYou[0]!,
      title: "Which look for the group page?",
      summary: "Both show the **same threads**.",
      priority: "normal" as const,
      category: "ui" as const,
      allowCustomAnswer: false,
      options: [
        { id: "cards", label: "A: Cards", recommended: true, image: image("cards") },
        {
          id: "list",
          label: "B: One list",
          description: "**More rows** fit",
          image: image("list"),
        },
      ],
    };
    const question = {
      id: "layout",
      prompt: item.title,
      image: { ...image("overview"), alt: "Current layout" },
      options: item.options,
    };
    using harness = createPanelTestHarness({
      ...threadRef,
      pictures: [
        ["cards", "A: Cards"],
        ["list", "B: One list"],
        ["overview", item.title],
      ],
      snapshot: { ...fixture, needsYou: [item] },
      resolvedSnapshot: {
        ...fixture,
        needsYou: [
          {
            ...item,
            status: "resolved",
            options: [],
            questions: [question],
            answers: [{ questionId: question.id, optionIds: ["cards"] }],
          },
        ],
        decisions: [{ ...fixture.decisions[0]!, sourceNeedsYouId: item.id }],
      },
    });
    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    const cards = screen.getByRole("radio", { name: /A: Cards/ });
    await userEvent.click(cards);
    expect(screen.getByText("same threads").element().tagName).toBe("STRONG");
    expect(screen.getByText("More rows").element().tagName).toBe("STRONG");
    await userEvent.click(screen.getByRole("button", { name: "Expand B: One list" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toHaveAccessibleName("B: One list");
    await userEvent.click(dialog.getByRole("button", { name: "Expand A: Cards" }));
    await expect.element(dialog).toHaveAccessibleName("A: Cards");
    await userEvent.click(dialog.getByRole("button", { name: "Close image preview" }));
    await expect.element(cards).toBeChecked();
    expect(harness.resolveCalls).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: /Made Decisions/ }));
    await expect.element(screen.getByRole("button", { name: "Expand B: One list" })).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Current layout" })).toBeVisible();
    expect(screen.getByText("More rows").element().tagName).toBe("STRONG");
    await expect.element(cards).toBeDisabled();
    await expect.element(cards).toBeChecked();
  });

  it("renders 3 tabs with live badge counts and handles explicit batch submission with in-flight disable", async () => {
    const envId = EnvironmentId.make("env-panel-atomic");
    const threadId = ThreadId.make("thread-panel-atomic");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: true,
      deferResolveNeedsYou: true,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByRole("button", { name: /Needs You\s*1/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Waiting For\s*2/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Made Decisions\s*2/ })).toBeVisible();

    const primaryOption = screen.getByRole("radio", { name: /Use Cloudflare Worker/ });
    const secondaryOption = screen.getByRole("radio", { name: /Use Fly\.io Node relay/ });
    await expect.element(primaryOption).toBeEnabled();

    await userEvent.click(primaryOption);
    expect(harness.resolveCalls).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Send answers" }));
    await expect.element(primaryOption).toBeDisabled();
    await expect.element(secondaryOption).toBeDisabled();

    await vi.waitFor(() => {
      expect(harness.resolveCalls).toHaveLength(1);
    });
    expect(harness.resolveCalls[0]).toEqual({
      threadId,
      items: [
        {
          id: "ny-1",
          expectedRevision: 1,
          answers: [{ questionId: "ny-1", optionIds: ["opt-cf"] }],
        },
      ],
      steerThread: true,
    });

    harness.releaseResolve();
    await expect.element(primaryOption).toBeEnabled();
  });

  it("gates interactive actions when permissionAtom denies operating scope", async () => {
    const envId = EnvironmentId.make("env-panel-readonly");
    const threadId = ThreadId.make("thread-panel-readonly");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: false,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect
      .element(screen.getByRole("heading", { name: "Choose deployment topology" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("radio", { name: /Use Cloudflare Worker/ }))
      .toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Dismiss" })).toBeDisabled();
    await expect
      .element(
        screen.getByText("Read-only connection: operating permissions are required to respond."),
      )
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Waiting For/ }));
    await expect.element(screen.getByText("Wait for PR #29 checks")).toBeVisible();
    const resolveButton = [...screen.container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Resolve"),
    );
    expect(resolveButton?.disabled).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: /Made Decisions/ }));
    await expect.element(screen.getByText("Use segmented tabs")).toBeVisible();
    const overrideButtons = [...screen.container.querySelectorAll("button")].filter((button) =>
      button.textContent?.includes("Override & steer"),
    );
    expect(overrideButtons.length).toBeGreaterThan(0);
    expect(overrideButtons.every((button) => button.disabled)).toBe(true);
  });

  it("handles Waiting For thread links, PR links, and manual resolve", async () => {
    const envId = EnvironmentId.make("env-panel-waits");
    const threadId = ThreadId.make("thread-panel-waits");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: true,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    const openedUrls: Array<string> = [];
    const popupAnchor = {
      href: "",
      rel: "",
      click() {
        openedUrls.push(this.href);
      },
      remove() {},
    };
    const popup = {
      opener: null as unknown,
      document: {
        createElement: () => popupAnchor,
        body: { append: () => {} },
      },
    };
    using navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);
    using _windowOpenSpy = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);

    await expect.element(screen.getByRole("button", { name: /Waiting For\s*2/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Waiting For/ }));
    await expect.element(screen.getByText("Wait for PR #29 checks")).toBeVisible();
    await expect.element(screen.getByText("Wait for child build thread")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Open target thread" }));
    expect(navigateSpy).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: envId,
        threadId: TARGET_THREAD_ID,
      },
    });

    const prLink = screen.getByRole("link", { name: "Open pull request" });
    await userEvent.click(prLink);
    await vi.waitFor(() => {
      expect(openedUrls).toEqual(["https://github.com/org/repo/pull/29"]);
    });

    const waitCard = screen.container.querySelector('[data-wait-id="wait-pr"]')!;
    const resolveBtn = [...waitCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Resolve"),
    )!;
    await expect.element(resolveBtn).toBeEnabled();
    await userEvent.click(resolveBtn);
    await vi.waitFor(() => {
      expect(harness.resolveWaitCalls).toHaveLength(1);
    });
    expect(harness.resolveWaitCalls[0]).toEqual({
      id: CoordinatorWaitId.make("wait-pr"),
      status: "resolved",
      wakeOwner: true,
    });
  });

  it("opens on the section the section store holds, with a muted wait badge", async () => {
    const envId = EnvironmentId.make("env-panel-initial-waits");
    const threadId = ThreadId.make("thread-panel-initial-waits");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({ environmentId: envId, threadId, canOperate: true });
    setCoordinatorQueuesSection(threadRef, "waiting-for");

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Wait for PR #29 checks")).toBeVisible();
    const waitingTab = screen.getByRole("button", { name: /Waiting For\s*2/ });
    await expect.element(waitingTab).toHaveAttribute("aria-pressed", "true");
    const waitBadge = waitingTab.element().querySelector('[data-slot="badge"]');
    expect(waitBadge?.textContent).toBe("2");
    expect(waitBadge?.outerHTML).not.toMatch(/destructive|warning/);
  });

  it("supports Made Decisions Override & Steer with expectedVersion and irreversible confirmation", async () => {
    const envId = EnvironmentId.make("env-panel-decisions");
    const threadId = ThreadId.make("thread-panel-decisions");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: true,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByRole("button", { name: /Made Decisions\s*2/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Made Decisions/ }));
    await expect.element(screen.getByText("Use segmented tabs")).toBeVisible();

    // 1) Reversible decision overrides immediately with expectedVersion: 2.
    const revCard = screen.container.querySelector('[data-decision-id="dec-rev"]')!;
    const revOverrideBtn = [...revCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Override & steer"),
    )!;
    await expect.element(revOverrideBtn).toBeEnabled();
    await userEvent.click(revOverrideBtn);
    const revApplyBtn = [...revCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Apply override & steer"),
    )!;
    await userEvent.click(revApplyBtn);
    await vi.waitFor(() => {
      expect(harness.overrideCalls).toHaveLength(1);
    });
    expect(harness.overrideCalls[0]).toEqual({
      id: CoordinatorDecisionId.make("dec-rev"),
      expectedVersion: 2,
      overrideChoice: "Underline tabs",
      steerThread: true,
    });

    // 2) Irreversible decision requires confirmation dialog before calling overrideDecision with expectedVersion: 4.
    const irrevCard = screen.container.querySelector('[data-decision-id="dec-irrev"]')!;
    const irrevOverrideBtn = [...irrevCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Override & steer"),
    )!;
    await userEvent.click(irrevOverrideBtn);
    const irrevApplyBtn = [...irrevCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Apply override & steer"),
    )!;
    await userEvent.click(irrevApplyBtn);

    expect(harness.overrideCalls).toHaveLength(1);
    await expect.element(page.getByText("Override irreversible decision?")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Confirm override" }));
    await vi.waitFor(() => {
      expect(harness.overrideCalls).toHaveLength(2);
    });
    expect(harness.overrideCalls[1]).toEqual({
      id: CoordinatorDecisionId.make("dec-irrev"),
      expectedVersion: 4,
      overrideChoice: "Archive table",
      steerThread: true,
    });
  });

  it("shows the text of each card formatted, and lets it load, run or open nothing by itself", async () => {
    const environmentId = EnvironmentId.make("env-panel-text");
    const threadId = ThreadId.make("thread-panel-text");
    const base = createFixtureSnapshot(threadId);
    const steps = "**Steps, on the web:**\n1. Open `Settings`\n2. Tap *Save*\n- [x] done";
    const hostile = [
      "![chart](https://pixel.example.com/a.png)",
      '<form action="https://pixel.example.com"><button>Approve</button></form>',
      "<img src=https://pixel.example.com/b.png onerror=alert(1)><script>alert(1)</script>",
      "[run](javascript:alert(1)) [docs](https://example.com/docs)",
    ].join("\n\n");
    const question = {
      ...base.needsYou[0]!,
      summary: `${steps}\n\n${hostile}`,
      questions: [
        {
          id: "target",
          prompt: "1. Use **Fly** or `relay`?",
          options: [
            { id: "fly", label: "Use *Fly*", description: "Runs on **Node**, see `infra/`" },
            { id: "plain", label: "Neither", description: "Keep it" },
          ],
        },
        // The address, the two spaces and the sign after the bold word are a part of the text.
        {
          id: "parts",
          prompt:
            "**See** \u2060 [docs](https://example.com/docs), www.example.com or `a  b`\r- [x] not a list",
          options: [],
        },
        // The two Markdown parsers read this text in a different way, and one of them sees a picture.
        {
          id: "mixed",
          prompt: "<a href=https://pixel.example.com>x]![mixed](https://pixel.example.com/c.png)",
          options: [],
        },
      ],
    };
    const plain = { ...question, id: CoordinatorNeedsYouId.make("ny-plain"), title: "Plain" };
    using harness = createPanelTestHarness({
      environmentId,
      threadId,
      snapshot: {
        ...base,
        needsYou: [question, { ...plain, summary: "First line\nsecond line", questions: [] }],
        waits: [{ ...base.waits[0]!, summary: steps }],
        decisions: [{ ...base.decisions[0]!, rationale: steps }],
      },
    });
    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={{ environmentId, threadId }} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    const expectSteps = async () => {
      await expect
        .element(screen.getByText("Steps, on the web:", { exact: true }))
        .toHaveProperty("tagName", "STRONG");
      const items = [...screen.container.querySelectorAll("article li")].slice(0, 3);
      expect(items.map((item) => item.textContent?.trim())).toEqual([
        "Open Settings",
        "Tap Save",
        "☑ done",
      ]);
      expect(items[0]?.querySelector("code")?.textContent).toBe("Settings");
    };

    await expectSteps();
    // The name of the group and of each choice comes from the shown text, so it has no signs.
    await expect
      .element(screen.getByRole("radiogroup", { name: "1. Use Fly or relay?", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("radio", { name: "Use *Fly* Runs on Node, see infra/" }))
      .toBeVisible();

    const card = screen.container.querySelector("article")!;
    expect(card.textContent).toContain(
      "See \u2060 docs (https://example.com/docs), www.example.com or a  b - [x] not a list",
    );
    const spaced = [...card.querySelectorAll("code")].find((code) => code.textContent === "a  b")!;
    expect(getComputedStyle(spaced).whiteSpace).toBe("pre-wrap");
    expect(card.textContent).toContain("mixed");
    expect(card.querySelectorAll("img, form, script, iframe, input[type=checkbox]")).toHaveLength(
      0,
    );
    expect([...card.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([
      "https://pixel.example.com/a.png",
      // The address in the HTML that shows as text.
      "https://pixel.example.com/b.png",
      "https://example.com/docs",
    ]);
    expect(card.textContent).toContain("<button>Approve</button>");
    expect(card.textContent).toContain("<script>alert(1)</script>");

    const text = screen.getByText(/First line/);
    await expect.element(text).toHaveProperty("tagName", "P");
    expect(text.element().className).toBe(
      "whitespace-pre-wrap text-muted-foreground text-xs leading-relaxed",
    );

    await userEvent.click(screen.getByRole("button", { name: /Waiting For/ }));
    await expectSteps();
    await userEvent.click(screen.getByRole("button", { name: /Made Decisions/ }));
    await expectSteps();
  });

  it("keeps a typed answer and its focus while the agent changes the text of the card", async () => {
    const environmentId = EnvironmentId.make("env-panel-typing");
    const threadId = ThreadId.make("thread-panel-typing");
    const base = createFixtureSnapshot(threadId);
    using harness = createPanelTestHarness({ environmentId, threadId, snapshot: base });
    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={{ environmentId, threadId }} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Other" }));
    const answer = screen.getByRole("textbox", { name: "Choose deployment topology" });
    await userEvent.type(answer, "Keep");
    harness.publish({
      ...base,
      sequence: 2,
      needsYou: [
        { ...base.needsYou[0]!, revision: 2, summary: "Use **both**" },
        // Cards before and after this one, whatever the order of the list is.
        ...["2026-12-17", "2026-12-19"].map((day) => ({
          ...base.needsYou[0]!,
          id: CoordinatorNeedsYouId.make(`ny-${day}`),
          title: `Card of ${day}`,
          createdAt: IsoDateTime.make(`${day}T10:00:00.000Z`),
          updatedAt: IsoDateTime.make(`${day}T10:00:00.000Z`),
        })),
      ],
    });
    await expect
      .element(screen.getByText("both", { exact: true }))
      .toHaveProperty("tagName", "STRONG");
    await expect.element(screen.getByRole("heading", { name: "Card of 2026-12-19" })).toBeVisible();
    await userEvent.keyboard(" logs");
    await expect.element(answer).toHaveFocus();
    await expect.element(answer).toHaveValue("Keep logs");
  });
});

describe("AwayDigestDialog", () => {
  it.each(["Later", "Mark all reviewed", "Answer batch"])(
    "renders groups and respects %s",
    async (action) => {
      const environmentId = EnvironmentId.make("env-digest");
      const threadId = ThreadId.make("thread-digest");
      using harness = createPanelTestHarness({ environmentId, threadId });
      const fixture = createFixtureSnapshot(threadId);
      const needsYou = [
        { ...fixture.needsYou[0]!, summary: "Pick **one** [relay](https://example.com)" },
      ];
      const [first, ...others] = fixture.decisions;
      const decisions = [{ ...first!, rationale: "Matches `RightPanelTabs`" }, ...others];
      const group = {
        key: "build",
        name: "Build team",
        needsYou:
          action === "Answer batch"
            ? [
                {
                  ...needsYou[0]!,
                  revision: 3,
                  questions: [
                    { id: "deploy", prompt: "Where to deploy?", options: needsYou[0]!.options },
                    {
                      id: "confirm",
                      prompt: "Confirm target?",
                      options: [{ id: "yes", label: "Yes" }],
                    },
                  ],
                },
              ]
            : needsYou,
        decisions,
        readyForReview: [],
        blockedOrFailed: [],
      };
      const digest = {
        digestId: "window",
        windowStart: "2026-12-18T09:00:00.000Z",
        windowEnd: "2026-12-18T10:00:00.000Z",
        groups: [
          group,
          {
            ...group,
            key: "review",
            name: "Review team",
            needsYou: [],
            decisions: [],
            blockedOrFailed: [
              {
                threadId,
                title: "Build failed",
                reason: "failed" as const,
                updatedAt: "2026-12-18T09:50:00.000Z",
              },
            ],
          },
        ],
        truncated: { needsYou: 2, decisions: 0, readyForReview: 0, blockedOrFailed: 0 },
      };
      await using _screen = await render(
        <RegistryContext value={harness.registry}>
          <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
            <AwayDigestDialog
              environmentId={environmentId}
              digest={digest}
              runtime={harness.away}
            />
          </CoordinatorQueuesRuntimeContext>
        </RegistryContext>,
      );
      await expect.element(page.getByText("Build team")).toBeVisible();
      await expect.element(page.getByText("Review team")).toBeVisible();
      await expect.element(page.getByText(/and 2 more/)).toBeVisible();
      await expect
        .element(page.getByText("one", { exact: true }))
        .toHaveProperty("tagName", "STRONG");
      // The first focus is not on the link, so Enter does not open it.
      await expect.element(page.getByRole("link", { name: "relay" })).toBeVisible();
      await expect.element(page.getByRole("dialog")).toHaveFocus();
      await expect
        .element(page.getByText("RightPanelTabs", { exact: true }))
        .toHaveProperty("tagName", "CODE");
      if (action === "Answer batch") {
        await page.getByRole("radio", { name: /Use Cloudflare Worker/ }).click();
        await page.getByRole("radio", { name: /Yes/ }).click();
        await page.getByRole("button", { name: "Send answers" }).click();
        await expect.element(page.getByText("Answered")).toBeVisible();
        expect(harness.resolveCalls).toEqual([
          {
            threadId,
            steerThread: true,
            items: [
              {
                id: "ny-1",
                expectedRevision: 3,
                answers: [
                  { questionId: "deploy", optionIds: ["opt-cf"] },
                  { questionId: "confirm", optionIds: ["yes"] },
                ],
              },
            ],
          },
        ]);
      } else if (action === "Later") {
        await page.getByRole("button", { name: action }).click();
        await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
        expect(harness.ackCalls).toEqual([]);
      } else {
        await page.getByRole("button", { name: "Use Cloudflare Worker" }).click();
        await expect.element(page.getByText("Answered")).toBeVisible();
        expect(harness.resolveCalls).toEqual([
          { id: "ny-1", chosenOptionId: "opt-cf", steerThread: true },
        ]);
        await page.getByRole("button", { name: "Override", exact: true }).first().click();
        await page.getByRole("textbox", { name: "New choice" }).fill("Underline tabs");
        await page.getByRole("button", { name: "Apply override & steer" }).click();
        await expect.element(page.getByText("Decision overridden and steered")).toBeVisible();
        expect(harness.overrideCalls).toEqual([
          {
            id: "dec-rev",
            expectedVersion: 2,
            overrideChoice: "Underline tabs",
            steerThread: true,
          },
        ]);
        await page.getByRole("button", { name: action }).click();
        await vi.waitFor(() => expect(harness.ackCalls).toEqual([{ digestId: "window" }]));
      }
    },
  );
});

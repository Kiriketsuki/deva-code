import { RegistryContext } from "@effect/atom-react";
import {
  CoordinatorDecisionId,
  CoordinatorWaitId,
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
} from "@deva/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import {
  createFixtureSnapshot,
  createPanelTestHarness,
  TARGET_THREAD_ID,
} from "../../../test/coordinatorQueuesHarness";
import { render } from "../../../test/render";
import { AwayDigestDialog } from "./AwayNotificationsHost";
import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";
import { setCoordinatorQueuesSection } from "./coordinatorQueuesSectionStore";

describe("CoordinatorQueuesPanel", () => {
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
});

describe("AwayDigestDialog", () => {
  it.each(["Later", "Mark all reviewed", "Answer batch"])(
    "renders groups and respects %s",
    async (action) => {
      const environmentId = EnvironmentId.make("env-digest");
      const threadId = ThreadId.make("thread-digest");
      using harness = createPanelTestHarness({ environmentId, threadId });
      const { needsYou, decisions } = createFixtureSnapshot(threadId);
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

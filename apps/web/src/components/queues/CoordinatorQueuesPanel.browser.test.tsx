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
import { createPanelTestHarness, TARGET_THREAD_ID } from "../../../test/coordinatorQueuesHarness";
import { render } from "../../../test/render";
import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";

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

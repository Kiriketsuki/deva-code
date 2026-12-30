import { openThreadQuestions } from "@deva/client-runtime/state/coordinator-queues";
import {
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
  setMergeGuardClockForTesting,
} from "@deva/client-runtime/state/merge-approval-card";
import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  EnvironmentId,
  GovernanceMergeDeniedError,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  type AwayDigest,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouMergeApproval,
  type CoordinatorQueueSnapshot,
  type GovernanceMergeApproval,
  type ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { awayCardAtom } from "~/state/awayNotifications";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import {
  pendingThreadConstitutionOpenAtom,
  threadConstitutionEnvironment,
} from "~/state/threadConstitution";
import {
  createFixtureSnapshot,
  createPanelTestHarness,
} from "../../../test/coordinatorQueuesHarness";
import { render } from "../../../test/render";
import { GovernancePendingMergeCard } from "../chat/GovernancePendingMergeCard";
import { ToastProvider } from "../ui/toast";
import { AwayDigestDialog, AwayNotificationsHost } from "./AwayNotificationsHost";
import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";
import { MergeApprovalNeedsYouCard } from "./MergeApprovalNeedsYouCard";
import { QuestionForm } from "./QuestionForm";

function makeMergeItem(
  threadId: ThreadId,
  overrides: Omit<Partial<CoordinatorNeedsYouItem>, "mergeApproval"> & {
    readonly mergeApproval?: Partial<CoordinatorNeedsYouMergeApproval>;
    readonly omitMergeApproval?: boolean;
  } = {},
): CoordinatorNeedsYouItem {
  const approvalId = overrides.mergeApproval?.approvalId ?? "appr-412";
  const prNumber = overrides.mergeApproval?.prNumber ?? NonNegativeInt.make(412);
  return {
    id: CoordinatorNeedsYouId.make(overrides.id ?? `merge-approval:${approvalId}`),
    threadId,
    projectId: null,
    title: overrides.title ?? `Merge #${prNumber} into main, shop-app`,
    summary: "",
    category: "risk",
    priority: "high",
    options: [
      { id: MERGE_APPROVAL_APPROVE_OPTION_ID, label: "Approve once", tone: "primary" },
      { id: MERGE_APPROVAL_DECLINE_OPTION_ID, label: "Decline", tone: "danger" },
    ],
    revision: PositiveInt.make(1),
    allowCustomAnswer: false,
    defaultTaken: null,
    visualArtifact: null,
    ...(overrides.omitMergeApproval
      ? {}
      : {
          mergeApproval: {
            approvalId,
            prUrl: `https://github.com/acme/shop-app/pull/${prNumber}`,
            repository: "acme/shop-app",
            prNumber,
            prTitle: "Fix the login timeout",
            baseRef: "main",
            headSha: "abcdef1234567890abcdef1234567890abcdef12",
            changedLines: NonNegativeInt.make(84),
            checksPassed: NonNegativeInt.make(12),
            checksTotal: NonNegativeInt.make(12),
            reasons: ["This thread uses the Human only rule for main merges."],
            causes: [{ code: "human_only_rule", kind: "user_must_decide" }],
            lastError: null,
            lastErrorCode: null,
            ...overrides.mergeApproval,
          },
        }),
    status: overrides.status ?? "open",
    chosenOptionId: overrides.chosenOptionId ?? null,
    humanNote: overrides.humanNote ?? null,
    steerStatus: overrides.steerStatus ?? "none",
    steerDelivery: null,
    steerRunId: null,
    steerError: null,
    createdAt: overrides.createdAt ?? IsoDateTime.make("2026-12-24T08:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-12-24T08:00:00.000Z"),
    resolvedAt: null,
  };
}

function makeSnapshot(
  threadId: ThreadId,
  sequence: number,
  needsYou: ReadonlyArray<CoordinatorNeedsYouItem>,
): CoordinatorQueueSnapshot {
  const base = createFixtureSnapshot(threadId);
  return {
    ...base,
    sequence: NonNegativeInt.make(sequence),
    counts: {
      ...base.counts,
      openNeedsYou: NonNegativeInt.make(needsYou.filter((item) => item.status === "open").length),
    },
    needsYou,
  };
}

function useAutoGuardClock() {
  let guardNow = 10_000;
  const restore = setMergeGuardClockForTesting(() => (guardNow += 1_000));
  return { [Symbol.dispose]: restore };
}

function useManualGuardClock(initialNow = 1_000) {
  let guardNow = initialNow;
  const restore = setMergeGuardClockForTesting(() => guardNow);
  return {
    set(next: number) {
      guardNow = next;
    },
    advance(ms: number) {
      guardNow += ms;
    },
    [Symbol.dispose]: restore,
  };
}

describe("MergeApprovalNeedsYouCard (web)", () => {
  it("groups merges in createdAt order above questions, keeps closed cards in place, and sends only normal questions on Send answers", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-list");
    const threadId = ThreadId.make("thread-web-list");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const first = makeMergeItem(threadId, {
      mergeApproval: { approvalId: "appr-412", prNumber: NonNegativeInt.make(412) },
      createdAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
    });
    const second = makeMergeItem(threadId, {
      mergeApproval: {
        approvalId: "appr-415",
        prNumber: NonNegativeInt.make(415),
        prTitle: "Update docs",
      },
      createdAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
    });
    const question = createFixtureSnapshot(threadId).needsYou[0]!;
    let seq = 1;
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [second, first, question]),
      onResolveNeedsYou: () =>
        Effect.sync(() => {
          seq += 1;
          const merged: CoordinatorNeedsYouItem = {
            ...first,
            status: "resolved",
            steerStatus: "sent",
          };
          harness.publish(makeSnapshot(threadId, seq, [second, question]));
          return { item: merged, decision: createFixtureSnapshot(threadId).decisions[0]! };
        }),
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Merges (2)")).toBeVisible();
    await expect.element(screen.getByText("Questions (1)")).toBeVisible();
    const cards = [...screen.container.querySelectorAll('[data-slot="merge-approval-card"]')];
    expect(cards.map((el) => el.getAttribute("data-approval-id"))).toEqual([
      "appr-412",
      "appr-415",
    ]);

    const firstApprove = screen.getByRole("button", {
      name: "Approve and merge #412 into main, shop-app",
    });
    await userEvent.click(firstApprove);
    await vi.waitFor(() => expect(harness.resolveCalls).toHaveLength(1));
    expect(harness.resolveCalls[0]).toEqual({
      id: first.id,
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      steerThread: true,
    });

    // First card stays in slot 0 as Merged (no merge or Dismiss button), so second PR never moves up.
    await expect.element(screen.getByText("Merges (1)")).toBeVisible();
    const afterCards = [...screen.container.querySelectorAll('[data-slot="merge-approval-card"]')];
    expect(afterCards.map((el) => el.getAttribute("data-approval-id"))).toEqual([
      "appr-412",
      "appr-415",
    ]);
    expect(afterCards[0]?.textContent).toContain("Merged");
    expect(afterCards[0]?.textContent).not.toContain("Dismiss");
    expect(afterCards[0]?.querySelector('button[aria-label^="Approve and merge"]')).toBeNull();
    // Second card was never merged.
    expect(harness.resolveCalls).toHaveLength(1);

    // Submitting the normal question below never includes the remaining merge item.
    await userEvent.click(screen.getByRole("radio", { name: /Use Cloudflare Worker/ }));
    await userEvent.click(screen.getByRole("button", { name: "Send answers" }));
    await vi.waitFor(() => expect(harness.resolveCalls).toHaveLength(2));
    expect(harness.resolveCalls[1]).toEqual({
      threadId,
      steerThread: true,
      items: [
        {
          id: question.id,
          expectedRevision: 1,
          answers: [{ questionId: question.id, optionIds: ["opt-cf"] }],
        },
      ],
    });
  });

  it("handles double tap, decline wording, failure with Open Merge rules, and connection loss recovery", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-states");
    const threadId = ThreadId.make("thread-web-states");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const item = makeMergeItem(threadId);
    let seq = 1;
    let mode: "defer" | "conflict" | "disconnect" | "decline" = "defer";
    let gate = Promise.withResolvers<void>();

    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [item]),
      onResolveNeedsYou: () => {
        if (mode === "defer") {
          return Effect.promise(() => gate.promise).pipe(
            Effect.andThen(
              Effect.fail(
                new CoordinatorQueueConflictError({
                  entity: "needs_you",
                  id: item.id,
                  reason: "Pause main merges is on.",
                }),
              ),
            ),
          );
        }
        if (mode === "disconnect") {
          return Effect.interrupt;
        }
        return Effect.promise(() => gate.promise).pipe(
          Effect.as({
            item: { ...item, status: "dismissed" as const, steerStatus: "sent" as const },
            decision: createFixtureSnapshot(threadId).decisions[0]!,
          }),
        );
      },
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    using navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);

    // Double click sends one call and disables both buttons while running.
    const approveBtn = screen.getByRole("button", {
      name: "Approve and merge #412 into main, shop-app",
    });
    const declineBtn = screen.getByRole("button", {
      name: "Decline #412 into main, shop-app",
    });
    const domApprove = approveBtn.element() as HTMLButtonElement;
    domApprove.click();
    domApprove.click();
    await expect.element(screen.getByRole("button", { name: /Merging #412/ })).toBeDisabled();
    await expect.element(declineBtn).toBeDisabled();
    expect(harness.resolveCalls).toHaveLength(1);

    // Release conflict before snapshot: shows cause and Try again, but NO Open Merge rules yet.
    gate.resolve();
    await expect.element(screen.getByText("Not merged: Pause main merges is on.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Try again/ })).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Open computer settings" }))
      .not.toBeInTheDocument();

    // Snapshot arrives with lastErrorCode -> Open Merge rules appears and navigates to settings.
    seq += 1;
    const pausedItem = makeMergeItem(threadId, {
      updatedAt: IsoDateTime.make("2026-12-24T08:05:00.000Z"),
      mergeApproval: {
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    harness.publish(makeSnapshot(threadId, seq, [pausedItem]));
    const rulesBtn = screen.getByRole("button", { name: "Open computer settings" });
    await expect.element(rulesBtn).toBeVisible();
    await userEvent.click(rulesBtn);
    expect(navigateSpy).toHaveBeenCalledWith({
      to: "/settings/threads",
      hash: "governance",
      search: { machine: envId },
    });

    // Connection lost holds both buttons off until a fresh snapshot arrives.
    mode = "disconnect";
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    await expect
      .element(screen.getByText("Connection lost. Deva Code checks the result."))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Try again/ })).toBeDisabled();
    await expect.element(declineBtn).toBeDisabled();

    seq += 1;
    harness.publish(makeSnapshot(threadId, seq, [item]));
    await expect
      .element(screen.getByText("Connection lost. Deva Code checks the result."))
      .not.toBeInTheDocument();

    // Decline shows Declining... and never labels the merge button as Merging...
    mode = "decline";
    gate = Promise.withResolvers<void>();
    await userEvent.click(screen.getByRole("button", { name: "Decline #412 into main, shop-app" }));
    await expect.element(screen.getByRole("button", { name: /Declining #412/ })).toBeDisabled();
    const mergeAfterDecline = screen.getByRole("button", {
      name: "Approve and merge #412 into main, shop-app",
    });
    await expect.element(mergeAfterDecline).toBeDisabled();
    expect(mergeAfterDecline.element().textContent).toBe("Approve and merge");
    gate.resolve();
  });

  it("disables both the list card and chat card when one is tapped, and shows toast + refused notice in chat", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-shared");
    const threadId = ThreadId.make("thread-web-shared");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const item = makeMergeItem(threadId);
    let seq = 1;
    const gate = Promise.withResolvers<void>();

    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [item]),
      onResolveNeedsYou: () =>
        Effect.promise(() => gate.promise).pipe(
          Effect.andThen(
            Effect.sync(() => {
              seq += 1;
              harness.publish(makeSnapshot(threadId, seq, []));
            }),
          ),
          Effect.andThen(
            Effect.fail(
              new CoordinatorQueueConflictError({
                entity: "needs_you",
                id: item.id,
                reason: "This pull request has new commits (head is now 9999999).",
              }),
            ),
          ),
        ),
    });

    const governance = {
      listApprovals: { run: vi.fn(), permissionAtom: () => Atom.make(false) },
      decideApproval: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      executeMerge: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["governance"]>;
    const constitution = {
      get: { run: vi.fn() },
      update: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["constitution"]>;

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <ToastProvider>
            <CoordinatorQueuesPanel threadRef={threadRef} />
            <GovernancePendingMergeCard
              environmentId={envId}
              threadId={threadId}
              threadRole="orch"
              governance={governance}
              constitution={constitution}
            />
          </ToastProvider>
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    const approveButtons = [...screen.container.querySelectorAll("button")].filter((btn) =>
      btn.getAttribute("aria-label")?.startsWith("Approve and merge #412"),
    );
    expect(approveButtons).toHaveLength(2);
    await userEvent.click(approveButtons[1]!);

    await vi.waitFor(() => {
      const merging = [...screen.container.querySelectorAll("button")].filter(
        (btn) => btn.textContent?.includes("Merging...") && btn.disabled,
      );
      expect(merging).toHaveLength(2);
    });

    // Server refuses because head moved and drops the item: chat card keeps the cause with Dismiss.
    gate.resolve();
    await expect
      .element(
        screen
          .getByText("Not merged: This pull request has new commits (head is now 9999999).")
          .first(),
      )
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Dismiss" })).toBeVisible();
  });

  it("turns off each surface of a merge card until new data arrives on the new connection", async () => {
    const envId = EnvironmentId.make("env-web-lost");
    const threadId = ThreadId.make("thread-web-lost");
    const item = makeMergeItem(threadId, {
      mergeApproval: {
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      listed: true,
      snapshot: makeSnapshot(threadId, 1, [item]),
    });
    harness.registry.set(awayCardAtom, { environmentId: envId, threadId, needsYouId: item.id });
    const governance = {
      listApprovals: { run: vi.fn(), permissionAtom: () => Atom.make(false) },
      decideApproval: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      executeMerge: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["governance"]>;
    const constitution = {
      get: { run: vi.fn() },
      update: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["constitution"]>;

    await using _screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <ToastProvider>
            <CoordinatorQueuesPanel />
            <CoordinatorQueuesPanel threadRef={{ environmentId: envId, threadId }} />
            <GovernancePendingMergeCard
              environmentId={envId}
              threadId={threadId}
              threadRole="orch"
              governance={governance}
              constitution={constitution}
            />
            <AwayNotificationsHost />
          </ToastProvider>
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    // The dialog makes the page behind it inert, so this reads the elements and not the roles.
    const expectCards = async (offline: boolean) => {
      await vi.waitFor(() => {
        for (const name of ["Try again to merge", "Decline"]) {
          const buttons = [
            ...document.querySelectorAll<HTMLButtonElement>(`button[aria-label^="${name} #412"]`),
          ];
          expect(buttons.map((button) => button.disabled)).toEqual(Array(4).fill(offline));
        }
        const texts = [...document.querySelectorAll('[role="status"]')].filter(
          (status) => status.textContent === "Not connected",
        );
        expect(texts).toHaveLength(offline ? 4 : 0);
      });
    };
    await expectCards(false);
    harness.setConnected(false);
    await expectCards(true);
    harness.setConnected(true, Number.MAX_SAFE_INTEGER);
    await expectCards(true);
    harness.setConnected(true);
    await expectCards(false);
  });

  it("shows the server conflict reason in QuestionForm for fallback merge items without mergeApproval", async () => {
    const envId = EnvironmentId.make("env-web-fallback");
    const threadId = ThreadId.make("thread-web-fallback");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const incomplete = makeMergeItem(threadId, { omitMergeApproval: true });
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, 1, [incomplete]),
      conflictOnce: true,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <QuestionForm threadRef={threadRef} items={openThreadQuestions([incomplete], threadId)} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await userEvent.click(screen.getByRole("radio", { name: "Approve once" }));
    await userEvent.click(screen.getByRole("button", { name: "Send answers" }));
    await expect.element(screen.getByText("Revision changed")).toBeVisible();
    await expect
      .element(screen.getByText("Questions changed. Review your answers and try again."))
      .not.toBeInTheDocument();
  });

  it("gates actions when read-only and opens the merge card from AwayCardDialog", async () => {
    const envId = EnvironmentId.make("env-web-readonly-alert");
    const threadId = ThreadId.make("thread-web-readonly-alert");
    const item = makeMergeItem(threadId);
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: false,
      snapshot: makeSnapshot(threadId, 1, [item]),
    });
    harness.registry.set(awayCardAtom, {
      environmentId: envId,
      threadId,
      needsYouId: item.id,
    });

    await using _screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <AwayNotificationsHost />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(page.getByText("Merge #412 into main, shop-app")).toBeVisible();
    await expect
      .element(page.getByText("This connection is read-only. You cannot decide this merge here."))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Approve and merge #412 into main, shop-app" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Decline #412 into main, shop-app" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Open PR #412, shop-app" }))
      .toBeEnabled();
  });

  it("keeps the refusal cause when error arrives before the closing snapshot, in both list and chat", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-error-first");
    const threadId = ThreadId.make("thread-web-error-first");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const item = makeMergeItem(threadId);
    let seq = 1;

    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [item]),
      onResolveNeedsYou: () =>
        Effect.fail(
          new CoordinatorQueueConflictError({
            entity: "needs_you",
            id: item.id,
            reason: "This pull request has new commits (head is now 8888888).",
          }),
        ),
    });

    const governance = {
      listApprovals: { run: vi.fn(), permissionAtom: () => Atom.make(false) },
      decideApproval: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      executeMerge: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["governance"]>;
    const constitution = {
      get: { run: vi.fn() },
      update: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["constitution"]>;

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <ToastProvider>
            <CoordinatorQueuesPanel threadRef={threadRef} />
            <GovernancePendingMergeCard
              environmentId={envId}
              threadId={threadId}
              threadRole="orch"
              governance={governance}
              constitution={constitution}
            />
          </ToastProvider>
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    const approveButtons = [...screen.container.querySelectorAll("button")].filter((btn) =>
      btn.getAttribute("aria-label")?.startsWith("Approve and merge #412"),
    );
    expect(approveButtons).toHaveLength(2);
    // Error returns BEFORE the closing snapshot arrives.
    await userEvent.click(approveButtons[0]!);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain(
        "Not merged: This pull request has new commits (head is now 8888888).",
      );
    });

    // Now the closing snapshot removes the item: BOTH list card and chat card keep the cause.
    seq += 1;
    harness.publish(makeSnapshot(threadId, seq, []));
    await vi.waitFor(() => {
      const alerts = [...screen.container.querySelectorAll('[role="alert"]')].filter((el) =>
        el.textContent?.includes(
          "Not merged: This pull request has new commits (head is now 8888888).",
        ),
      );
      expect(alerts).toHaveLength(2);
    });
    await expect.element(screen.getByRole("button", { name: "Dismiss" })).toBeVisible();
  });

  it("reads the resolved note after a lost connection when the server finished the merge", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-lost-merged");
    const threadId = ThreadId.make("thread-web-lost-merged");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const item = makeMergeItem(threadId);
    const mergedItem: CoordinatorNeedsYouItem = {
      ...item,
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: "Merged at abc1234.",
    };
    let seq = 1;
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [item]),
      resolvedSnapshot: makeSnapshot(threadId, seq, [item]),
      onResolveNeedsYou: () => Effect.interrupt,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Approve and merge #412 into main, shop-app" }),
    );
    await expect
      .element(screen.getByText("Connection lost. Deva Code checks the result."))
      .toBeVisible();

    // Server finished merging while disconnected; reconnect sends empty open snapshot and resolved snapshot with note.
    seq += 1;
    harness.publishResolved(makeSnapshot(threadId, seq, [mergedItem]));
    harness.publish(makeSnapshot(threadId, seq, []));

    await expect.element(screen.getByText("Merged at abc1234.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Approve and merge #412 into main, shop-app" }))
      .not.toBeInTheDocument();
  });

  it("keeps the second card top position fixed before, during, and after merge so a late click at the same screen point sends nothing", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-height-floor");
    const threadId = ThreadId.make("thread-web-height-floor");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const first = makeMergeItem(threadId, {
      createdAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
      mergeApproval: { approvalId: "appr-first", prNumber: NonNegativeInt.make(412) },
    });
    const second = makeMergeItem(threadId, {
      createdAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
      mergeApproval: { approvalId: "appr-second", prNumber: NonNegativeInt.make(415) },
    });
    const gate = Promise.withResolvers<void>();
    let seq = 1;

    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [first, second]),
      onResolveNeedsYou: () =>
        Effect.promise(() => gate.promise).pipe(
          Effect.map(() => {
            seq += 1;
            const merged = { ...first, status: "resolved" as const, steerStatus: "sent" as const };
            harness.publish(makeSnapshot(threadId, seq, [second]));
            return { item: merged, decision: createFixtureSnapshot(threadId).decisions[0]! };
          }),
        ),
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    const card1 = screen.container.querySelector(
      '[data-slot="merge-approval-card"][data-approval-id="appr-first"]',
    ) as HTMLElement;
    const card2 = screen.container.querySelector(
      '[data-slot="merge-approval-card"][data-approval-id="appr-second"]',
    ) as HTMLElement;
    expect(card1).not.toBeNull();
    expect(card2).not.toBeNull();

    const firstApprove = screen.getByRole("button", {
      name: "Approve and merge #412 into main, shop-app",
    });
    const btnRect = (firstApprove.element() as HTMLElement).getBoundingClientRect();
    const clickX = btnRect.left + btnRect.width / 2;
    const clickY = btnRect.top + btnRect.height / 2;
    const topBefore = Math.round(card2.getBoundingClientRect().top);

    await userEvent.click(firstApprove);
    await expect.element(screen.getByRole("button", { name: /Merging #412/ })).toBeDisabled();
    const topWhileRunning = Math.round(card2.getBoundingClientRect().top);
    expect(topWhileRunning).toBe(topBefore);

    gate.resolve();
    await expect.element(screen.getByText("Merged")).toBeVisible();
    const topAfterResult = Math.round(card2.getBoundingClientRect().top);
    expect(topAfterResult).toBe(topBefore);

    // Late click at the exact coordinates where card 1's button used to be hits card 1, never card 2.
    const hitTarget = document.elementFromPoint(clickX, clickY) as HTMLElement | null;
    expect(hitTarget).not.toBeNull();
    expect(card1.contains(hitTarget)).toBe(true);
    expect(card2.contains(hitTarget)).toBe(false);
    hitTarget?.click();
    expect(harness.resolveCalls).toHaveLength(1);
  });

  it("updates digest merge cards from live thread snapshots and stacks 48px touch buttons on a narrow phone viewport", async () => {
    const envId = EnvironmentId.make("env-web-digest-narrow");
    const threadId = ThreadId.make("thread-web-digest-narrow");
    const openItem = makeMergeItem(threadId);
    const resolvedItem: CoordinatorNeedsYouItem = {
      ...openItem,
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: "Merged at def5678.",
    };
    const digest: AwayDigest = {
      digestId: "digest-1",
      windowStart: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
      windowEnd: IsoDateTime.make("2026-12-24T10:00:00.000Z"),
      groups: [
        {
          key: "group-1",
          name: "Shop",
          needsYou: [openItem],
          decisions: [],
          readyForReview: [],
          blockedOrFailed: [],
        },
      ],
      truncated: { needsYou: 0, decisions: 0, readyForReview: 0, blockedOrFailed: 0 },
    };

    let seq = 1;
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [openItem]),
      resolvedSnapshot: makeSnapshot(threadId, seq, [openItem]),
    });

    await page.viewport(390, 844);
    try {
      await using _screen = await render(
        <RegistryContext value={harness.registry}>
          <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
            <AwayDigestDialog environmentId={envId} digest={digest} runtime={harness.away} />
          </CoordinatorQueuesRuntimeContext>
        </RegistryContext>,
      );

      const approveBtn = page.getByRole("button", {
        name: "Approve and merge #412 into main, shop-app",
      });
      const declineBtn = page.getByRole("button", {
        name: "Decline #412 into main, shop-app",
      });
      await expect.element(approveBtn).toBeVisible();
      await expect.element(declineBtn).toBeVisible();

      const approveRect = (approveBtn.element() as HTMLElement).getBoundingClientRect();
      const declineRect = (declineBtn.element() as HTMLElement).getBoundingClientRect();
      expect(approveRect.height).toBeGreaterThanOrEqual(48);
      expect(declineRect.height).toBeGreaterThanOrEqual(48);
      expect(declineRect.top).toBeGreaterThanOrEqual(approveRect.bottom + 16);

      harness.setConnected(false);
      await expect.element(page.getByText("Not connected", { exact: true })).toBeVisible();
      await expect.element(approveBtn).toBeDisabled();
      await expect.element(declineBtn).toBeDisabled();
      harness.setConnected(true);
      await expect.element(approveBtn).toBeEnabled();

      // Live snapshot closes the approval while the digest is open -> digest card updates and removes buttons.
      seq += 1;
      harness.publishResolved(makeSnapshot(threadId, seq, [resolvedItem]));
      await expect.element(page.getByText("Merged at def5678.")).toBeVisible();
      await expect.element(approveBtn).not.toBeInTheDocument();
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it("preserves refusals and connection-lost locks when Show resolved is on, and re-measures closed height when width grows", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-resolved-and-width");
    const threadId = ThreadId.make("thread-web-resolved-and-width");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const item = makeMergeItem(threadId, {
      mergeApproval: { approvalId: "appr-res-width", prNumber: NonNegativeInt.make(425) },
    });
    let mode: "disconnect" | "conflict" = "disconnect";
    let seq = 1;
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [item]),
      resolvedSnapshot: makeSnapshot(threadId, seq, [item]),
      onResolveNeedsYou: () =>
        mode === "disconnect"
          ? Effect.interrupt
          : Effect.fail(
              new CoordinatorQueueConflictError({
                entity: "needs_you",
                id: item.id,
                reason: "Pull request was closed before merge.",
              }),
            ),
    });

    await page.viewport(390, 844);
    try {
      await using screen = await render(
        <RegistryContext value={harness.registry}>
          <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
            <CoordinatorQueuesPanel threadRef={threadRef} />
          </CoordinatorQueuesRuntimeContext>
        </RegistryContext>,
      );

      // Turn on Show resolved so the list holds an includeResolved snapshot object.
      await userEvent.click(screen.getByRole("button", { name: "Show resolved" }));
      await expect.element(screen.getByRole("button", { name: "Hide resolved" })).toBeVisible();

      const card = screen.container.querySelector(
        '[data-slot="merge-approval-card"][data-approval-id="appr-res-width"]',
      ) as HTMLElement;
      const narrowOpenHeight = Math.round(card.getBoundingClientRect().height);

      // A1 part 1: connection loss with Show resolved on must stay locked until a new snapshot arrives.
      await userEvent.click(
        screen.getByRole("button", { name: "Approve and merge #425 into main, shop-app" }),
      );
      await expect
        .element(screen.getByText("Connection lost. Deva Code checks the result."))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Approve and merge #425 into main, shop-app" }))
        .toBeDisabled();

      // Reconnect delivers a new snapshot object -> releases lock.
      seq += 1;
      harness.publishResolved(makeSnapshot(threadId, seq, [item]));
      await expect
        .element(screen.getByRole("button", { name: "Approve and merge #425 into main, shop-app" }))
        .toBeEnabled();

      // A1 part 2: refusal error before closing snapshot with Show resolved on keeps the cause.
      mode = "conflict";
      await userEvent.click(
        screen.getByRole("button", { name: "Approve and merge #425 into main, shop-app" }),
      );
      await expect
        .element(screen.getByText("Not merged: Pull request was closed before merge."))
        .toBeVisible();

      seq += 1;
      const dismissed: CoordinatorNeedsYouItem = { ...item, status: "dismissed" };
      harness.publishResolved(makeSnapshot(threadId, seq, [dismissed]));
      await expect
        .element(screen.getByText("Not merged: Pull request was closed before merge."))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Approve and merge #425 into main, shop-app" }))
        .not.toBeInTheDocument();

      // Closed card keeps at least narrowOpenHeight while width stays 390px.
      const narrowClosedHeight = Math.round(card.getBoundingClientRect().height);
      expect(narrowClosedHeight).toBeGreaterThanOrEqual(narrowOpenHeight);

      // A2: widening the viewport drops the old narrow height floor so the closed card takes its natural height.
      await page.viewport(1000, 844);
      await vi.waitFor(() => {
        const wideClosedHeight = Math.round(card.getBoundingClientRect().height);
        expect(wideClosedHeight).toBeLessThan(narrowClosedHeight - 40);
      });
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it("returns an open card to its natural height when its cause clears at the same width, and aligns the merge icon to the first line", async () => {
    const envId = EnvironmentId.make("env-web-natural-height");
    const threadId = ThreadId.make("thread-web-natural-height");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const withCause = makeMergeItem(threadId, {
      mergeApproval: {
        approvalId: "appr-shrink",
        prNumber: NonNegativeInt.make(426),
        repository:
          "international-logistics-platform/autonomous-fleet-dispatch-supervisor-monorepo",
        baseRef: "release/2026-q4-mainline-hardening",
        lastError:
          "Pause main merges is on. Turn off Pause main merges under Merge rules before trying this merge again.",
        lastErrorCode: "main_merges_paused",
      },
    });
    const cleared = makeMergeItem(threadId, {
      updatedAt: IsoDateTime.make("2026-12-24T10:05:00.000Z"),
      mergeApproval: {
        approvalId: "appr-shrink",
        prNumber: NonNegativeInt.make(426),
        repository:
          "international-logistics-platform/autonomous-fleet-dispatch-supervisor-monorepo",
        baseRef: "release/2026-q4-mainline-hardening",
        lastError: null,
        lastErrorCode: null,
      },
    });
    let seq = 1;
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [withCause]),
    });

    await page.viewport(390, 844);
    try {
      await using screen = await render(
        <RegistryContext value={harness.registry}>
          <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
            <CoordinatorQueuesPanel threadRef={threadRef} />
          </CoordinatorQueuesRuntimeContext>
        </RegistryContext>,
      );

      await expect
        .element(screen.getByRole("button", { name: "Open computer settings" }))
        .toBeVisible();
      const card = screen.container.querySelector(
        '[data-slot="merge-approval-card"][data-approval-id="appr-shrink"]',
      ) as HTMLElement;
      expect(card.style.minHeight).toBe("");
      const tallerHeight = Math.round(card.getBoundingClientRect().height);

      // Merge icon sits near the first line of a multi-line heading, not its vertical middle.
      const heading = card.querySelector("h3") as HTMLElement;
      const icon = heading.previousElementSibling as HTMLElement;
      const headingRect = heading.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      expect(headingRect.height).toBeGreaterThan(36);
      expect(iconRect.top - headingRect.top).toBeLessThan(10);

      // Clear the cause at the same 390px width: open idle card drops back to its natural height.
      seq += 1;
      harness.publish(makeSnapshot(threadId, seq, [cleared]));
      await expect
        .element(screen.getByRole("button", { name: "Open computer settings" }))
        .not.toBeInTheDocument();
      await vi.waitFor(() => {
        expect(card.style.minHeight).toBe("");
        const shorterHeight = Math.round(card.getBoundingClientRect().height);
        expect(shorterHeight).toBeLessThan(tallerHeight - 40);
      });
    } finally {
      await page.viewport(1280, 720);
    }
  });

  it("blocks taps for 500 ms when a new merge arrives above a question or a card grows, and allows a tap after 500 ms (F2)", async () => {
    using clock = useManualGuardClock(1_000);
    const envId = EnvironmentId.make("env-web-guard");
    const threadId = ThreadId.make("thread-web-guard");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const question = createFixtureSnapshot(threadId).needsYou[0]!;
    const arriving = makeMergeItem(threadId, {
      mergeApproval: { approvalId: "appr-guard", prNumber: NonNegativeInt.make(431) },
    });
    const grown = makeMergeItem(threadId, {
      updatedAt: IsoDateTime.make("2026-12-24T08:05:00.000Z"),
      mergeApproval: {
        approvalId: "appr-guard",
        prNumber: NonNegativeInt.make(431),
        lastError: "Pause main merges is on. Turn off Pause main merges under Merge rules.",
        lastErrorCode: "main_merges_paused",
      },
    });
    let seq = 1;
    let shouldFailFirst = true;
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [question]),
      onResolveNeedsYou: () =>
        shouldFailFirst
          ? Effect.sync(() => {
              shouldFailFirst = false;
              seq += 1;
              harness.publish(makeSnapshot(threadId, seq, [grown, question]));
            }).pipe(
              Effect.flatMap(() =>
                Effect.fail(
                  new CoordinatorQueueConflictError({
                    entity: "needs_you",
                    id: arriving.id,
                    reason: "Pause main merges is on.",
                  }),
                ),
              ),
            )
          : Effect.succeed({
              item: { ...grown, status: "resolved", steerStatus: "sent" },
              decision: createFixtureSnapshot(threadId).decisions[0]!,
            }),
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
    clock.set(2_000);

    // A new merge arrives above the question: button looks enabled, but presses inside 500 ms do nothing.
    seq += 1;
    harness.publish(makeSnapshot(threadId, seq, [arriving, question]));
    const approveBtn = screen.getByRole("button", {
      name: "Approve and merge #431 into main, shop-app",
    });
    await expect.element(approveBtn).toBeEnabled();

    // Press starts at 200 ms and ends at 700 ms -> ignored.
    clock.set(2_200);
    const approveEl = approveBtn.element() as HTMLButtonElement;
    approveEl.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    clock.set(2_700);
    approveEl.click();
    expect(harness.resolveCalls).toHaveLength(0);

    // Fresh tap after 500 ms runs and triggers a cause that makes the card grow taller.
    await userEvent.click(approveBtn);
    await expect
      .element(screen.getByRole("button", { name: "Open computer settings" }))
      .toBeVisible();
    expect(harness.resolveCalls).toHaveLength(1);

    // Card grew taller: Try again ignores an immediate tap inside 500 ms, then runs after 500 ms.
    const tryAgainBtn = screen.getByRole("button", {
      name: "Try again to merge #431 into main, shop-app",
    });
    await expect.element(tryAgainBtn).toBeEnabled();
    clock.advance(200);
    await userEvent.click(tryAgainBtn);
    expect(harness.resolveCalls).toHaveLength(1);

    clock.advance(400);
    await userEvent.click(tryAgainBtn);
    await vi.waitFor(() => {
      expect(harness.resolveCalls).toHaveLength(2);
    });
    // F4: reply returned BEFORE push removed the item -> card immediately shows Merged without flashing Approve and merge.
    await expect.element(screen.getByText("Merged")).toBeVisible();
    await expect.element(screen.getByText("Merges (0)")).toBeVisible();
  });

  it("handles push before reply followed by merge on another device with Show resolved on (F1)", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-f1");
    const threadId = ThreadId.make("thread-web-f1");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const openItem = makeMergeItem(threadId, {
      updatedAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
      mergeApproval: { approvalId: "appr-f1", prNumber: NonNegativeInt.make(432) },
    });
    const pausedItem = makeMergeItem(threadId, {
      updatedAt: IsoDateTime.make("2026-12-24T08:01:00.000Z"),
      mergeApproval: {
        approvalId: "appr-f1",
        prNumber: NonNegativeInt.make(432),
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    const mergedElsewhere: CoordinatorNeedsYouItem = {
      ...pausedItem,
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: "Merged at abc1234.",
      updatedAt: IsoDateTime.make("2026-12-24T08:02:00.000Z"),
    };
    let seq = 10;
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      snapshot: makeSnapshot(threadId, seq, [openItem]),
      resolvedSnapshot: makeSnapshot(threadId, seq, [openItem]),
      onResolveNeedsYou: () =>
        Effect.sync(() => started.resolve()).pipe(
          Effect.flatMap(() => Effect.promise(() => gate.promise)),
          Effect.flatMap(() =>
            Effect.fail(
              new CoordinatorQueueConflictError({
                entity: "needs_you",
                id: openItem.id,
                reason: "Pause main merges is on.",
              }),
            ),
          ),
        ),
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Show resolved" }));
    await expect.element(screen.getByRole("button", { name: "Hide resolved" })).toBeVisible();

    // Tap starts, server pushes pausedItem (newer updatedAt) BEFORE reply arrives.
    await userEvent.click(
      screen.getByRole("button", { name: "Approve and merge #432 into main, shop-app" }),
    );
    await started.promise;
    seq += 1;
    harness.publish(makeSnapshot(threadId, seq, [pausedItem]));
    harness.publishResolved(makeSnapshot(threadId, seq, [pausedItem]));
    gate.resolve();
    await expect
      .element(screen.getByRole("button", { name: "Open computer settings" }))
      .toBeVisible();

    // Later merged on another device: card shows the server note, NEVER "Not merged".
    seq += 1;
    harness.publish(makeSnapshot(threadId, seq, []));
    harness.publishResolved(makeSnapshot(threadId, seq, [mergedElsewhere]));
    await expect.element(screen.getByText("Merged at abc1234.")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Not merged: Pause main merges is on.");
  });

  it("waits for the first queue snapshot before showing legacy cards, hides chat card on fast reply, and retries only executeMerge on older servers (F3, F4, F5)", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-legacy");
    const threadId = ThreadId.make("thread-web-legacy");
    const legacyApproval: GovernanceMergeApproval = {
      id: "legacy-web-retry",
      threadId,
      prUrl: "https://github.com/acme/shop-app/pull/88",
      headSha: "1234567890abcdef",
      baseRef: "main",
      cappingOwnerThreadIds: [],
      ownerDecisions: {},
      status: "pending",
      decidedByActor: null,
      decisionNote: null,
      createdAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
      decidedAt: null,
      mainRequest: {
        prNumber: NonNegativeInt.make(88),
        prTitle: "Legacy web retry PR",
        changedLines: NonNegativeInt.make(20),
        reasons: ["Human only."],
      },
    };
    const staleApproved: GovernanceMergeApproval = {
      ...legacyApproval,
      id: "legacy-old-approved",
      prUrl: "https://github.com/acme/shop-app/pull/89",
      status: "approved",
      mainRequest: {
        prNumber: NonNegativeInt.make(89),
        prTitle: "Old merged PR",
        changedLines: NonNegativeInt.make(10),
        reasons: ["Human only."],
      },
    };
    let serverApproval: GovernanceMergeApproval = legacyApproval;
    let failFirstMerge = true;
    const listInputs: Array<unknown> = [];
    const decideCalls: Array<unknown> = [];
    const mergeCalls: Array<unknown> = [];

    const snapAtom = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
      AsyncResult.initial(),
    ).pipe(Atom.keepAlive);
    const resolveNeedsYouCalls: Array<unknown> = [];
    const fakeQueues = {
      globalSnapshotAtom: () => snapAtom,
      threadSnapshotAtom: () => snapAtom,
      resolveNeedsYou: {
        permissionAtom: () => Atom.make(true),
        run: (_reg: unknown, payload: unknown) => {
          resolveNeedsYouCalls.push(payload);
          return Effect.succeed({
            item: {
              ...makeMergeItem(threadId, {
                mergeApproval: { approvalId: "appr-chat-f4", prNumber: NonNegativeInt.make(441) },
              }),
              status: "resolved" as const,
              steerStatus: "sent" as const,
            },
            decision: createFixtureSnapshot(threadId).decisions[0]!,
          });
        },
      },
    } as unknown as Parameters<typeof GovernancePendingMergeCard>[0]["queues"];

    const fakeGovernance = {
      listApprovals: {
        permissionAtom: () => Atom.make(true),
        run: (_reg: unknown, payload: { readonly input: unknown }) => {
          listInputs.push(payload.input);
          const pendingList = serverApproval.status === "pending" ? [serverApproval] : [];
          // Include an old approved entry even in the response to prove it never shows a card.
          return Effect.succeed({ approvals: [...pendingList, staleApproved] });
        },
      },
      decideApproval: {
        permissionAtom: () => Atom.make(true),
        run: (_reg: unknown, input: unknown) => {
          decideCalls.push(input);
          serverApproval = { ...serverApproval, status: "approved" };
          return Effect.succeed({ approval: serverApproval });
        },
      },
      executeMerge: {
        permissionAtom: () => Atom.make(true),
        run: (_reg: unknown, input: unknown) => {
          mergeCalls.push(input);
          if (failFirstMerge) {
            failFirstMerge = false;
            return Effect.fail(
              new GovernanceMergeDeniedError({
                threadId,
                prUrl: legacyApproval.prUrl,
                reasons: ["GitHub timeout."],
              }),
            );
          }
          serverApproval = { ...serverApproval, status: "expired" };
          return Effect.succeed({ merged: true, mergeCommitSha: "9999999" });
        },
      },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["governance"]>;

    const fakeConstitution = {
      get: { run: () => Effect.succeed({ constitution: null }) },
      update: { permissionAtom: () => Atom.make(true), run: () => Effect.void },
      cachedAtom: () => Atom.make(null),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["constitution"]>;

    using harness = createPanelTestHarness({ environmentId: envId, threadId });
    const runtimeWithFakeQueues = {
      ...harness.runtimeValue,
      environment: fakeQueues as typeof harness.runtimeValue.environment,
    };
    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={runtimeWithFakeQueues}>
          <ToastProvider timeout={0}>
            <GovernancePendingMergeCard
              environmentId={envId}
              threadId={threadId}
              threadRole="owner"
              governance={fakeGovernance}
              constitution={fakeConstitution}
            />
          </ToastProvider>
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    // F3: While first queue snapshot is still AsyncResult.initial, legacy card stays hidden.
    expect(screen.container.textContent).not.toContain("Merge #88 into main, shop-app");

    // First empty snapshot arrives -> older server legacy card now shows, but stale approved never shows.
    harness.registry.set(snapAtom, AsyncResult.success(makeSnapshot(threadId, 1, [])));
    await expect.element(screen.getByText("Merge #88 into main, shop-app")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Merge #89 into main, shop-app");
    expect(listInputs[0]).toEqual({ threadId, status: "pending" });

    // F5: First tap runs decideApproval (succeeds) and executeMerge (fails), then reloads pending list; remembered approved card stays with Try again.
    await userEvent.click(
      screen.getByRole("button", { name: "Approve and merge #88 into main, shop-app" }),
    );
    await expect.element(screen.getByText(/GitHub timeout\./)).toBeVisible();
    expect(decideCalls).toHaveLength(1);
    expect(mergeCalls).toHaveLength(1);
    expect(listInputs.every((input) => (input as { status?: string }).status === "pending")).toBe(
      true,
    );

    // Retry tap sends ONLY executeMerge, never decideApproval again, and removes the card on success.
    await userEvent.click(
      screen.getByRole("button", { name: "Try again to merge #88 into main, shop-app" }),
    );
    await expect.element(screen.getByText("Merge #88 into main, shop-app")).not.toBeInTheDocument();
    expect(decideCalls).toHaveLength(1);
    expect(mergeCalls).toHaveLength(2);

    // F4 + stale approved on a new server: reply arrives before snapshot push -> chat card disappears immediately and stale approved stays hidden.
    const queueItem = makeMergeItem(threadId, {
      mergeApproval: { approvalId: "appr-chat-f4", prNumber: NonNegativeInt.make(441) },
    });
    harness.registry.set(snapAtom, AsyncResult.success(makeSnapshot(threadId, 2, [queueItem])));
    await expect.element(screen.getByText("Merge #441 into main, shop-app")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Merge #89 into main, shop-app");
    await userEvent.click(
      screen.getByRole("button", { name: "Approve and merge #441 into main, shop-app" }),
    );
    await expect
      .element(screen.getByText("Merge #441 into main, shop-app"))
      .not.toBeInTheDocument();
    expect(resolveNeedsYouCalls).toHaveLength(1);
  });

  it("checks includeResolved in chat on a closed refusal so a PR merged on another device never shows Not merged (R2-2)", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-chat-r2-2");
    const threadId = ThreadId.make("thread-web-chat-r2-2");
    const openItem = makeMergeItem(threadId, {
      mergeApproval: { approvalId: "appr-chat-r2-2", prNumber: NonNegativeInt.make(455) },
    });
    const mergedElsewhere: CoordinatorNeedsYouItem = {
      ...openItem,
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: "Merged at abc1234.",
      updatedAt: IsoDateTime.make("2026-12-24T10:05:00.000Z"),
    };
    const openSnapAtom = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
      AsyncResult.success(makeSnapshot(threadId, 1, [openItem])),
    ).pipe(Atom.keepAlive);
    const resolvedSnapAtom = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
      AsyncResult.initial(),
    ).pipe(Atom.keepAlive);
    let requestedIncludeResolved = false;

    const fakeQueues = {
      globalSnapshotAtom: () => openSnapAtom,
      threadSnapshotAtom: (
        _env: EnvironmentId,
        _tid: ThreadId,
        options?: { readonly includeResolved?: boolean },
      ) => {
        if (options?.includeResolved) {
          requestedIncludeResolved = true;
          return resolvedSnapAtom;
        }
        return openSnapAtom;
      },
      resolveNeedsYou: {
        permissionAtom: () => Atom.make(true),
        run: () =>
          Effect.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: openItem.id,
              reason: "already resolved",
            }),
          ),
      },
    } as unknown as Parameters<typeof GovernancePendingMergeCard>[0]["queues"];

    const fakeGovernance = {
      listApprovals: {
        permissionAtom: () => Atom.make(false),
        run: () => Effect.succeed({ approvals: [] }),
      },
      decideApproval: { permissionAtom: () => Atom.make(true), run: () => Effect.void },
      executeMerge: { permissionAtom: () => Atom.make(true), run: () => Effect.void },
      approvalEvents: () => Atom.make(AsyncResult.initial()),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["governance"]>;
    const fakeConstitution = {
      get: { run: () => Effect.succeed({ constitution: null }) },
      update: { permissionAtom: () => Atom.make(true), run: () => Effect.void },
      cachedAtom: () => Atom.make(null),
    } as unknown as NonNullable<Parameters<typeof GovernancePendingMergeCard>[0]["constitution"]>;

    using harness = createPanelTestHarness({ environmentId: envId, threadId });
    const runtimeWithFakeQueues = {
      ...harness.runtimeValue,
      environment: fakeQueues as typeof harness.runtimeValue.environment,
    };
    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={runtimeWithFakeQueues}>
          <ToastProvider timeout={0}>
            <GovernancePendingMergeCard
              environmentId={envId}
              threadId={threadId}
              threadRole="orch"
              governance={fakeGovernance}
              constitution={fakeConstitution}
            />
          </ToastProvider>
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Merge #455 into main, shop-app")).toBeVisible();
    // Tap while the card is open; server refuses "already resolved", then the open snapshot removes it.
    await userEvent.click(
      screen.getByRole("button", { name: "Approve and merge #455 into main, shop-app" }),
    );
    harness.registry.set(openSnapAtom, AsyncResult.success(makeSnapshot(threadId, 2, [])));
    await vi.waitFor(() => {
      expect(requestedIncludeResolved).toBe(true);
    });

    // Resolved snapshot arrives showing PR was merged on another device -> no "Not merged: already resolved" notice.
    harness.registry.set(
      resolvedSnapAtom,
      AsyncResult.success(makeSnapshot(threadId, 2, [mergedElsewhere])),
    );
    await expect.element(screen.getByText(/Not merged:/)).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Merge #455 into main, shop-app"))
      .not.toBeInTheDocument();
  });

  it("opens Merge rules with search.machine for the card's machine when two machines are rendered", async () => {
    using _clock = useAutoGuardClock();
    const envA = EnvironmentId.make("env-web-rules-a");
    const envB = EnvironmentId.make("env-web-rules-b");
    const threadA = ThreadId.make("thread-web-rules-a");
    const threadB = ThreadId.make("thread-web-rules-b");
    const itemA = makeMergeItem(threadA, {
      mergeApproval: { approvalId: "appr-rules-a", prNumber: NonNegativeInt.make(471) },
    });
    const itemB = makeMergeItem(threadB, {
      mergeApproval: {
        approvalId: "appr-rules-b",
        prNumber: NonNegativeInt.make(472),
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    using harness = createPanelTestHarness({ environmentId: envA, threadId: threadA });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <MergeApprovalNeedsYouCard environmentId={envA} item={itemA} />
          <MergeApprovalNeedsYouCard environmentId={envB} item={itemB} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    using navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);

    await userEvent.click(screen.getByRole("button", { name: "Open computer settings" }));
    expect(navigateSpy).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/threads",
      hash: "governance",
      search: { machine: envB },
    });
  });

  it("shows View merge rules instead of Switch to Autonomous and opens that Owner's rules without writing", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-view-rules");
    const threadId = ThreadId.make("thread-web-view-rules");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    const item = makeMergeItem(threadId, {
      mergeApproval: { approvalId: "appr-view-rules", prNumber: NonNegativeInt.make(488) },
    });
    using harness = createPanelTestHarness({ environmentId: envId, threadId });
    harness.registry.set(threadConstitutionEnvironment.cachedAtom(threadRef), {
      threadId,
      threadRole: "owner",
      stakeholders: [],
      mainMergeGrant: null,
      standingAuthority: "ask-first",
      promptSnapshot: "",
      promptRevision: NonNegativeInt.make(0),
      promptSourceHash: "",
      threadDoc: "",
      revision: NonNegativeInt.make(1),
      updatedAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <MergeApprovalNeedsYouCard environmentId={envId} item={item} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    using navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);

    await expect
      .element(screen.getByRole("button", { name: "Switch to Autonomous" }))
      .not.toBeInTheDocument();
    const approveEl = screen.getByRole("button", { name: /Approve and merge/ }).element();
    const declineEl = screen.getByRole("button", { name: /Decline/ }).element();
    const viewRulesBtn = screen.getByRole("button", { name: "View merge rules" });
    const openPrEl = screen.getByRole("button", { name: /Open PR/ }).element();
    await expect.element(viewRulesBtn).toBeVisible();
    const viewRulesEl = viewRulesBtn.element();
    expect(
      approveEl.compareDocumentPosition(declineEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      declineEl.compareDocumentPosition(viewRulesEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      viewRulesEl.compareDocumentPosition(openPrEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(viewRulesBtn);

    expect(harness.resolveCalls).toHaveLength(0);
    expect(harness.registry.get(pendingThreadConstitutionOpenAtom)).toMatchObject({
      ref: { environmentId: envId, threadId },
      focusSection: "main-merges",
    });
    expect(navigateSpy).toHaveBeenCalledExactlyOnceWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId },
    });
  });

  it("hides View merge rules for unknown or Orch threads while keeping Open computer settings independent", async () => {
    using _clock = useAutoGuardClock();
    const envId = EnvironmentId.make("env-web-hide-rules");
    const threadId = ThreadId.make("thread-web-hide-rules");
    const item = makeMergeItem(threadId, {
      mergeApproval: {
        approvalId: "appr-hide-rules",
        prNumber: NonNegativeInt.make(489),
        baseRef: "main",
        reasons: ["This Owner requires approval."],
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    using harness = createPanelTestHarness({ environmentId: envId, threadId });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <MergeApprovalNeedsYouCard environmentId={envId} item={item} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect
      .element(screen.getByRole("button", { name: "View merge rules" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Open computer settings" }))
      .toBeVisible();
  });
});

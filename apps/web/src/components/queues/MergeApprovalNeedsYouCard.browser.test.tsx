import { EnvironmentRpcUnavailableError } from "@deva/client-runtime/rpc";
import { openThreadQuestions } from "@deva/client-runtime/state/coordinator-queues";
import {
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
} from "@deva/client-runtime/state/merge-approval-card";
import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouMergeApproval,
  type CoordinatorQueueSnapshot,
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
  createFixtureSnapshot,
  createPanelTestHarness,
} from "../../../test/coordinatorQueuesHarness";
import { render } from "../../../test/render";
import { GovernancePendingMergeCard } from "../chat/GovernancePendingMergeCard";
import { ToastProvider } from "../ui/toast";
import { AwayNotificationsHost } from "./AwayNotificationsHost";
import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";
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

describe("MergeApprovalNeedsYouCard (web)", () => {
  it("groups merges in createdAt order above questions, keeps closed cards in place, and sends only normal questions on Send answers", async () => {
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
          return Effect.fail(
            new EnvironmentRpcUnavailableError({
              environmentId: envId,
              method: "coordinatorQueues.resolveNeedsYou",
              reason: "socket closed",
              cause: "disconnect",
            }),
          );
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
      .element(screen.getByRole("button", { name: "Open Merge rules" }))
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
    const rulesBtn = screen.getByRole("button", { name: "Open Merge rules" });
    await expect.element(rulesBtn).toBeVisible();
    await userEvent.click(rulesBtn);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/settings/threads", hash: "governance" });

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
    } as unknown as Parameters<typeof GovernancePendingMergeCard>[0]["governance"];
    const constitution = {
      get: { run: vi.fn() },
      update: { run: vi.fn(), permissionAtom: () => Atom.make(true) },
      cachedAtom: () => Atom.make(null),
    } as unknown as Parameters<typeof GovernancePendingMergeCard>[0]["constitution"];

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
});

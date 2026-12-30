import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  CoordinatorQueueNotFoundError,
  EnvironmentId,
  GovernanceApprovalRequiredError,
  GovernanceMergeDeniedError,
  GovernanceMergeNotReadyError,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouMergeApproval,
  type CoordinatorQueueSnapshot,
  type GovernanceMergeApproval,
  type MergeBlockCauseCode,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildMergeApprovalCardModel,
  clearLegacyApprovedUnmerged,
  clearMergeApprovalOutcome,
  compareMergeApprovalOrder,
  createMergeActionTapGuard,
  dismissMergeApprovalClosedNotice,
  executeMergeApprovalCustomAction,
  executeMergeApprovalDecision,
  extractConflictReason,
  hasCompleteMergeApproval,
  isAnyMergeApprovalId,
  isCoordinatorQueueNotFoundError,
  isLegacyApprovalClosedError,
  legacyApprovedUnmergedAtom,
  MERGE_ACTION_SETTLE_MS,
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
  MERGE_RULES_BLOCK_CAUSE_CODES,
  mergeApprovalClosedNoticesAtom,
  mergeApprovalFromLegacy,
  mergeApprovalInFlightAtom,
  mergeApprovalLockKey,
  showsViewMergeRulesAction,
  mergeApprovalOutcomesAtom,
  mergeApprovalsInFlightAtom,
  nowForMergeGuard,
  openNormalThreadQuestions,
  parseMergeApprovalNeedsYouId,
  reconcileMergeCardList,
  recordLegacyApprovedUnmerged,
  recordMergeApprovalOutcome,
  releaseMergeApprovalsOnSnapshot,
  resolvedItemWinsOverRefusal,
  runMergeApprovalExclusive,
  setMergeApprovalClosedNotice,
  setMergeGuardClockForTesting,
  shortCommitSha,
  shortRepositoryName,
  showsOpenMergeRulesAction,
  splitNeedsYouListItems,
  syncMergeApprovalsWithSnapshot,
  type MergeApprovalNeedsYouItem,
} from "./mergeApprovalCard.ts";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const THREAD_1 = ThreadId.make("thread-1");

function makeMergeApproval(
  overrides: Partial<CoordinatorNeedsYouMergeApproval> = {},
): CoordinatorNeedsYouMergeApproval {
  return {
    approvalId: "appr-1",
    prUrl: "https://github.com/acme/shop-app/pull/412",
    repository: "acme/shop-app",
    prNumber: NonNegativeInt.make(412),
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
    ...overrides,
  };
}

function makeMergeItem(
  overrides: Omit<Partial<CoordinatorNeedsYouItem>, "id" | "mergeApproval"> & {
    readonly id?: string;
    readonly mergeApproval?: Partial<CoordinatorNeedsYouMergeApproval> | undefined;
    readonly omitMergeApproval?: boolean;
  } = {},
): CoordinatorNeedsYouItem {
  const approvalId = overrides.mergeApproval?.approvalId ?? "appr-1";
  const id = overrides.id ?? `merge-approval:${approvalId}`;
  return {
    id: CoordinatorNeedsYouId.make(id),
    threadId: overrides.threadId ?? THREAD_1,
    projectId: null,
    title: overrides.title ?? "Merge #412 into main, shop-app",
    summary: overrides.summary ?? "",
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
      : { mergeApproval: makeMergeApproval(overrides.mergeApproval) }),
    status: overrides.status ?? "open",
    chosenOptionId: overrides.chosenOptionId ?? null,
    humanNote: overrides.humanNote ?? null,
    steerStatus: overrides.steerStatus ?? "none",
    steerDelivery: overrides.steerDelivery ?? null,
    steerRunId: overrides.steerRunId ?? null,
    steerError: overrides.steerError ?? null,
    createdAt: overrides.createdAt ?? IsoDateTime.make("2026-12-24T10:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-12-24T10:00:00.000Z"),
    resolvedAt: overrides.resolvedAt ?? null,
  };
}

function makeQuestionItem(id: string): CoordinatorNeedsYouItem {
  return {
    id: CoordinatorNeedsYouId.make(id),
    threadId: THREAD_1,
    projectId: null,
    title: "Choose deployment target",
    summary: "Pick one option.",
    category: "architecture",
    priority: "normal",
    options: [{ id: "opt-a", label: "Option A" }],
    revision: PositiveInt.make(1),
    allowCustomAnswer: false,
    defaultTaken: null,
    visualArtifact: null,
    status: "open",
    chosenOptionId: null,
    humanNote: null,
    steerStatus: "none",
    steerDelivery: null,
    steerRunId: null,
    steerError: null,
    createdAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
    resolvedAt: null,
  };
}

function makeSnapshot(
  sequence: number,
  needsYou: ReadonlyArray<CoordinatorNeedsYouItem> = [],
): CoordinatorQueueSnapshot {
  return {
    sequence: NonNegativeInt.make(sequence),
    counts: {
      openNeedsYou: NonNegativeInt.make(needsYou.filter((item) => item.status === "open").length),
      openWaits: NonNegativeInt.make(0),
      activeDecisions: NonNegativeInt.make(0),
    },
    waits: [],
    needsYou,
    decisions: [],
  };
}

describe("mergeApprovalCard parsing and validation", () => {
  it("parses merge-approval ids and shortens repository and commit sha", () => {
    expect(parseMergeApprovalNeedsYouId("merge-approval:abc-123")).toBe("abc-123");
    expect(parseMergeApprovalNeedsYouId("merge-approval:   ")).toBeNull();
    expect(parseMergeApprovalNeedsYouId("ny-1")).toBeNull();
    expect(isAnyMergeApprovalId("merge-approval:abc-123")).toBe(true);
    expect(isAnyMergeApprovalId("ny-1")).toBe(false);
    expect(shortRepositoryName("acme/shop-app")).toBe("shop-app");
    expect(shortRepositoryName("acme/shop-app/")).toBe("shop-app");
    expect(shortRepositoryName("shop-app")).toBe("shop-app");
    expect(shortCommitSha("abcdef1234567890")).toBe("abcdef1");
  });

  it("rejects missing mergeApproval or missing required facts so the normal question shows", () => {
    expect(hasCompleteMergeApproval(makeQuestionItem("q-1"))).toBe(false);
    expect(hasCompleteMergeApproval(makeMergeItem({ omitMergeApproval: true }))).toBe(false);
    expect(
      hasCompleteMergeApproval(
        makeMergeItem({ mergeApproval: { prNumber: NonNegativeInt.make(0) } }),
      ),
    ).toBe(false);
    expect(hasCompleteMergeApproval(makeMergeItem({ mergeApproval: { repository: "   " } }))).toBe(
      false,
    );
    expect(hasCompleteMergeApproval(makeMergeItem({ mergeApproval: { headSha: "" } }))).toBe(false);
    expect(
      buildMergeApprovalCardModel({
        item: makeMergeItem({ omitMergeApproval: true }),
        canDecide: true,
      }),
    ).toBeNull();
  });

  it("extracts conflict reasons and identifies not-found errors", () => {
    const conflict = new CoordinatorQueueConflictError({
      entity: "needs_you",
      id: "merge-approval:1",
      reason: "Pause main merges is on.",
    });
    expect(extractConflictReason(conflict)).toBe("Pause main merges is on.");
    expect(extractConflictReason(new Error("other"))).toBeNull();
    expect(
      isCoordinatorQueueNotFoundError(
        new CoordinatorQueueNotFoundError({ entity: "needs_you", id: "merge-approval:1" }),
      ),
    ).toBe(true);
    expect(isCoordinatorQueueNotFoundError(conflict)).toBe(false);
  });
});

describe("buildMergeApprovalCardModel states and rule codes", () => {
  it("builds the ready state with facts, short sha, and enabled actions", () => {
    const model = buildMergeApprovalCardModel({
      item: makeMergeItem(),
      canDecide: true,
    });
    expect(model).not.toBeNull();
    expect(model).toMatchObject({
      approvalId: "appr-1",
      repository: "acme/shop-app",
      shortRepository: "shop-app",
      prNumber: 412,
      prTitle: "Fix the login timeout",
      baseRef: "main",
      shortSha: "abcdef1",
      changedLines: 84,
      checksPassed: 12,
      checksTotal: 12,
      state: "ready",
      primaryAction: "approve_merge",
      primaryBusy: false,
      primaryDisabled: false,
      showDecline: true,
      declineBusy: false,
      declineDisabled: false,
      showOpenMergeRules: false,
      showOpenPr: true,
      showViewMergeRules: false,
      readOnly: false,
    });
  });

  it("disables merge and decline when the connection is read-only", () => {
    const model = buildMergeApprovalCardModel({
      item: makeMergeItem(),
      canDecide: false,
    });
    expect(model).toMatchObject({
      state: "ready",
      readOnly: true,
      primaryDisabled: true,
      declineDisabled: true,
      showOpenPr: true,
    });
  });

  it("disables unsafe PR URLs", () => {
    const model = buildMergeApprovalCardModel({
      item: makeMergeItem({
        mergeApproval: { prUrl: "javascript:alert(1)" },
      }),
      canDecide: true,
    });
    expect(model?.canOpenPr).toBe(false);
    expect(model?.showOpenPr).toBe(false);
  });

  it("shows Merging on approve and Declining on decline without marking merge as Merging", () => {
    const merging = buildMergeApprovalCardModel({
      item: makeMergeItem(),
      canDecide: true,
      constitutionSummary: { threadRole: "owner", revision: 1 },
      inFlight: { kind: "running", environmentId: ENV_A, action: "approve" },
    });
    expect(merging).toMatchObject({
      state: "running",
      primaryBusy: true,
      primaryDisabled: true,
      declineBusy: false,
      declineDisabled: true,
      showViewMergeRules: true,
      viewMergeRulesDisabled: true,
      showOpenMergeRules: false,
    });

    const declining = buildMergeApprovalCardModel({
      item: makeMergeItem(),
      canDecide: true,
      inFlight: { kind: "running", environmentId: ENV_A, action: "decline" },
    });
    expect(declining).toMatchObject({
      state: "running",
      primaryBusy: false,
      primaryDisabled: true,
      declineBusy: true,
      declineDisabled: true,
    });
  });

  it("keeps both buttons off during connection_lost state", () => {
    const model = buildMergeApprovalCardModel({
      item: makeMergeItem(),
      canDecide: true,
      inFlight: {
        kind: "connection_lost",
        environmentId: ENV_A,
        action: "approve",
        seenSnapshots: new Set([makeSnapshot(1)]),
      },
    });
    expect(model).toMatchObject({
      state: "connection_lost",
      connectionLost: true,
      primaryBusy: false,
      primaryDisabled: true,
      declineBusy: false,
      declineDisabled: true,
      showOpenMergeRules: false,
    });
  });

  it.each([...MERGE_RULES_BLOCK_CAUSE_CODES])(
    "shows Open Merge rules in not_merged state for rule code %s",
    (code) => {
      expect(showsOpenMergeRulesAction(code)).toBe(true);
      const model = buildMergeApprovalCardModel({
        item: makeMergeItem({
          mergeApproval: {
            lastError: "Blocked by rule.",
            lastErrorCode: code,
          },
        }),
        canDecide: true,
      });
      expect(model).toMatchObject({
        state: "not_merged",
        primaryAction: "try_again",
        showDecline: true,
        showOpenMergeRules: true,
        errorText: "Blocked by rule.",
      });
    },
  );

  it("never shows Open Merge rules from causes, from error text, or for unknown/non-rule codes", () => {
    const nonRuleCodes: ReadonlyArray<MergeBlockCauseCode | null | undefined> = [
      "github_timeout",
      "github_merge_refused",
      "pr_has_conflicts",
      "human_only_rule",
      "orch_no_owner_approval",
      null,
      undefined,
    ];
    for (const code of nonRuleCodes) {
      expect(showsOpenMergeRulesAction(code)).toBe(false);
    }

    // Even when `causes` contains a rule code and error text mentions pause, `lastErrorCode: null` hides it.
    const fromCausesOnly = buildMergeApprovalCardModel({
      item: makeMergeItem({
        mergeApproval: {
          causes: [{ code: "main_merges_paused", kind: "change_rule" }],
          lastError: "Pause main merges is on. Turn off Pause main merges under Merge rules.",
          lastErrorCode: null,
        },
      }),
      canDecide: true,
    });
    expect(fromCausesOnly).toMatchObject({
      state: "not_merged",
      showOpenMergeRules: false,
    });

    // A local error before the new snapshot arrives has text only and no code.
    const localErrorOnly = buildMergeApprovalCardModel({
      item: makeMergeItem({
        mergeApproval: {
          lastError: "Old paused error.",
          lastErrorCode: "main_merges_paused",
        },
      }),
      localError: "Pause main merges is on.",
      canDecide: true,
    });
    expect(localErrorOnly).toMatchObject({
      state: "not_merged",
      errorText: "Pause main merges is on.",
      showOpenMergeRules: false,
    });
  });

  it("renders closed outcomes without claiming merged from server resolved status alone", () => {
    const confirmedMerged = buildMergeApprovalCardModel({
      item: makeMergeItem({ status: "resolved", chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID }),
      canDecide: true,
      closedOutcome: "merged",
      dismissible: false,
    });
    expect(confirmedMerged).toMatchObject({
      state: "closed",
      closedOutcome: "merged",
      primaryAction: null,
      showDecline: false,
      showOpenMergeRules: false,
      showDismissNotice: false,
    });

    const serverResolvedWithNote = buildMergeApprovalCardModel({
      item: makeMergeItem({
        status: "resolved",
        chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
        humanNote: "Merged at abc1234.",
      }),
      canDecide: true,
    });
    expect(serverResolvedWithNote).toMatchObject({
      state: "closed",
      closedOutcome: "closed",
      errorText: "Merged at abc1234.",
    });

    const serverApprovedWithoutNote = buildMergeApprovalCardModel({
      item: makeMergeItem({ status: "resolved", chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID }),
      canDecide: true,
    });
    expect(serverApprovedWithoutNote).toMatchObject({
      state: "closed",
      closedOutcome: "approved",
      errorText: null,
    });

    const serverDeclinedWithoutNote = buildMergeApprovalCardModel({
      item: makeMergeItem({
        status: "dismissed",
        chosenOptionId: MERGE_APPROVAL_DECLINE_OPTION_ID,
      }),
      canDecide: true,
    });
    expect(serverDeclinedWithoutNote).toMatchObject({
      state: "closed",
      closedOutcome: "declined",
      errorText: null,
    });

    const refusedInChat = buildMergeApprovalCardModel({
      item: makeMergeItem(),
      canDecide: true,
      closedOutcome: "not_merged",
      closedCause: "This pull request has new commits (head is now 9999999).",
      dismissible: true,
    });
    expect(refusedInChat).toMatchObject({
      state: "closed",
      closedOutcome: "not_merged",
      errorText: "This pull request has new commits (head is now 9999999).",
      primaryAction: null,
      showDecline: false,
      showDismissNotice: true,
    });
  });
});

describe("legacy approval adapter and question filtering", () => {
  it("adapts a legacy GovernanceMergeApproval for older servers", () => {
    const legacy: GovernanceMergeApproval = {
      id: "legacy-1",
      threadId: THREAD_1,
      prUrl: "https://github.com/acme/shop-app/pull/55",
      headSha: "1234567890abcdef",
      baseRef: "main",
      cappingOwnerThreadIds: [],
      ownerDecisions: {},
      status: "pending",
      decidedByActor: null,
      decisionNote: null,
      createdAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
      decidedAt: null,
      mainRequest: {
        prNumber: NonNegativeInt.make(55),
        prTitle: "Legacy PR",
        changedLines: NonNegativeInt.make(42),
        checksPassed: NonNegativeInt.make(5),
        checksTotal: NonNegativeInt.make(5),
        reasons: ["Line limit exceeded."],
      },
    };
    const adapted = mergeApprovalFromLegacy(legacy);
    expect(adapted).not.toBeNull();
    expect(adapted?.id).toBe("merge-approval:legacy-1");
    expect(adapted?.mergeApproval.repository).toBe("acme/shop-app");
    expect(adapted?.mergeApproval.prNumber).toBe(55);
    // By default, old approved approvals are rejected; only remembered session approvals pass allowApproved.
    expect(mergeApprovalFromLegacy({ ...legacy, status: "approved" })).toBeNull();
    expect(
      mergeApprovalFromLegacy({ ...legacy, status: "approved" }, { allowApproved: true })?.id,
    ).toBe("merge-approval:legacy-1");
    expect(mergeApprovalFromLegacy({ ...legacy, status: "rejected" })).toBeNull();
    expect(mergeApprovalFromLegacy({ ...legacy, status: "expired" })).toBeNull();
    expect(mergeApprovalFromLegacy({ ...legacy, prUrl: "https://example.com/not-gh" })).toBeNull();

    // Registry memory for session-approved unmerged legacy approvals clears on closed error or new-server snapshot.
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const key = mergeApprovalLockKey(ENV_A, legacy.id);
    recordLegacyApprovedUnmerged(registry, ENV_A, legacy, "GitHub timeout.");
    expect(registry.get(legacyApprovedUnmergedAtom).get(key)?.approval.status).toBe("approved");
    syncMergeApprovalsWithSnapshot(
      registry,
      ENV_A,
      makeSnapshot(1, [makeMergeItem({ mergeApproval: { approvalId: legacy.id } })]),
    );
    expect(registry.get(legacyApprovedUnmergedAtom).has(key)).toBe(false);

    recordLegacyApprovedUnmerged(registry, ENV_A, legacy, "GitHub timeout.");
    clearLegacyApprovedUnmerged(registry, key);
    expect(registry.get(legacyApprovedUnmergedAtom).has(key)).toBe(false);

    expect(
      isLegacyApprovalClosedError(
        new GovernanceMergeDeniedError({
          threadId: THREAD_1,
          prUrl: legacy.prUrl,
          reasons: ["Approval expired."],
          causes: [{ code: "approval_mismatch", kind: "nothing_to_do" }],
        }),
      ),
    ).toBe(true);
    expect(
      isLegacyApprovalClosedError(
        new GovernanceMergeDeniedError({
          threadId: THREAD_1,
          prUrl: legacy.prUrl,
          reasons: ["GitHub timeout."],
          causes: [{ code: "github_timeout", kind: "unreadable_fact" }],
        }),
      ),
    ).toBe(false);
  });

  it("removes merge approvals and proposals from openNormalThreadQuestions and keeps the other items", () => {
    const merge = makeMergeItem();
    const incomplete = makeMergeItem({ id: "merge-approval:incomplete", omitMergeApproval: true });
    const question = makeQuestionItem("q-1");
    const proposal: CoordinatorNeedsYouItem = {
      ...makeQuestionItem("proposal"),
      constitutionProposal: {
        targetThreadId: ThreadId.make("target"),
        targetTitle: "Owner: app",
        baseRevision: NonNegativeInt.make(1),
        threadDoc: { before: "", after: "Ask first." },
      },
    };
    const open = openNormalThreadQuestions([merge, incomplete, proposal, question], THREAD_1);
    expect(open.map((item) => item.id)).toEqual(["merge-approval:incomplete", "q-1"]);
  });
});

describe("stable merge card list ordering and in-place closure", () => {
  it("sorts merges by oldest createdAt then id, never by updatedAt, and appends newcomers at the end", () => {
    const first = makeMergeItem({
      mergeApproval: { approvalId: "a-old", prNumber: NonNegativeInt.make(10) },
      createdAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
    });
    const second = makeMergeItem({
      mergeApproval: { approvalId: "b-new", prNumber: NonNegativeInt.make(11) },
      createdAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-12-24T09:00:00.000Z"),
    });
    const question = makeQuestionItem("q-1");

    expect(
      compareMergeApprovalOrder(
        { environmentId: ENV_A, item: first },
        { environmentId: ENV_A, item: second },
      ),
    ).toBeLessThan(0);

    const initial = reconcileMergeCardList({
      previous: [],
      items: [
        { environmentId: ENV_A, item: second },
        { environmentId: ENV_A, item: first },
      ],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: makeSnapshot(1, [second, first]) }],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    expect(initial.map((entry) => entry.item.mergeApproval.approvalId)).toEqual(["a-old", "b-new"]);

    // First fails and gets a newer updatedAt: order must not change.
    const firstFailed = makeMergeItem({
      mergeApproval: {
        approvalId: "a-old",
        prNumber: NonNegativeInt.make(10),
        lastError: "Paused",
        lastErrorCode: "main_merges_paused",
      },
      createdAt: IsoDateTime.make("2026-12-24T08:00:00.000Z"),
      updatedAt: IsoDateTime.make("2026-12-24T12:00:00.000Z"),
    });
    const third = makeMergeItem({
      mergeApproval: { approvalId: "c-earlier", prNumber: NonNegativeInt.make(12) },
      createdAt: IsoDateTime.make("2026-12-24T07:00:00.000Z"),
    });
    const afterFailureAndNewcomer = reconcileMergeCardList({
      previous: initial,
      items: [
        { environmentId: ENV_A, item: second },
        { environmentId: ENV_A, item: firstFailed },
        { environmentId: ENV_A, item: third },
      ],
      unfilteredSnapshots: [
        { environmentId: ENV_A, snapshot: makeSnapshot(2, [second, firstFailed, third]) },
      ],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    expect(afterFailureAndNewcomer.map((entry) => entry.item.mergeApproval.approvalId)).toEqual([
      "a-old",
      "b-new",
      "c-earlier",
    ]);

    // First merges and leaves the open snapshot: it stays in slot 0 as closed, and openMergeCount drops to 2.
    const outcomes = new Map([
      [
        mergeApprovalLockKey(ENV_A, "a-old"),
        {
          environmentId: ENV_A,
          threadId: THREAD_1,
          outcome: "merged" as const,
          cause: null,
          pendingSnapshots: null,
        },
      ],
    ]);
    const afterMerge = reconcileMergeCardList({
      previous: afterFailureAndNewcomer,
      items: [
        { environmentId: ENV_A, item: second },
        { environmentId: ENV_A, item: third },
      ],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: makeSnapshot(3, [second, third]) }],
      outcomes,
      inFlight: new Map(),
    });
    expect(afterMerge.map((entry) => entry.item.mergeApproval.approvalId)).toEqual([
      "a-old",
      "b-new",
      "c-earlier",
    ]);
    expect(afterMerge[0]).toMatchObject({
      live: false,
      offline: false,
      closedOutcome: "merged",
      closedCause: null,
    });

    const split = splitNeedsYouListItems(
      [
        { environmentId: ENV_A, item: second },
        { environmentId: ENV_A, item: third },
        { environmentId: ENV_A, item: question },
      ],
      afterMerge,
      false,
    );
    expect(split.openMergeCount).toBe(2);
    expect(split.merges).toHaveLength(3);
    expect(split.others.map((entry) => entry.item.id)).toEqual(["q-1"]);
  });

  it("keeps a card in place as offline when its computer goes offline, and unchanged when its thread leaves a group filter", () => {
    const first = makeMergeItem({
      mergeApproval: { approvalId: "appr-offline", prNumber: NonNegativeInt.make(20) },
    }) as MergeApprovalNeedsYouItem;
    const snap1 = makeSnapshot(1, [first]);

    const initial = reconcileMergeCardList({
      previous: [],
      items: [{ environmentId: ENV_A, item: first }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snap1 }],
      outcomes: new Map(),
      inFlight: new Map(),
    });

    // (a) Computer drops out of unfilteredSnapshots (alwaysOn === false went offline): never mark closed.
    const whileOffline = reconcileMergeCardList({
      previous: initial,
      items: [],
      unfilteredSnapshots: [],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    expect(whileOffline[0]).toMatchObject({
      live: true,
      offline: true,
      closedOutcome: null,
      closedCause: null,
    });
    expect(
      buildMergeApprovalCardModel({
        item: whileOffline[0]!.item,
        canDecide: true,
        offline: whileOffline[0]!.offline,
      }),
    ).toMatchObject({
      state: "offline",
      offline: true,
      primaryDisabled: true,
      declineDisabled: true,
    });

    // (b) Computer is online and unfiltered snapshot still has the item open, while group filter dropped it.
    const afterGroupMove = reconcileMergeCardList({
      previous: whileOffline,
      items: [],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: makeSnapshot(2, [first]) }],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    expect(afterGroupMove[0]).toMatchObject({
      live: true,
      offline: false,
      closedOutcome: null,
      closedCause: null,
    });

    // Only when unfiltered snapshot of ENV_A is present and omits the item does it close.
    const afterRealClose = reconcileMergeCardList({
      previous: afterGroupMove,
      items: [],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: makeSnapshot(3, []) }],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    expect(afterRealClose[0]).toMatchObject({
      live: false,
      offline: false,
      closedOutcome: "closed",
      closedCause: null,
    });
  });

  it("keeps running state while lock is held even when snapshot already removed the item, and keeps Open Merge rules slot while retrying", () => {
    const paused = makeMergeItem({
      mergeApproval: {
        approvalId: "appr-run",
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    }) as MergeApprovalNeedsYouItem;
    const key = mergeApprovalLockKey(ENV_A, "appr-run");
    const runningMap = new Map([
      [key, { kind: "running" as const, environmentId: ENV_A, action: "approve" as const }],
    ]);

    // Server sends snapshot removing the item BEFORE the RPC answer arrives: card stays live and running.
    const list1 = reconcileMergeCardList({
      previous: [],
      items: [{ environmentId: ENV_A, item: paused }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: makeSnapshot(1, [paused]) }],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    const listWhileRunning = reconcileMergeCardList({
      previous: list1,
      items: [],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: makeSnapshot(2, []) }],
      outcomes: new Map(),
      inFlight: runningMap,
    });
    expect(listWhileRunning[0]).toMatchObject({
      live: true,
      offline: false,
      closedOutcome: null,
    });

    // Even if item already carries status="resolved", held running lock keeps "Merging..." and keeps Open Merge rules slot.
    const modelWhileRunning = buildMergeApprovalCardModel({
      item: { ...paused, status: "resolved" },
      canDecide: true,
      inFlight: runningMap.get(key),
      closedOutcome: "closed",
    });
    expect(modelWhileRunning).toMatchObject({
      state: "running",
      primaryBusy: true,
      primaryDisabled: true,
      declineDisabled: true,
      showOpenMergeRules: true,
      openMergeRulesDisabled: true,
    });
  });

  it("upgrades a generic closed card once the resolved item arrives with humanNote or chosenOptionId", () => {
    const resolvedWithNote = makeMergeItem({
      status: "resolved",
      humanNote: "Merged at abc1234.",
    });
    expect(
      buildMergeApprovalCardModel({
        item: resolvedWithNote,
        canDecide: true,
        closedOutcome: "closed",
        closedCause: null,
      }),
    ).toMatchObject({
      state: "closed",
      closedOutcome: "closed",
      errorText: "Merged at abc1234.",
    });

    const resolvedWithoutNote = makeMergeItem({
      status: "resolved",
      humanNote: null,
      chosenOptionId: null,
    });
    expect(
      buildMergeApprovalCardModel({
        item: resolvedWithoutNote,
        canDecide: true,
        closedOutcome: "closed",
        closedCause: null,
      }),
    ).toMatchObject({
      state: "closed",
      closedOutcome: "closed",
      errorText: null,
    });
  });
});

describe("shared in-flight lock, connection loss, and notices", () => {
  it("runs one call per approval on double tap and shares state across cards", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const key = mergeApprovalLockKey(ENV_A, "appr-1");
    const deferred = Promise.withResolvers<string>();
    const work = vi.fn(async () => ({ result: await deferred.promise }));

    const first = runMergeApprovalExclusive(registry, ENV_A, "appr-1", "approve", work);
    expect(registry.get(mergeApprovalInFlightAtom(key))).toEqual({
      kind: "running",
      environmentId: ENV_A,
      action: "approve",
    });

    const second = await runMergeApprovalExclusive(registry, ENV_A, "appr-1", "approve", work);
    expect(second).toEqual({ executed: false });
    expect(work).toHaveBeenCalledTimes(1);

    deferred.resolve("ok");
    await expect(first).resolves.toEqual({ executed: true, result: "ok" });
    expect(registry.get(mergeApprovalInFlightAtom(key))).toBeNull();
    expect(registry.get(mergeApprovalsInFlightAtom).size).toBe(0);
  });

  it("holds connection_lost until a fresh server snapshot arrives for that environment", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const snap1 = makeSnapshot(1);
    const snap2 = makeSnapshot(2);
    const key = mergeApprovalLockKey(ENV_A, "appr-1");

    await runMergeApprovalExclusive(registry, ENV_A, "appr-1", "approve", async () => ({
      result: "unknown",
      connectionLost: { seenSnapshots: [snap1] },
    }));

    expect(registry.get(mergeApprovalInFlightAtom(key))?.kind).toBe("connection_lost");

    // Re-seeing the same pre-disconnect snapshot or another environment does not release the lock.
    releaseMergeApprovalsOnSnapshot(registry, ENV_A, snap1);
    releaseMergeApprovalsOnSnapshot(registry, ENV_B, snap2);
    expect(registry.get(mergeApprovalInFlightAtom(key))?.kind).toBe("connection_lost");

    // A second tap while connection_lost is ignored.
    const blocked = await runMergeApprovalExclusive(
      registry,
      ENV_A,
      "appr-1",
      "approve",
      async () => ({
        result: "should-not-run",
      }),
    );
    expect(blocked).toEqual({ executed: false });

    // A fresh snapshot on ENV_A releases the lock.
    releaseMergeApprovalsOnSnapshot(registry, ENV_A, snap2);
    expect(registry.get(mergeApprovalInFlightAtom(key))).toBeNull();
  });

  it("preserves refusal cause in both orders: error before snapshot and snapshot before error", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const item = makeMergeItem() as MergeApprovalNeedsYouItem;
    const key = mergeApprovalLockKey(ENV_A, "appr-1");
    const snapOpen = makeSnapshot(1, [item]);
    const snapClosed = makeSnapshot(2, []);

    // Order 1: error arrives BEFORE the closing snapshot.
    const res1 = await executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item,
      action: "approve",
      resolveNeedsYou: async () =>
        AsyncResult.failure(
          Cause.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: item.id,
              reason: "This pull request has new commits (head is now 9999999).",
            }),
          ),
        ),
      getCurrentSnapshots: () => [snapOpen],
      formatError: () => "fallback",
      trackClosedNotice: true,
    });
    expect(res1).toEqual({
      kind: "refused_open",
      cause: "This pull request has new commits (head is now 9999999).",
    });

    // Re-running sync with the OLD snapshot must NOT clear the newly recorded refusal.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapOpen, { threadId: THREAD_1 });
    expect(registry.get(mergeApprovalOutcomesAtom).get(key)?.outcome).toBe("not_merged");

    // Now the newer closing snapshot arrives: outcome stays recorded so the list shows the cause.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapClosed, { threadId: THREAD_1 });
    const listStart = reconcileMergeCardList({
      previous: [],
      items: [{ environmentId: ENV_A, item }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snapOpen }],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    const listClosed = reconcileMergeCardList({
      previous: listStart,
      items: [],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snapClosed }],
      outcomes: registry.get(mergeApprovalOutcomesAtom),
      inFlight: new Map(),
    });
    expect(listClosed[0]).toMatchObject({
      live: false,
      closedOutcome: "not_merged",
      closedCause: "This pull request has new commits (head is now 9999999).",
    });

    // Order 2: closing snapshot arrives BEFORE the RPC error.
    let activeSnap = snapOpen;
    const gate = Promise.withResolvers<void>();
    const pending2 = executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item,
      action: "approve",
      resolveNeedsYou: async () => {
        await gate.promise;
        return AsyncResult.failure(
          Cause.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: item.id,
              reason: "Pull request is closed.",
            }),
          ),
        );
      },
      getCurrentSnapshots: () => [activeSnap],
      formatError: () => "fallback",
      trackClosedNotice: true,
    });
    // Snapshot drops item while call still runs.
    activeSnap = snapClosed;
    gate.resolve();
    const res2 = await pending2;
    expect(res2).toEqual({ kind: "refused_closed", cause: "Pull request is closed." });
    expect(registry.get(mergeApprovalClosedNoticesAtom).get(key)?.cause).toBe(
      "Pull request is closed.",
    );
    dismissMergeApprovalClosedNotice(registry, key);
    expect(registry.get(mergeApprovalClosedNoticesAtom).has(key)).toBe(false);
  });

  it("clears a refusal record when a newer snapshot keeps the item open so a later GitHub merge never revives it", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const key = mergeApprovalLockKey(ENV_A, "appr-1");
    const openItem = makeMergeItem() as MergeApprovalNeedsYouItem;
    const pausedItem = makeMergeItem({
      mergeApproval: {
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    }) as MergeApprovalNeedsYouItem;
    const snap1 = makeSnapshot(1, [openItem]);
    const snap2 = makeSnapshot(2, [pausedItem]);
    const snap3 = makeSnapshot(3, []);

    const list1 = reconcileMergeCardList({
      previous: [],
      items: [{ environmentId: ENV_A, item: openItem }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snap1 }],
      outcomes: registry.get(mergeApprovalOutcomesAtom),
      inFlight: registry.get(mergeApprovalsInFlightAtom),
    });

    // User taps and gets paused error before snap2 arrives.
    await executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      resolveNeedsYou: async () =>
        AsyncResult.failure(
          Cause.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: openItem.id,
              reason: "Pause main merges is on.",
            }),
          ),
        ),
      getCurrentSnapshots: () => [snap1],
      formatError: () => "fallback",
    });
    expect(registry.get(mergeApprovalOutcomesAtom).get(key)?.outcome).toBe("not_merged");

    // Newer snapshot snap2 keeps the item open -> clears the recorded refusal.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snap2);
    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);

    const list2 = reconcileMergeCardList({
      previous: list1,
      items: [{ environmentId: ENV_A, item: pausedItem }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snap2 }],
      outcomes: registry.get(mergeApprovalOutcomesAtom),
      inFlight: registry.get(mergeApprovalsInFlightAtom),
    });
    expect(list2[0]).toMatchObject({ live: true, closedOutcome: null });

    // Later somebody merges the PR on GitHub -> item closes without reviving "Pause main merges is on.".
    const list3 = reconcileMergeCardList({
      previous: list2,
      items: [],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snap3 }],
      outcomes: registry.get(mergeApprovalOutcomesAtom),
      inFlight: registry.get(mergeApprovalsInFlightAtom),
    });
    expect(list3[0]).toMatchObject({ live: false, closedOutcome: "closed", closedCause: null });

    // Custom action runner records merged/declined and handles thrown errors cleanly.
    const customFail = await executeMergeApprovalCustomAction({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      execute: async () => {
        throw new Error("Not owner.");
      },
      fallbackError: "Fallback.",
    });
    expect(customFail).toEqual({ kind: "failed", cause: "Not owner." });
    clearMergeApprovalOutcome(registry, key);
    recordMergeApprovalOutcome(registry, key, {
      environmentId: ENV_A,
      threadId: THREAD_1,
      outcome: "declined",
      cause: null,
      pendingSnapshots: null,
    });
    clearMergeApprovalOutcome(registry, key);
    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);
    setMergeApprovalClosedNotice(registry, {
      key,
      environmentId: ENV_A,
      item: openItem,
      cause: "Closed.",
    });
    dismissMergeApprovalClosedNotice(registry, key);
  });

  it("handles push before reply, server restart with low sequences, Show resolved, and resolved items winning over refusals (F1)", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const key = mergeApprovalLockKey(ENV_A, "appr-1");
    const openItem = makeMergeItem({
      updatedAt: IsoDateTime.make("2026-12-24T10:00:00.000Z"),
    }) as MergeApprovalNeedsYouItem;
    const pausedItem = makeMergeItem({
      updatedAt: IsoDateTime.make("2026-12-24T10:01:00.000Z"),
      mergeApproval: {
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    }) as MergeApprovalNeedsYouItem;

    // 1. Push arrives BEFORE reply and leaves item open with a different updatedAt -> record NOTHING.
    const snap50Open = makeSnapshot(50, [openItem]);
    const snap51Paused = makeSnapshot(51, [pausedItem]);
    let currentOpenSnap = snap50Open;
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snap50Open);

    const gate = Promise.withResolvers<void>();
    const pending = executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      resolveNeedsYou: async () => {
        await gate.promise;
        return AsyncResult.failure(
          Cause.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: openItem.id,
              reason: "Pause main merges is on.",
            }),
          ),
        );
      },
      getCurrentSnapshots: () => [currentOpenSnap],
      formatError: () => "fallback",
      trackClosedNotice: true,
    });
    currentOpenSnap = snap51Paused;
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snap51Paused);
    gate.resolve();
    await pending;

    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);
    // Later merged on another device (with Show resolved or empty snapshot): never shows "Not merged".
    const mergedElsewhere = makeMergeItem({
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: "Merged at abc1234.",
      updatedAt: IsoDateTime.make("2026-12-24T10:02:00.000Z"),
    });
    const listBefore = reconcileMergeCardList({
      previous: [],
      items: [{ environmentId: ENV_A, item: pausedItem }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snap51Paused }],
      outcomes: registry.get(mergeApprovalOutcomesAtom),
      inFlight: registry.get(mergeApprovalsInFlightAtom),
    });
    const listAfterOtherDevice = reconcileMergeCardList({
      previous: listBefore,
      items: [{ environmentId: ENV_A, item: mergedElsewhere }],
      unfilteredSnapshots: [
        { environmentId: ENV_A, snapshot: makeSnapshot(52, [mergedElsewhere]) },
      ],
      outcomes: registry.get(mergeApprovalOutcomesAtom),
      inFlight: registry.get(mergeApprovalsInFlightAtom),
    });
    expect(listAfterOtherDevice[0]).toMatchObject({
      live: false,
      closedOutcome: "closed",
      closedCause: "Merged at abc1234.",
    });

    // 2. Server restart resets sequence to 0/1: reply before push still clears refusal when first unseen snapshot keeps item open.
    const restartOpen0 = makeSnapshot(0, [openItem]);
    const restartResolved0 = makeSnapshot(0, [openItem]);
    syncMergeApprovalsWithSnapshot(registry, ENV_A, restartResolved0);
    await executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      resolveNeedsYou: async () =>
        AsyncResult.failure(
          Cause.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: openItem.id,
              reason: "Pause main merges is on.",
            }),
          ),
        ),
      getCurrentSnapshots: () => [restartOpen0],
      formatError: () => "fallback",
    });
    expect(registry.get(mergeApprovalOutcomesAtom).get(key)?.outcome).toBe("not_merged");
    // Re-seeing the already-observed Show resolved snapshot object does NOT clear it.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, restartResolved0);
    expect(registry.get(mergeApprovalOutcomesAtom).get(key)?.outcome).toBe("not_merged");
    // First unseen snapshot even at low sequence 1 keeps item open -> clears refusal.
    const restartOpen1 = makeSnapshot(1, [pausedItem]);
    syncMergeApprovalsWithSnapshot(registry, ENV_A, restartOpen1);
    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);

    // 3. Rule 4: a resolved item with approve choice or humanNote ALWAYS wins over a recorded refusal.
    expect(resolvedItemWinsOverRefusal(mergedElsewhere)).toBe(true);
    recordMergeApprovalOutcome(registry, key, {
      environmentId: ENV_A,
      threadId: THREAD_1,
      outcome: "not_merged",
      cause: "Stale refusal.",
      pendingSnapshots: null,
    });
    expect(
      buildMergeApprovalCardModel({
        item: mergedElsewhere,
        canDecide: true,
        closedOutcome: "not_merged",
        closedCause: "Stale refusal.",
      }),
    ).toMatchObject({
      state: "closed",
      closedOutcome: "closed",
      errorText: "Merged at abc1234.",
    });
    const listResolvedOverride = reconcileMergeCardList({
      previous: listBefore,
      items: [{ environmentId: ENV_A, item: mergedElsewhere }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: makeSnapshot(2, [mergedElsewhere]) }],
      outcomes: registry.get(mergeApprovalOutcomesAtom),
      inFlight: registry.get(mergeApprovalsInFlightAtom),
    });
    expect(listResolvedOverride[0]).toMatchObject({
      live: false,
      closedOutcome: "closed",
      closedCause: "Merged at abc1234.",
    });
    syncMergeApprovalsWithSnapshot(registry, ENV_A, makeSnapshot(2, [mergedElsewhere]));
    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);

    // 4. Connection loss with Show resolved still checks observed snapshot objects (no sequence).
    const resolvedSnapLow = makeSnapshot(1, [openItem]);
    syncMergeApprovalsWithSnapshot(registry, ENV_A, resolvedSnapLow);
    await executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      resolveNeedsYou: async () => AsyncResult.failure(Cause.interrupt()),
      getCurrentSnapshots: () => [restartOpen1],
      formatError: () => "fallback",
    });
    expect(registry.get(mergeApprovalInFlightAtom(key))?.kind).toBe("connection_lost");
    syncMergeApprovalsWithSnapshot(registry, ENV_A, resolvedSnapLow);
    expect(registry.get(mergeApprovalInFlightAtom(key))?.kind).toBe("connection_lost");
    syncMergeApprovalsWithSnapshot(registry, ENV_A, makeSnapshot(1, [openItem]));
    expect(registry.get(mergeApprovalInFlightAtom(key))).toBeNull();
  });

  it("lets recorded merged or declined win immediately over an item still open in the snapshot (F4)", () => {
    const first = makeMergeItem({
      mergeApproval: { approvalId: "appr-fast" },
    }) as MergeApprovalNeedsYouItem;
    const snapOpen = makeSnapshot(1, [first]);
    const key = mergeApprovalLockKey(ENV_A, "appr-fast");
    const listOpen = reconcileMergeCardList({
      previous: [],
      items: [{ environmentId: ENV_A, item: first }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snapOpen }],
      outcomes: new Map(),
      inFlight: new Map(),
    });
    const listAfterFastReply = reconcileMergeCardList({
      previous: listOpen,
      items: [{ environmentId: ENV_A, item: first }],
      unfilteredSnapshots: [{ environmentId: ENV_A, snapshot: snapOpen }],
      outcomes: new Map([
        [
          key,
          {
            environmentId: ENV_A,
            threadId: THREAD_1,
            outcome: "merged",
            cause: null,
            pendingSnapshots: null,
          },
        ],
      ]),
      inFlight: new Map(),
    });
    expect(listAfterFastReply[0]).toMatchObject({
      live: false,
      closedOutcome: "merged",
      closedCause: null,
    });
  });

  it("blocks decision presses for 500 ms after mount or layout bump, including presses that start inside the window (F2)", () => {
    let now = 1_000;
    const restore = setMergeGuardClockForTesting(() => now);
    try {
      expect(nowForMergeGuard()).toBe(1_000);
      const guard = createMergeActionTapGuard();
      expect(guard.isBlocked()).toBe(true);

      // Press starts at 200 ms and ends at 700 ms -> still ignored.
      now = 1_200;
      expect(guard.beginPress()).toBe(false);
      now = 1_700;
      expect(guard.allowPressAction()).toBe(false);

      // Fresh tap at 1700 ms (past 500 ms) -> allowed.
      expect(guard.beginPress()).toBe(true);
      expect(guard.allowPressAction()).toBe(true);

      // Layout bump extends window by 500 ms.
      guard.bump();
      now = 1_700 + MERGE_ACTION_SETTLE_MS - 1;
      expect(guard.allowPressAction()).toBe(false);
      now = 1_700 + MERGE_ACTION_SETTLE_MS;
      expect(guard.allowPressAction()).toBe(true);

      // External list guard also blocks press-start even when card itself is settled.
      expect(guard.beginPress(now, true)).toBe(false);
      now += 600;
      expect(guard.allowPressAction(now, false)).toBe(false);

      // R2-4: cancelled blocked press does not eat the next screen-reader activation (via cancelPress or after expiry).
      guard.bump(now);
      now += 100;
      expect(guard.beginPress(now)).toBe(false);
      guard.cancelPress();
      now += MERGE_ACTION_SETTLE_MS;
      expect(guard.allowPressAction(now)).toBe(true);

      guard.bump(now);
      now += 100;
      expect(guard.beginPress(now)).toBe(false);
      // No cancelPress received (e.g. finger dragged off native button); expiry clears stale blocked start.
      now += MERGE_ACTION_SETTLE_MS * 2;
      expect(guard.allowPressAction(now)).toBe(true);
    } finally {
      restore();
    }
  });

  it("ignores snapshots of another thread when deciding whether a refused merge item is still open (R2-1)", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const threadA = ThreadId.make("thread-r2-a");
    const threadB = ThreadId.make("thread-r2-b");
    const itemA = makeMergeItem({
      id: "merge-approval:appr-r2-a",
      threadId: threadA,
      mergeApproval: { approvalId: "appr-r2-a" },
    }) as MergeApprovalNeedsYouItem;
    const itemB = makeMergeItem({
      id: "merge-approval:appr-r2-b",
      threadId: threadB,
      mergeApproval: { approvalId: "appr-r2-b" },
    }) as MergeApprovalNeedsYouItem;
    const snapThreadBOpen = makeSnapshot(10, [itemB]);
    const snapThreadA = makeSnapshot(11, [itemA]);

    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapThreadBOpen, { threadId: threadB });

    const gate = Promise.withResolvers<void>();
    const pending = executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item: itemB,
      action: "approve",
      resolveNeedsYou: async () => {
        await gate.promise;
        return AsyncResult.failure(
          Cause.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: itemB.id,
              reason: "Pause main merges is on.",
            }),
          ),
        );
      },
      getCurrentSnapshots: () => [snapThreadBOpen],
      formatError: () => "fallback",
      trackClosedNotice: true,
    });

    // While thread B's merge is in flight, thread A's chat snapshot arrives last without itemB.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapThreadA, { threadId: threadA });
    gate.resolve();
    const outcome = await pending;

    expect(outcome).toEqual({ kind: "refused_open", cause: "Pause main merges is on." });
    const keyB = mergeApprovalLockKey(ENV_A, "appr-r2-b");
    expect(registry.get(mergeApprovalClosedNoticesAtom).has(keyB)).toBe(false);
    expect(registry.get(mergeApprovalOutcomesAtom).get(keyB)?.pendingSnapshots).not.toBeNull();
  });

  it("keeps connection_lost lock on another thread snapshot and releases on same-thread or whole-computer snapshot", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const threadA = ThreadId.make("thread-conn-a");
    const threadB = ThreadId.make("thread-conn-b");
    const itemA1 = makeMergeItem({
      id: "merge-approval:appr-conn-a1",
      threadId: threadA,
      mergeApproval: { approvalId: "appr-conn-a1" },
    }) as MergeApprovalNeedsYouItem;
    const itemA2 = makeMergeItem({
      id: "merge-approval:appr-conn-a2",
      threadId: threadA,
      mergeApproval: { approvalId: "appr-conn-a2" },
    }) as MergeApprovalNeedsYouItem;
    const snapAInitial = makeSnapshot(1, [itemA1]);
    const snapBOld = makeSnapshot(1, []);
    const snapBNew = makeSnapshot(2, []);
    const snapANew = makeSnapshot(3, [itemA1]);
    const snapGlobalInitial = makeSnapshot(4, [itemA2]);
    const snapGlobalNew = makeSnapshot(5, []);

    // Pre-disconnect snapshot of thread B already exists in cache.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapBOld, { threadId: threadB });
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapAInitial, { threadId: threadA });

    const lost1 = await executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item: itemA1,
      action: "approve",
      resolveNeedsYou: async () => AsyncResult.failure(Cause.interrupt(0)),
      getCurrentSnapshots: () => [snapAInitial],
      formatError: () => "fallback",
    });
    expect(lost1).toEqual({ kind: "connection_lost" });
    const keyA1 = mergeApprovalLockKey(ENV_A, "appr-conn-a1");
    expect(registry.get(mergeApprovalInFlightAtom(keyA1))).toMatchObject({
      kind: "connection_lost",
      environmentId: ENV_A,
      threadId: threadA,
    });

    // Old and new snapshots of thread B, and the pre-disconnect snapshot of thread A, all keep the lock.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapBOld, { threadId: threadB });
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapBNew, { threadId: threadB });
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapAInitial, { threadId: threadA });
    expect(registry.get(mergeApprovalInFlightAtom(keyA1))?.kind).toBe("connection_lost");

    // A fresh snapshot of thread A releases the lock.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapANew, { threadId: threadA });
    expect(registry.get(mergeApprovalInFlightAtom(keyA1))).toBeNull();

    // Second case: a fresh whole-computer snapshot (no threadId) also releases a thread A lock.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapGlobalInitial);
    const lost2 = await executeMergeApprovalDecision({
      registry,
      environmentId: ENV_A,
      item: itemA2,
      action: "approve",
      resolveNeedsYou: async () => AsyncResult.failure(Cause.interrupt(0)),
      getCurrentSnapshots: () => [snapGlobalInitial],
      formatError: () => "fallback",
    });
    expect(lost2).toEqual({ kind: "connection_lost" });
    const keyA2 = mergeApprovalLockKey(ENV_A, "appr-conn-a2");

    // Pre-disconnect global snapshot and thread B snapshots keep the lock; fresh global snapshot releases it.
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapGlobalInitial);
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapBNew, { threadId: threadB });
    expect(registry.get(mergeApprovalInFlightAtom(keyA2))?.kind).toBe("connection_lost");
    syncMergeApprovalsWithSnapshot(registry, ENV_A, snapGlobalNew);
    expect(registry.get(mergeApprovalInFlightAtom(keyA2))).toBeNull();
  });

  it("extracts reasons without repeating Not merged or PR URL for legacy governance errors", async () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const openItem = makeMergeItem() as MergeApprovalNeedsYouItem;
    const prUrl = "https://github.com/acme/shop-app/pull/88";

    const denied = await executeMergeApprovalCustomAction({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      execute: async () => {
        throw new GovernanceMergeDeniedError({
          threadId: THREAD_1,
          prUrl,
          reasons: ["Pause main merges is on.", "Resume under Merge rules."],
        });
      },
      fallbackError: "Fallback.",
    });
    expect(denied).toEqual({
      kind: "failed",
      cause: "Pause main merges is on. Resume under Merge rules.",
    });
    if (denied.kind === "failed") {
      expect(denied.cause).not.toContain("Not merged");
      expect(denied.cause).not.toContain(prUrl);
    }

    const deniedEmpty = await executeMergeApprovalCustomAction({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      execute: async () => {
        throw new GovernanceMergeDeniedError({
          threadId: THREAD_1,
          prUrl,
          reasons: [],
        });
      },
      fallbackError: "Fallback.",
    });
    expect(deniedEmpty).toEqual({ kind: "failed", cause: "Fallback." });

    const approvalRequired = await executeMergeApprovalCustomAction({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      execute: async () => {
        throw new GovernanceApprovalRequiredError({
          threadId: THREAD_1,
          prUrl,
          approvalId: "appr-9",
          reasons: ["Human only rule requires approval."],
        });
      },
      fallbackError: "Fallback.",
    });
    expect(approvalRequired).toEqual({
      kind: "failed",
      cause: "Human only rule requires approval.",
    });

    const approvalRequiredNoReasons = await executeMergeApprovalCustomAction({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      execute: async () => {
        throw new GovernanceApprovalRequiredError({
          threadId: THREAD_1,
          prUrl,
          approvalId: "appr-10",
        });
      },
      fallbackError: "Fallback.",
    });
    expect(approvalRequiredNoReasons).toEqual({ kind: "failed", cause: "Fallback." });

    const notReady = await executeMergeApprovalCustomAction({
      registry,
      environmentId: ENV_A,
      item: openItem,
      action: "approve",
      execute: async () => {
        throw new GovernanceMergeNotReadyError({
          threadId: THREAD_1,
          prUrl,
          reasons: ["Checks are still running."],
        });
      },
      fallbackError: "Fallback.",
    });
    expect(notReady).toEqual({ kind: "failed", cause: "Checks are still running." });
  });
});

describe("showsViewMergeRulesAction", () => {
  it("shows only for a confirmed Owner from the newest Constitution or summary and never for Orch or capping-Owner causes", () => {
    expect(
      showsViewMergeRulesAction({
        constitution: { threadRole: "owner", revision: 2 },
        causes: undefined,
      }),
    ).toBe(true);
    expect(
      showsViewMergeRulesAction({
        constitutionSummary: { threadRole: "owner", revision: 1 },
        causes: ["human_only_rule"],
      }),
    ).toBe(true);
    expect(
      showsViewMergeRulesAction({
        constitution: { threadRole: "owner", revision: 2 },
        constitutionSummary: { threadRole: "orch", revision: 3 },
      }),
    ).toBe(false);
    expect(
      showsViewMergeRulesAction({
        constitution: { threadRole: "owner", revision: 3 },
        constitutionSummary: { threadRole: "orch", revision: 2 },
      }),
    ).toBe(true);
    expect(
      showsViewMergeRulesAction({
        constitution: { threadRole: "orch", revision: 2 },
        constitutionSummary: { threadRole: "owner", revision: 1 },
      }),
    ).toBe(false);
    expect(showsViewMergeRulesAction({ constitution: null, constitutionSummary: null })).toBe(
      false,
    );
    expect(
      showsViewMergeRulesAction({
        constitution: { threadRole: "none", revision: 1 },
      }),
    ).toBe(false);
    expect(
      showsViewMergeRulesAction({
        constitution: { threadRole: "owner", revision: 2 },
        causes: ["orch_no_owner_approval"],
      }),
    ).toBe(false);
    expect(
      showsViewMergeRulesAction({
        constitution: { threadRole: "owner", revision: 2 },
        causes: ["capping_owner_approval"],
      }),
    ).toBe(false);
  });

  it("keeps Open computer settings independent of View merge rules in buildMergeApprovalCardModel", () => {
    const item = makeMergeItem({
      mergeApproval: {
        baseRef: "main",
        reasons: ["This Owner requires approval."],
        lastError: "Pause main merges is on.",
        lastErrorCode: "main_merges_paused",
      },
    });
    const unknownRoleModel = buildMergeApprovalCardModel({
      item,
      canDecide: true,
    });
    expect(unknownRoleModel?.showViewMergeRules).toBe(false);
    expect(unknownRoleModel?.showOpenMergeRules).toBe(true);

    const ownerModel = buildMergeApprovalCardModel({
      item,
      canDecide: true,
      constitutionSummary: { threadRole: "owner", revision: 1 },
    });
    expect(ownerModel?.showViewMergeRules).toBe(true);
    expect(ownerModel?.showOpenMergeRules).toBe(true);

    const orchCauseModel = buildMergeApprovalCardModel({
      item: makeMergeItem({
        mergeApproval: {
          causes: [{ code: "orch_no_owner_approval", kind: "user_must_decide" }],
        },
      }),
      canDecide: true,
      constitutionSummary: { threadRole: "owner", revision: 1 },
    });
    expect(orchCauseModel?.showViewMergeRules).toBe(false);
  });
});

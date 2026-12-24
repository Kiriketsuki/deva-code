import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  CoordinatorQueueNotFoundError,
  EnvironmentId,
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
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildMergeApprovalCardModel,
  clearMergeApprovalOutcome,
  clearOutcomesForOpenMergeItems,
  compareMergeApprovalOrder,
  dismissMergeApprovalClosedNotice,
  extractConflictReason,
  hasCompleteMergeApproval,
  isAnyMergeApprovalId,
  isCoordinatorQueueNotFoundError,
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
  MERGE_RULES_BLOCK_CAUSE_CODES,
  mergeApprovalClosedNoticesAtom,
  mergeApprovalFromLegacy,
  mergeApprovalInFlightAtom,
  mergeApprovalLockKey,
  mergeApprovalOutcomesAtom,
  mergeApprovalsInFlightAtom,
  openNormalThreadQuestions,
  parseMergeApprovalNeedsYouId,
  reconcileMergeCardList,
  recordMergeApprovalOutcome,
  releaseMergeApprovalsOnSnapshot,
  runMergeApprovalExclusive,
  setMergeApprovalClosedNotice,
  shortCommitSha,
  shortRepositoryName,
  showsOpenMergeRulesAction,
  splitNeedsYouListItems,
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

function makeSnapshot(sequence: number): CoordinatorQueueSnapshot {
  return {
    sequence: NonNegativeInt.make(sequence),
    counts: {
      openNeedsYou: NonNegativeInt.make(0),
      openWaits: NonNegativeInt.make(0),
      activeDecisions: NonNegativeInt.make(0),
    },
    waits: [],
    needsYou: [],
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
      showSwitchAutonomous: false,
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
      canSwitchAutonomous: true,
      inFlight: { kind: "running", environmentId: ENV_A, action: "approve" },
    });
    expect(merging).toMatchObject({
      state: "running",
      primaryBusy: true,
      primaryDisabled: true,
      declineBusy: false,
      declineDisabled: true,
      showSwitchAutonomous: true,
      switchAutonomousDisabled: true,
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
    expect(mergeApprovalFromLegacy({ ...legacy, status: "approved" })).toBeNull();
    expect(mergeApprovalFromLegacy({ ...legacy, prUrl: "https://example.com/not-gh" })).toBeNull();
  });

  it("removes complete merge approvals from openNormalThreadQuestions while keeping normal and incomplete items", () => {
    const merge = makeMergeItem();
    const incomplete = makeMergeItem({ id: "merge-approval:incomplete", omitMergeApproval: true });
    const question = makeQuestionItem("q-1");
    const open = openNormalThreadQuestions([merge, incomplete, question], THREAD_1);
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

    const initial = reconcileMergeCardList(
      [],
      [
        { environmentId: ENV_A, item: second },
        { environmentId: ENV_A, item: first },
      ],
      new Map(),
    );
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
    const afterFailureAndNewcomer = reconcileMergeCardList(
      initial,
      [
        { environmentId: ENV_A, item: second },
        { environmentId: ENV_A, item: firstFailed },
        { environmentId: ENV_A, item: third },
      ],
      new Map(),
    );
    expect(afterFailureAndNewcomer.map((entry) => entry.item.mergeApproval.approvalId)).toEqual([
      "a-old",
      "b-new",
      "c-earlier",
    ]);

    // First merges and leaves the open snapshot: it stays in slot 0 as closed, and openMergeCount drops to 2.
    const outcomes = new Map([
      [mergeApprovalLockKey(ENV_A, "a-old"), { outcome: "merged" as const, cause: null }],
    ]);
    const afterMerge = reconcileMergeCardList(
      afterFailureAndNewcomer,
      [
        { environmentId: ENV_A, item: second },
        { environmentId: ENV_A, item: third },
      ],
      outcomes,
    );
    expect(afterMerge.map((entry) => entry.item.mergeApproval.approvalId)).toEqual([
      "a-old",
      "b-new",
      "c-earlier",
    ]);
    expect(afterMerge[0]).toMatchObject({
      live: false,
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

  it("stores and dismisses closed notices and records outcomes", () => {
    const registry = AtomRegistry.make();
    using _dispose = { [Symbol.dispose]: () => registry.dispose() };
    const key = mergeApprovalLockKey(ENV_A, "appr-1");
    const item = makeMergeItem() as MergeApprovalNeedsYouItem;

    setMergeApprovalClosedNotice(registry, {
      key,
      environmentId: ENV_A,
      item,
      cause: "This pull request has new commits.",
    });
    expect(registry.get(mergeApprovalClosedNoticesAtom).get(key)?.cause).toBe(
      "This pull request has new commits.",
    );
    dismissMergeApprovalClosedNotice(registry, key);
    expect(registry.get(mergeApprovalClosedNoticesAtom).has(key)).toBe(false);

    recordMergeApprovalOutcome(registry, key, { outcome: "not_merged", cause: "Paused." });
    expect(registry.get(mergeApprovalOutcomesAtom).get(key)).toEqual({
      outcome: "not_merged",
      cause: "Paused.",
    });

    // Seeing an open item clears any stale not_merged outcome so a later GitHub merge never revives it.
    clearOutcomesForOpenMergeItems(registry, ENV_A, [item]);
    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);

    // Starting a new try also clears any earlier recorded outcome.
    recordMergeApprovalOutcome(registry, key, { outcome: "declined", cause: null });
    clearMergeApprovalOutcome(registry, key);
    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);
  });

  it("does not revive a paused failure after the pull request later merges on GitHub", async () => {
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

    // Step 1: list shows open card.
    const list1 = reconcileMergeCardList(
      [],
      [{ environmentId: ENV_A, item: openItem }],
      registry.get(mergeApprovalOutcomesAtom),
    );
    // Step 2: user taps and gets paused failure, card stays open, stale outcome is cleared when open.
    recordMergeApprovalOutcome(registry, key, {
      outcome: "not_merged",
      cause: "Pause main merges is on.",
    });
    clearOutcomesForOpenMergeItems(registry, ENV_A, [pausedItem]);
    const list2 = reconcileMergeCardList(
      list1,
      [{ environmentId: ENV_A, item: pausedItem }],
      registry.get(mergeApprovalOutcomesAtom),
    );
    expect(list2[0]).toMatchObject({ live: true, closedOutcome: null });

    // Step 3: somebody merges the PR on GitHub, item leaves the open list.
    const list3 = reconcileMergeCardList(list2, [], registry.get(mergeApprovalOutcomesAtom));
    expect(list3[0]).toMatchObject({ live: false, closedOutcome: "closed", closedCause: null });

    // Starting a new try on another item also clears any prior outcome.
    recordMergeApprovalOutcome(registry, key, { outcome: "not_merged", cause: "Old cause." });
    await runMergeApprovalExclusive(registry, ENV_A, "appr-1", "approve", async () => ({
      result: "ok",
    }));
    expect(registry.get(mergeApprovalOutcomesAtom).has(key)).toBe(false);
  });
});

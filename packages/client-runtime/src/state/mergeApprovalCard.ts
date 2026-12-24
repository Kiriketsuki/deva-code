import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  CoordinatorQueueNotFoundError,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouMergeApproval,
  type CoordinatorQueueSnapshot,
  type EnvironmentId,
  type GovernanceMergeApproval,
  type MergeBlockCauseCode,
  type ThreadId,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { isSafeExternalUrl, type ScopedCoordinatorNeedsYouItem } from "./coordinatorQueueItems.ts";
import { openThreadQuestions } from "./coordinatorQueues.ts";

const MERGE_APPROVAL_NEEDS_YOU_PREFIX = "merge-approval:";
export const MERGE_APPROVAL_APPROVE_OPTION_ID = "approve_once";
export const MERGE_APPROVAL_DECLINE_OPTION_ID = "decline";

const GITHUB_PR_URL_PATTERN =
  /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;

const MAX_RECORDED_OUTCOMES = 200;

export const MERGE_RULES_BLOCK_CAUSE_CODES: ReadonlySet<MergeBlockCauseCode> = new Set([
  "main_merges_paused",
  "local_merge_guard_blocked",
  "no_trusted_check_app",
  "check_untrusted_source",
]);

export type MergeApprovalNeedsYouItem = CoordinatorNeedsYouItem & {
  readonly mergeApproval: CoordinatorNeedsYouMergeApproval;
};

export type MergeApprovalInFlightAction = "approve" | "decline" | "autonomous";

export type MergeApprovalInFlightEntry =
  | {
      readonly kind: "running";
      readonly environmentId: EnvironmentId;
      readonly action: MergeApprovalInFlightAction;
    }
  | {
      readonly kind: "connection_lost";
      readonly environmentId: EnvironmentId;
      readonly action: MergeApprovalInFlightAction;
      readonly seenSnapshots: ReadonlySet<CoordinatorQueueSnapshot>;
    };

export type MergeApprovalClosedOutcome =
  | "merged"
  | "approved"
  | "declined"
  | "not_merged"
  | "closed";

export interface MergeApprovalRecordedOutcome {
  readonly outcome: MergeApprovalClosedOutcome;
  readonly cause: string | null;
}

export interface MergeApprovalClosedNotice {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly item: MergeApprovalNeedsYouItem;
  readonly cause: string;
}

export type MergeApprovalCardState =
  | "ready"
  | "running"
  | "connection_lost"
  | "not_merged"
  | "closed";

export interface MergeApprovalCardModel {
  readonly approvalId: string;
  readonly needsYouId: CoordinatorNeedsYouId;
  readonly repository: string;
  readonly shortRepository: string;
  readonly prNumber: number;
  readonly prTitle: string;
  readonly prUrl: string;
  readonly canOpenPr: boolean;
  readonly baseRef: string;
  readonly headSha: string;
  readonly shortSha: string;
  readonly changedLines: number | null;
  readonly checksPassed: number | null;
  readonly checksTotal: number | null;
  readonly reasons: ReadonlyArray<string>;
  readonly state: MergeApprovalCardState;
  readonly runningAction: MergeApprovalInFlightAction | null;
  readonly connectionLost: boolean;
  readonly errorText: string | null;
  readonly closedOutcome: MergeApprovalClosedOutcome | null;
  readonly readOnly: boolean;
  readonly primaryAction: "approve_merge" | "try_again" | null;
  readonly primaryBusy: boolean;
  readonly primaryDisabled: boolean;
  readonly showDecline: boolean;
  readonly declineBusy: boolean;
  readonly declineDisabled: boolean;
  readonly showOpenMergeRules: boolean;
  readonly showOpenPr: boolean;
  readonly showSwitchAutonomous: boolean;
  readonly switchAutonomousDisabled: boolean;
  readonly showDismissNotice: boolean;
}

export interface BuildMergeApprovalCardModelInput {
  readonly item: CoordinatorNeedsYouItem;
  readonly inFlight?: MergeApprovalInFlightEntry | null | undefined;
  readonly canDecide: boolean;
  readonly canSwitchAutonomous?: boolean | undefined;
  readonly localError?: string | null | undefined;
  readonly closedOutcome?: MergeApprovalClosedOutcome | null | undefined;
  readonly closedCause?: string | null | undefined;
  readonly dismissible?: boolean | undefined;
}

export interface MergeCardListEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly item: MergeApprovalNeedsYouItem;
  readonly live: boolean;
  readonly closedOutcome: MergeApprovalClosedOutcome | null;
  readonly closedCause: string | null;
}

const isConflictError = Schema.is(CoordinatorQueueConflictError);
const isNotFoundError = Schema.is(CoordinatorQueueNotFoundError);

export function parseMergeApprovalNeedsYouId(id: string): string | null {
  if (!id.startsWith(MERGE_APPROVAL_NEEDS_YOU_PREFIX)) return null;
  const approvalId = id.slice(MERGE_APPROVAL_NEEDS_YOU_PREFIX.length).trim();
  return approvalId.length > 0 ? approvalId : null;
}

export function isAnyMergeApprovalId(id: string): boolean {
  return parseMergeApprovalNeedsYouId(id) !== null;
}

export function mergeApprovalLockKey(environmentId: EnvironmentId, approvalId: string): string {
  return JSON.stringify([environmentId, approvalId]);
}

export function hasCompleteMergeApproval(
  item: CoordinatorNeedsYouItem,
): item is MergeApprovalNeedsYouItem {
  const details = item.mergeApproval;
  if (details === undefined) return false;
  return (
    details.approvalId.trim().length > 0 &&
    details.repository.trim().length > 0 &&
    details.prUrl.trim().length > 0 &&
    details.baseRef.trim().length > 0 &&
    details.headSha.trim().length > 0 &&
    details.prNumber > 0
  );
}

export function shortRepositoryName(repository: string): string {
  const trimmed = repository.trim().replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function shortCommitSha(headSha: string): string {
  return headSha.trim().slice(0, 7);
}

/** Shows "Open Merge rules" only from `lastErrorCode`, never from `causes` or error text. */
export function showsOpenMergeRulesAction(
  lastErrorCode: MergeBlockCauseCode | null | undefined,
): boolean {
  return lastErrorCode != null && MERGE_RULES_BLOCK_CAUSE_CODES.has(lastErrorCode);
}

export function extractConflictReason(error: unknown): string | null {
  if (!isConflictError(error)) return null;
  const reason = error.reason.trim();
  return reason.length > 0 ? reason : null;
}

export function isCoordinatorQueueNotFoundError(error: unknown): boolean {
  return isNotFoundError(error);
}

export function buildMergeApprovalCardModel(
  input: BuildMergeApprovalCardModelInput,
): MergeApprovalCardModel | null {
  const { item } = input;
  if (!hasCompleteMergeApproval(item)) return null;
  const details = item.mergeApproval;
  const canOpenPr = isSafeExternalUrl(details.prUrl);
  const baseFacts = {
    approvalId: details.approvalId,
    needsYouId: item.id,
    repository: details.repository,
    shortRepository: shortRepositoryName(details.repository),
    prNumber: details.prNumber,
    prTitle: details.prTitle,
    prUrl: details.prUrl,
    canOpenPr,
    baseRef: details.baseRef,
    headSha: details.headSha,
    shortSha: shortCommitSha(details.headSha),
    changedLines: details.changedLines ?? null,
    checksPassed: details.checksPassed ?? null,
    checksTotal: details.checksTotal ?? null,
    reasons: details.reasons,
  };

  const trimmedLocalError = input.localError?.trim() || null;
  const serverError = details.lastError?.trim() || null;
  const hasExplicitClosed = input.closedOutcome != null;
  const isClosed = hasExplicitClosed || item.status !== "open";

  if (isClosed) {
    const note = item.humanNote?.trim() || null;
    // Only a confirmed success from this app may report "merged". Server "resolved" also covers "approved".
    const closedOutcome: MergeApprovalClosedOutcome =
      input.closedOutcome ??
      (note !== null
        ? "closed"
        : item.chosenOptionId === MERGE_APPROVAL_APPROVE_OPTION_ID
          ? "approved"
          : item.chosenOptionId === MERGE_APPROVAL_DECLINE_OPTION_ID
            ? "declined"
            : "closed");
    const closedErrorText =
      input.closedCause?.trim() ||
      (closedOutcome === "closed" || closedOutcome === "not_merged" ? note : null);
    return {
      ...baseFacts,
      state: "closed",
      runningAction: null,
      connectionLost: false,
      errorText: closedErrorText,
      closedOutcome,
      readOnly: false,
      primaryAction: null,
      primaryBusy: false,
      primaryDisabled: true,
      showDecline: false,
      declineBusy: false,
      declineDisabled: true,
      showOpenMergeRules: false,
      showOpenPr: canOpenPr,
      showSwitchAutonomous: false,
      switchAutonomousDisabled: true,
      showDismissNotice: input.dismissible === true,
    };
  }

  const effectiveErrorText = trimmedLocalError ?? serverError;
  // A local error arrives before the snapshot, so it carries no structured error code yet.
  const effectiveErrorCode = trimmedLocalError !== null ? null : (details.lastErrorCode ?? null);
  const primaryAction: "approve_merge" | "try_again" =
    effectiveErrorText !== null ? "try_again" : "approve_merge";
  const showSwitchAutonomous = input.canSwitchAutonomous !== undefined;

  if (input.inFlight?.kind === "running") {
    const action = input.inFlight.action;
    return {
      ...baseFacts,
      state: "running",
      runningAction: action,
      connectionLost: false,
      errorText: effectiveErrorText,
      closedOutcome: null,
      readOnly: false,
      primaryAction,
      primaryBusy: action === "approve" || action === "autonomous",
      primaryDisabled: true,
      showDecline: true,
      declineBusy: action === "decline",
      declineDisabled: true,
      showOpenMergeRules: false,
      showOpenPr: canOpenPr,
      showSwitchAutonomous,
      switchAutonomousDisabled: true,
      showDismissNotice: false,
    };
  }

  if (input.inFlight?.kind === "connection_lost") {
    return {
      ...baseFacts,
      state: "connection_lost",
      runningAction: input.inFlight.action,
      connectionLost: true,
      errorText: null,
      closedOutcome: null,
      readOnly: false,
      primaryAction,
      primaryBusy: false,
      primaryDisabled: true,
      showDecline: true,
      declineBusy: false,
      declineDisabled: true,
      showOpenMergeRules: false,
      showOpenPr: canOpenPr,
      showSwitchAutonomous,
      switchAutonomousDisabled: true,
      showDismissNotice: false,
    };
  }

  const readOnly = !input.canDecide;
  const isNotMerged = effectiveErrorText !== null;
  return {
    ...baseFacts,
    state: isNotMerged ? "not_merged" : "ready",
    runningAction: null,
    connectionLost: false,
    errorText: effectiveErrorText,
    closedOutcome: null,
    readOnly,
    primaryAction,
    primaryBusy: false,
    primaryDisabled: readOnly,
    showDecline: true,
    declineBusy: false,
    declineDisabled: readOnly,
    showOpenMergeRules: isNotMerged && showsOpenMergeRulesAction(effectiveErrorCode),
    showOpenPr: canOpenPr,
    showSwitchAutonomous,
    switchAutonomousDisabled: input.canSwitchAutonomous !== true,
    showDismissNotice: false,
  };
}

/** Adapts a legacy pending approval from a server older than PR 397 into the same card model. */
export function mergeApprovalFromLegacy(
  approval: GovernanceMergeApproval,
): MergeApprovalNeedsYouItem | null {
  const details = approval.mainRequest;
  if (details === undefined || approval.status !== "pending") return null;
  const match = GITHUB_PR_URL_PATTERN.exec(approval.prUrl.trim());
  const repository = match?.[1] ?? "";
  const prNumber = details.prNumber > 0 ? details.prNumber : Number(match?.[2] ?? 0);
  if (repository.length === 0 || !Number.isInteger(prNumber) || prNumber <= 0) return null;

  const shortRepo = shortRepositoryName(repository);
  const needsYouId = CoordinatorNeedsYouId.make(`${MERGE_APPROVAL_NEEDS_YOU_PREFIX}${approval.id}`);
  const item: MergeApprovalNeedsYouItem = {
    id: needsYouId,
    threadId: approval.threadId,
    projectId: null,
    title: `Merge #${prNumber} into ${approval.baseRef}, ${shortRepo}`,
    summary: "",
    category: "risk",
    priority: "high",
    options: [
      { id: MERGE_APPROVAL_APPROVE_OPTION_ID, label: "Approve once", tone: "primary" },
      { id: MERGE_APPROVAL_DECLINE_OPTION_ID, label: "Decline", tone: "danger" },
    ],
    dedupeKey: `${MERGE_APPROVAL_NEEDS_YOU_PREFIX}${approval.id}`,
    revision: PositiveInt.make(1),
    allowCustomAnswer: false,
    defaultTaken: null,
    visualArtifact: null,
    mergeApproval: {
      approvalId: approval.id,
      prUrl: approval.prUrl,
      repository,
      prNumber: NonNegativeInt.make(prNumber),
      prTitle: details.prTitle,
      baseRef: approval.baseRef,
      headSha: approval.headSha,
      changedLines: details.changedLines,
      ...(details.checksPassed === undefined ? {} : { checksPassed: details.checksPassed }),
      ...(details.checksTotal === undefined ? {} : { checksTotal: details.checksTotal }),
      reasons: [...details.reasons],
      ...(details.causes === undefined ? {} : { causes: [...details.causes] }),
      lastError: null,
      lastErrorCode: null,
    },
    status: "open",
    chosenOptionId: null,
    humanNote: null,
    steerStatus: "none",
    steerDelivery: null,
    steerRunId: null,
    steerError: null,
    createdAt: IsoDateTime.make(approval.createdAt),
    updatedAt: IsoDateTime.make(approval.createdAt),
    resolvedAt: null,
  };
  return hasCompleteMergeApproval(item) ? item : null;
}

/** Fixed order for merge cards: oldest `createdAt` first, then id, so failures never move a card. */
export function compareMergeApprovalOrder(
  left: Pick<ScopedCoordinatorNeedsYouItem, "environmentId" | "item">,
  right: Pick<ScopedCoordinatorNeedsYouItem, "environmentId" | "item">,
): number {
  if (left.item.createdAt !== right.item.createdAt) {
    return left.item.createdAt < right.item.createdAt ? -1 : 1;
  }
  const idDiff = left.item.id.localeCompare(right.item.id);
  if (idDiff !== 0) return idDiff;
  return left.environmentId.localeCompare(right.environmentId);
}

/**
 * Keeps every shown merge card in its slot until the user leaves the list.
 * Closed items stay in place with their result. New open merges append at the end.
 */
export function reconcileMergeCardList(
  previous: ReadonlyArray<MergeCardListEntry>,
  allItems: ReadonlyArray<ScopedCoordinatorNeedsYouItem>,
  outcomes: ReadonlyMap<string, MergeApprovalRecordedOutcome>,
): ReadonlyArray<MergeCardListEntry> {
  const liveOpenByKey = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly item: MergeApprovalNeedsYouItem }
  >();
  const resolvedByKey = new Map<string, MergeApprovalNeedsYouItem>();

  for (const entry of allItems) {
    if (!hasCompleteMergeApproval(entry.item)) continue;
    const key = mergeApprovalLockKey(entry.environmentId, entry.item.mergeApproval.approvalId);
    if (entry.item.status === "open") {
      liveOpenByKey.set(key, { environmentId: entry.environmentId, item: entry.item });
    } else {
      resolvedByKey.set(key, entry.item);
    }
  }

  const next: Array<MergeCardListEntry> = [];
  const seenKeys = new Set<string>();

  for (const prior of previous) {
    seenKeys.add(prior.key);
    const live = liveOpenByKey.get(prior.key);
    if (live !== undefined) {
      next.push({
        key: prior.key,
        environmentId: live.environmentId,
        item: live.item,
        live: true,
        closedOutcome: null,
        closedCause: null,
      });
      continue;
    }
    const resolvedItem = resolvedByKey.get(prior.key);
    const recorded = outcomes.get(prior.key);
    if (!prior.live && prior.closedOutcome !== null) {
      next.push(
        recorded !== undefined && prior.closedOutcome === "closed"
          ? {
              ...prior,
              item: resolvedItem ?? prior.item,
              closedOutcome: recorded.outcome,
              closedCause: recorded.cause,
            }
          : prior,
      );
      continue;
    }
    const resolvedNote = resolvedItem?.humanNote?.trim() || null;
    const closedOutcome: MergeApprovalClosedOutcome =
      recorded?.outcome ??
      (resolvedNote !== null
        ? "closed"
        : resolvedItem?.chosenOptionId === MERGE_APPROVAL_APPROVE_OPTION_ID
          ? "approved"
          : resolvedItem?.chosenOptionId === MERGE_APPROVAL_DECLINE_OPTION_ID
            ? "declined"
            : "closed");
    const closedCause = recorded?.cause ?? (closedOutcome === "closed" ? resolvedNote : null);
    next.push({
      key: prior.key,
      environmentId: prior.environmentId,
      item: resolvedItem ?? prior.item,
      live: false,
      closedOutcome,
      closedCause,
    });
  }

  const newcomers: Array<{
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly item: MergeApprovalNeedsYouItem;
  }> = [];
  for (const [key, entry] of liveOpenByKey) {
    if (!seenKeys.has(key)) newcomers.push({ key, ...entry });
  }
  newcomers.sort(compareMergeApprovalOrder);
  for (const newcomer of newcomers) {
    next.push({
      key: newcomer.key,
      environmentId: newcomer.environmentId,
      item: newcomer.item,
      live: true,
      closedOutcome: null,
      closedCause: null,
    });
  }

  return next;
}

export function splitNeedsYouListItems(
  items: ReadonlyArray<ScopedCoordinatorNeedsYouItem>,
  mergeEntries: ReadonlyArray<MergeCardListEntry>,
  showResolved: boolean,
): {
  readonly merges: ReadonlyArray<MergeCardListEntry>;
  readonly openMergeCount: number;
  readonly others: ReadonlyArray<ScopedCoordinatorNeedsYouItem>;
} {
  const mergeKeys = new Set(mergeEntries.map((entry) => entry.key));
  const others = items.filter((entry) => {
    if (!showResolved && entry.item.status !== "open") return false;
    if (hasCompleteMergeApproval(entry.item)) {
      const key = mergeApprovalLockKey(entry.environmentId, entry.item.mergeApproval.approvalId);
      if (mergeKeys.has(key)) return false;
    }
    return true;
  });
  const openMergeCount = mergeEntries.filter(
    (entry) => entry.live && entry.item.status === "open",
  ).length;
  return { merges: mergeEntries, openMergeCount, others };
}

/** Filters complete merge approvals out of thread question forms so "Send answers" never merges. */
export function openNormalThreadQuestions(
  items: readonly CoordinatorNeedsYouItem[],
  threadId: ThreadId,
) {
  return openThreadQuestions(
    items.filter((item) => !hasCompleteMergeApproval(item)),
    threadId,
  );
}

// Registry-scoped state shared by every card of the same approval across the app.
export const mergeApprovalsInFlightAtom = Atom.make<
  ReadonlyMap<string, MergeApprovalInFlightEntry>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("merge-approvals-in-flight"));

export const mergeApprovalInFlightAtom = Atom.family((key: string) =>
  Atom.make((get) => get(mergeApprovalsInFlightAtom).get(key) ?? null),
);

/** Holds refused-tap notices outside lists so the user still reads the cause after closure. */
export const mergeApprovalClosedNoticesAtom = Atom.make<
  ReadonlyMap<string, MergeApprovalClosedNotice>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("merge-approval-closed-notices"));

/** Records terminal outcomes so a mounted list shows "Merged", "Declined", or the server cause. */
export const mergeApprovalOutcomesAtom = Atom.make<
  ReadonlyMap<string, MergeApprovalRecordedOutcome>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("merge-approval-outcomes"));

export function recordMergeApprovalOutcome(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  outcome: MergeApprovalRecordedOutcome,
): void {
  const current = registry.get(mergeApprovalOutcomesAtom);
  const next = new Map(current);
  next.delete(key);
  next.set(key, outcome);
  while (next.size > MAX_RECORDED_OUTCOMES) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  registry.set(mergeApprovalOutcomesAtom, next);
}

export function clearMergeApprovalOutcome(registry: AtomRegistry.AtomRegistry, key: string): void {
  const current = registry.get(mergeApprovalOutcomesAtom);
  if (!current.has(key)) return;
  const next = new Map(current);
  next.delete(key);
  registry.set(mergeApprovalOutcomesAtom, next);
}

/** Clears stale recorded outcomes when those approvals appear open again in a snapshot. */
export function clearOutcomesForOpenMergeItems(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  items: ReadonlyArray<CoordinatorNeedsYouItem>,
): void {
  const current = registry.get(mergeApprovalOutcomesAtom);
  if (current.size === 0) return;
  let changed = false;
  const next = new Map(current);
  for (const item of items) {
    if (item.status !== "open" || !hasCompleteMergeApproval(item)) continue;
    const key = mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId);
    if (next.get(key)?.outcome === "not_merged") {
      next.delete(key);
      changed = true;
    }
  }
  if (changed) registry.set(mergeApprovalOutcomesAtom, next);
}

export function setMergeApprovalClosedNotice(
  registry: AtomRegistry.AtomRegistry,
  notice: MergeApprovalClosedNotice,
): void {
  const next = new Map(registry.get(mergeApprovalClosedNoticesAtom));
  next.set(notice.key, notice);
  registry.set(mergeApprovalClosedNoticesAtom, next);
}

export function dismissMergeApprovalClosedNotice(
  registry: AtomRegistry.AtomRegistry,
  key: string,
): void {
  const current = registry.get(mergeApprovalClosedNoticesAtom);
  if (!current.has(key)) return;
  const next = new Map(current);
  next.delete(key);
  registry.set(mergeApprovalClosedNoticesAtom, next);
}

/** Releases connection-lost locks once a fresh server snapshot arrives after reconnect. */
export function releaseMergeApprovalsOnSnapshot(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  snapshot: CoordinatorQueueSnapshot | null,
): void {
  if (snapshot === null) return;
  const current = registry.get(mergeApprovalsInFlightAtom);
  let changed = false;
  const next = new Map(current);
  for (const [key, entry] of current) {
    if (
      entry.kind === "connection_lost" &&
      entry.environmentId === environmentId &&
      !entry.seenSnapshots.has(snapshot)
    ) {
      next.delete(key);
      changed = true;
    }
  }
  if (changed) registry.set(mergeApprovalsInFlightAtom, next);
}

export interface ExclusiveMergeRunOutcome<A> {
  readonly result: A;
  readonly connectionLost?: {
    readonly seenSnapshots: ReadonlyArray<CoordinatorQueueSnapshot>;
  };
}

/** Runs one action at a time for an approval across every card. Double taps do nothing. */
export async function runMergeApprovalExclusive<A>(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  approvalId: string,
  action: MergeApprovalInFlightAction,
  work: () => Promise<ExclusiveMergeRunOutcome<A>>,
): Promise<{ readonly executed: false } | { readonly executed: true; readonly result: A }> {
  const key = mergeApprovalLockKey(environmentId, approvalId);
  const current = registry.get(mergeApprovalsInFlightAtom);
  if (current.has(key)) return { executed: false };
  const running = new Map(current);
  running.set(key, { kind: "running", environmentId, action });
  registry.set(mergeApprovalsInFlightAtom, running);
  clearMergeApprovalOutcome(registry, key);

  let keepConnectionLost: ReadonlyArray<CoordinatorQueueSnapshot> | undefined;
  try {
    const outcome = await work();
    keepConnectionLost = outcome.connectionLost?.seenSnapshots;
    return { executed: true, result: outcome.result };
  } finally {
    const latest = new Map(registry.get(mergeApprovalsInFlightAtom));
    if (keepConnectionLost !== undefined) {
      latest.set(key, {
        kind: "connection_lost",
        environmentId,
        action,
        seenSnapshots: new Set(keepConnectionLost),
      });
    } else {
      latest.delete(key);
    }
    registry.set(mergeApprovalsInFlightAtom, latest);
  }
}

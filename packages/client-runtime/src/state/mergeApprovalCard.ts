import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  CoordinatorQueueNotFoundError,
  GovernanceApprovalRequiredError,
  GovernanceMergeDeniedError,
  GovernanceMergeNotReadyError,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouMergeApproval,
  type CoordinatorQueueSnapshot,
  type CoordinatorSteerStatus,
  type EnvironmentId,
  type GovernanceMergeApproval,
  type MergeBlockCauseCode,
  type ThreadId,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { hasConstitutionProposal } from "./constitutionProposal.ts";
import { isSafeExternalUrl, type ScopedCoordinatorNeedsYouItem } from "./coordinatorQueueItems.ts";
import {
  openThreadQuestions,
  type CoordinatorQueuesEnvironmentSnapshot,
} from "./coordinatorQueues.ts";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "./runtime.ts";

const MERGE_APPROVAL_NEEDS_YOU_PREFIX = "merge-approval:";
export const MERGE_APPROVAL_APPROVE_OPTION_ID = "approve_once";
export const MERGE_APPROVAL_DECLINE_OPTION_ID = "decline";

const GITHUB_PR_URL_PATTERN =
  /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;

const MAX_RECORDED_OUTCOMES = 200;
const MAX_OBSERVED_SNAPSHOTS_PER_ENV = 32;
export const MERGE_ACTION_SETTLE_MS = 500;

const defaultMergeGuardClock = (): number => Effect.runSync(Clock.currentTimeMillis);
let mergeGuardClock: () => number = defaultMergeGuardClock;

export function nowForMergeGuard(): number {
  return mergeGuardClock();
}

/** Overrides the clock used by the merge tap guard in tests. Returns a restore callback. */
export function setMergeGuardClockForTesting(clock: (() => number) | null): () => void {
  const previous = mergeGuardClock;
  mergeGuardClock = clock ?? defaultMergeGuardClock;
  return () => {
    mergeGuardClock = previous;
  };
}

export interface MergeActionTapGuard {
  readonly bump: (now?: number) => void;
  readonly syncKeys: (signature: string, now?: number) => void;
  readonly isBlocked: (now?: number) => boolean;
  readonly beginPress: (now?: number, externalBlocked?: boolean) => boolean;
  readonly cancelPress: () => void;
  readonly allowPressAction: (now?: number, externalBlocked?: boolean) => boolean;
}

/**
 * Ignores decision presses for 500 ms after a card appears, moves, or shifts in its list.
 * A press that starts during the window does nothing even if it finishes after 500 ms.
 */
export function createMergeActionTapGuard(
  initialNow: number = nowForMergeGuard(),
  windowMs: number = MERGE_ACTION_SETTLE_MS,
): MergeActionTapGuard {
  let blockedUntil = initialNow + windowMs;
  let startedBlockedUntil: number | null = null;
  let lastKeys: string | null = null;
  const bump = (now = nowForMergeGuard()) => {
    blockedUntil = Math.max(blockedUntil, now + windowMs);
  };
  return {
    bump,
    syncKeys(signature, now = nowForMergeGuard()) {
      if (lastKeys !== null && lastKeys !== signature) {
        bump(now);
      }
      lastKeys = signature;
    },
    isBlocked(now = nowForMergeGuard()) {
      return now < blockedUntil;
    },
    beginPress(now = nowForMergeGuard(), externalBlocked = false) {
      const blocked = now < blockedUntil || externalBlocked;
      startedBlockedUntil = blocked ? Math.max(blockedUntil + windowMs, now + windowMs * 2) : null;
      return !blocked;
    },
    cancelPress() {
      startedBlockedUntil = null;
    },
    allowPressAction(now = nowForMergeGuard(), externalBlocked = false) {
      const blockedUntilPress = startedBlockedUntil;
      startedBlockedUntil = null;
      if (blockedUntilPress !== null && now < blockedUntilPress) return false;
      return now >= blockedUntil && !externalBlocked;
    },
  };
}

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
      readonly threadId?: ThreadId | undefined;
      readonly action: MergeApprovalInFlightAction;
    }
  | {
      readonly kind: "connection_lost";
      readonly environmentId: EnvironmentId;
      readonly threadId?: ThreadId | undefined;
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
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly outcome: MergeApprovalClosedOutcome;
  readonly cause: string | null;
  /** Snapshot objects already seen when a refusal arrived before the server's push. */
  readonly pendingSnapshots?: ReadonlySet<CoordinatorQueueSnapshot> | null | undefined;
}

export interface MergeApprovalClosedNotice {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly item: MergeApprovalNeedsYouItem;
  readonly cause: string;
}

export interface LegacyApprovedUnmergedEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly approval: GovernanceMergeApproval;
  readonly cause: string | null;
}

export type MergeApprovalCardState =
  | "ready"
  | "running"
  | "connection_lost"
  | "not_merged"
  | "offline"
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
  readonly offline: boolean;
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
  readonly openMergeRulesDisabled: boolean;
  readonly showViewMergeRules: boolean;
  readonly viewMergeRulesDisabled: boolean;
  readonly showOpenPr: boolean;
  readonly showSwitchAutonomous: boolean;
  readonly switchAutonomousDisabled: boolean;
  readonly showDismissNotice: boolean;
}

export interface ViewMergeRulesRoleSource {
  readonly threadRole: string;
  readonly revision: number;
}

export interface BuildMergeApprovalCardModelInput {
  readonly item: CoordinatorNeedsYouItem;
  readonly inFlight?: MergeApprovalInFlightEntry | null | undefined;
  readonly canDecide: boolean;
  readonly canSwitchAutonomous?: boolean | undefined;
  readonly constitution?: ViewMergeRulesRoleSource | null | undefined;
  readonly constitutionSummary?: ViewMergeRulesRoleSource | null | undefined;
  readonly offline?: boolean | undefined;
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
  readonly offline: boolean;
  readonly closedOutcome: MergeApprovalClosedOutcome | null;
  readonly closedCause: string | null;
}

export interface ReconcileMergeCardListInput {
  readonly previous: ReadonlyArray<MergeCardListEntry>;
  readonly items: ReadonlyArray<ScopedCoordinatorNeedsYouItem>;
  readonly unfilteredSnapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>;
  readonly outcomes: ReadonlyMap<string, MergeApprovalRecordedOutcome>;
  readonly inFlight: ReadonlyMap<string, MergeApprovalInFlightEntry>;
}

export interface MergeApprovalDecisionFeedback {
  readonly outcome: "merged" | "declined";
  readonly steerStatus: CoordinatorSteerStatus;
  readonly prNumber: number;
  readonly baseRef: string;
}

export type MergeApprovalDecisionResult =
  | { readonly kind: "skipped" }
  | { readonly kind: "succeeded"; readonly feedback: MergeApprovalDecisionFeedback }
  | { readonly kind: "connection_lost" }
  | { readonly kind: "refused_closed"; readonly cause: string }
  | { readonly kind: "refused_open"; readonly cause: string };

export type MergeApprovalCustomActionResult =
  | { readonly kind: "skipped" }
  | { readonly kind: "succeeded"; readonly feedback: MergeApprovalDecisionFeedback }
  | { readonly kind: "failed"; readonly cause: string };

const isConflictError = Schema.is(CoordinatorQueueConflictError);
const isNotFoundError = Schema.is(CoordinatorQueueNotFoundError);
const isMergeDeniedError = Schema.is(GovernanceMergeDeniedError);
const isMergeNotReadyError = Schema.is(GovernanceMergeNotReadyError);
const isApprovalRequiredError = Schema.is(GovernanceApprovalRequiredError);

function joinNonEmptyReasons(reasons: ReadonlyArray<string> | undefined): string | null {
  if (reasons === undefined || reasons.length === 0) return null;
  const joined = reasons
    .map((reason) => reason.trim())
    .filter((reason) => reason.length > 0)
    .join(" ");
  return joined.length > 0 ? joined : null;
}

/**
 * Extracts a card-ready cause from a legacy merge error without repeating "Not merged:"
 * or agent-facing URL and prompt text from tagged error messages.
 */
export function extractMergeApprovalErrorCause(error: unknown): string | null {
  if (isMergeDeniedError(error) || isMergeNotReadyError(error) || isApprovalRequiredError(error)) {
    return joinNonEmptyReasons(error.reasons);
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return null;
}

const LEGACY_CLOSED_CAUSE_CODES: ReadonlySet<MergeBlockCauseCode> = new Set([
  "approval_mismatch",
  "approval_not_found",
  "approval_not_valid_for_main",
  "pr_already_merged",
  "pr_merged_other_commit",
  "pr_closed",
  "pr_head_changed",
  "pr_base_changed",
]);

const LEGACY_CLOSED_MESSAGE_PATTERN =
  /\b(expired|rejected|closed|already merged|not found|no longer|new commits|mismatch)\b/i;

/** True when a legacy merge refusal indicates the approval or PR is closed and cannot be retried. */
export function isLegacyApprovalClosedError(error: unknown): boolean {
  if (isNotFoundError(error)) return true;
  if (isMergeDeniedError(error)) {
    if (error.causes?.some((cause) => LEGACY_CLOSED_CAUSE_CODES.has(cause.code))) return true;
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return LEGACY_CLOSED_MESSAGE_PATTERN.test(message);
}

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

const NON_OWNER_VIEW_MERGE_RULES_CAUSES: ReadonlySet<MergeBlockCauseCode> = new Set([
  "orch_no_owner_approval",
  "capping_owner_approval",
]);

/** Shows "Open computer settings" only from `lastErrorCode`, never from `causes` or error text. */
export function showsOpenMergeRulesAction(
  lastErrorCode: MergeBlockCauseCode | null | undefined,
): boolean {
  return lastErrorCode != null && MERGE_RULES_BLOCK_CAUSE_CODES.has(lastErrorCode);
}

/**
 * Shows "View merge rules" only when the card's thread is a confirmed Owner in the newest
 * Constitution or summary the client has, and no Orch or capping-Owner cause applies.
 */
export function showsViewMergeRulesAction(input: {
  readonly constitution?: ViewMergeRulesRoleSource | null | undefined;
  readonly constitutionSummary?: ViewMergeRulesRoleSource | null | undefined;
  readonly causes?:
    | ReadonlyArray<MergeBlockCauseCode | { readonly code: MergeBlockCauseCode }>
    | null
    | undefined;
}): boolean {
  if (
    input.causes?.some((cause) =>
      NON_OWNER_VIEW_MERGE_RULES_CAUSES.has(typeof cause === "string" ? cause : cause.code),
    )
  ) {
    return false;
  }
  const { constitution, constitutionSummary } = input;
  const newest =
    constitution != null && constitutionSummary != null
      ? constitutionSummary.revision > constitution.revision
        ? constitutionSummary
        : constitution
      : (constitution ?? constitutionSummary ?? null);
  return newest?.threadRole === "owner";
}

export function extractConflictReason(error: unknown): string | null {
  if (!isConflictError(error)) return null;
  const reason = error.reason.trim();
  return reason.length > 0 ? reason : null;
}

export function isCoordinatorQueueNotFoundError(error: unknown): boolean {
  return isNotFoundError(error);
}

function closedOutcomeFromItem(item: CoordinatorNeedsYouItem): {
  readonly outcome: MergeApprovalClosedOutcome;
  readonly note: string | null;
} {
  const note = item.humanNote?.trim() || null;
  // Only a confirmed success from this app may report "merged". Server "resolved" also covers "approved".
  if (note !== null) return { outcome: "closed", note };
  if (item.chosenOptionId === MERGE_APPROVAL_APPROVE_OPTION_ID) {
    return { outcome: "approved", note: null };
  }
  if (item.chosenOptionId === MERGE_APPROVAL_DECLINE_OPTION_ID) {
    return { outcome: "declined", note: null };
  }
  return { outcome: "closed", note: null };
}

/** A resolved item with an approve choice or server note always overrides a recorded refusal. */
export function resolvedItemWinsOverRefusal(
  item: CoordinatorNeedsYouItem | null | undefined,
): boolean {
  if (item == null || item.status === "open") return false;
  return (
    item.chosenOptionId === MERGE_APPROVAL_APPROVE_OPTION_ID || Boolean(item.humanNote?.trim())
  );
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
  const effectiveErrorText = trimmedLocalError ?? serverError;
  // A local error arrives before the snapshot, so it carries no structured error code yet.
  const effectiveErrorCode = trimmedLocalError !== null ? null : (details.lastErrorCode ?? null);
  const primaryAction: "approve_merge" | "try_again" =
    effectiveErrorText !== null ? "try_again" : "approve_merge";
  const showSwitchAutonomous = input.canSwitchAutonomous !== undefined;
  const showViewMergeRules = showsViewMergeRulesAction({
    constitution: input.constitution,
    constitutionSummary: input.constitutionSummary,
    causes: details.causes,
  });
  const keepMergeRulesSlot =
    effectiveErrorText !== null && showsOpenMergeRulesAction(effectiveErrorCode);

  // While the approval lock is held, keep running or connection-lost state even if the snapshot removed the item.
  if (input.inFlight?.kind === "running") {
    const action = input.inFlight.action;
    return {
      ...baseFacts,
      state: "running",
      runningAction: action,
      connectionLost: false,
      offline: false,
      errorText: effectiveErrorText,
      closedOutcome: null,
      readOnly: false,
      primaryAction,
      primaryBusy: action === "approve" || action === "autonomous",
      primaryDisabled: true,
      showDecline: true,
      declineBusy: action === "decline",
      declineDisabled: true,
      showOpenMergeRules: keepMergeRulesSlot,
      openMergeRulesDisabled: true,
      showViewMergeRules,
      viewMergeRulesDisabled: true,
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
      offline: false,
      errorText: null,
      closedOutcome: null,
      readOnly: false,
      primaryAction,
      primaryBusy: false,
      primaryDisabled: true,
      showDecline: true,
      declineBusy: false,
      declineDisabled: true,
      showOpenMergeRules: keepMergeRulesSlot,
      openMergeRulesDisabled: true,
      showViewMergeRules,
      viewMergeRulesDisabled: true,
      showOpenPr: canOpenPr,
      showSwitchAutonomous,
      switchAutonomousDisabled: true,
      showDismissNotice: false,
    };
  }

  const hasExplicitClosed = input.closedOutcome != null;
  const isClosed = hasExplicitClosed || item.status !== "open";

  if (isClosed) {
    const derived = closedOutcomeFromItem(item);
    const resolvedOverridesRefusal =
      input.closedOutcome === "not_merged" && resolvedItemWinsOverRefusal(item);
    // Upgrade a generic "closed" outcome once the resolved item arrives with humanNote or chosenOptionId.
    const closedOutcome: MergeApprovalClosedOutcome =
      resolvedOverridesRefusal ||
      input.closedOutcome == null ||
      (input.closedOutcome === "closed" && !input.closedCause?.trim() && item.status !== "open")
        ? derived.outcome
        : input.closedOutcome;
    const closedErrorText = resolvedOverridesRefusal
      ? derived.note
      : input.closedCause?.trim() ||
        (closedOutcome === "closed" || closedOutcome === "not_merged" ? derived.note : null);
    return {
      ...baseFacts,
      state: "closed",
      runningAction: null,
      connectionLost: false,
      offline: false,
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
      openMergeRulesDisabled: true,
      showViewMergeRules: false,
      viewMergeRulesDisabled: true,
      showOpenPr: canOpenPr,
      showSwitchAutonomous: false,
      switchAutonomousDisabled: true,
      showDismissNotice: input.dismissible === true,
    };
  }

  if (input.offline === true) {
    return {
      ...baseFacts,
      state: "offline",
      runningAction: null,
      connectionLost: false,
      offline: true,
      errorText: effectiveErrorText,
      closedOutcome: null,
      readOnly: false,
      primaryAction,
      primaryBusy: false,
      primaryDisabled: true,
      showDecline: true,
      declineBusy: false,
      declineDisabled: true,
      showOpenMergeRules: keepMergeRulesSlot,
      openMergeRulesDisabled: false,
      showViewMergeRules,
      viewMergeRulesDisabled: false,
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
    offline: false,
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
    openMergeRulesDisabled: false,
    showViewMergeRules,
    viewMergeRulesDisabled: false,
    showOpenPr: canOpenPr,
    showSwitchAutonomous,
    switchAutonomousDisabled: input.canSwitchAutonomous !== true,
    showDismissNotice: false,
  };
}

/** Adapts a legacy approval from a server older than PR 397. Accepts `approved` only when remembered from this session. */
export function mergeApprovalFromLegacy(
  approval: GovernanceMergeApproval,
  options?: { readonly allowApproved?: boolean; readonly lastError?: string | null },
): MergeApprovalNeedsYouItem | null {
  const details = approval.mainRequest;
  const statusAllowed =
    approval.status === "pending" ||
    (options?.allowApproved === true && approval.status === "approved");
  if (details === undefined || !statusAllowed) {
    return null;
  }
  const match = GITHUB_PR_URL_PATTERN.exec(approval.prUrl.trim());
  const repository = match?.[1] ?? "";
  const prNumber = details.prNumber > 0 ? details.prNumber : Number(match?.[2] ?? 0);
  if (repository.length === 0 || !Number.isInteger(prNumber) || prNumber <= 0) return null;

  const needsYouId = CoordinatorNeedsYouId.make(`${MERGE_APPROVAL_NEEDS_YOU_PREFIX}${approval.id}`);
  const item: MergeApprovalNeedsYouItem = {
    id: needsYouId,
    threadId: approval.threadId,
    projectId: null,
    title: approval.id,
    summary: "",
    category: "risk",
    priority: "high",
    options: [],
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
      lastError: options?.lastError ?? null,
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
 * Closes a card only when its computer's unfiltered snapshot is present, is not a saved copy, and no
 * longer lists it open.
 */
export function reconcileMergeCardList(
  input: ReconcileMergeCardListInput,
): ReadonlyArray<MergeCardListEntry> {
  const { previous, items, unfilteredSnapshots, outcomes, inFlight } = input;
  const listedOpenByKey = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly item: MergeApprovalNeedsYouItem }
  >();
  const resolvedByKey = new Map<string, MergeApprovalNeedsYouItem>();

  for (const entry of items) {
    if (!hasCompleteMergeApproval(entry.item)) continue;
    const key = mergeApprovalLockKey(entry.environmentId, entry.item.mergeApproval.approvalId);
    if (entry.item.status === "open") {
      listedOpenByKey.set(key, { environmentId: entry.environmentId, item: entry.item });
    } else {
      resolvedByKey.set(key, entry.item);
    }
  }

  const onlineEnvs = new Set<EnvironmentId>();
  const unfilteredOpenByKey = new Map<string, MergeApprovalNeedsYouItem>();
  const staleEnvs = new Set<EnvironmentId>();
  for (const { environmentId, snapshot, stale } of unfilteredSnapshots) {
    (stale === true ? staleEnvs : onlineEnvs).add(environmentId);
    for (const item of snapshot.needsYou) {
      if (!hasCompleteMergeApproval(item)) continue;
      const key = mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId);
      if (item.status === "open") {
        unfilteredOpenByKey.set(key, item);
      } else if (!resolvedByKey.has(key)) {
        resolvedByKey.set(key, item);
      }
    }
  }

  const next: Array<MergeCardListEntry> = [];
  const seenKeys = new Set<string>();

  for (const prior of previous) {
    seenKeys.add(prior.key);
    const flight = inFlight.get(prior.key);
    const listedLive = listedOpenByKey.get(prior.key);
    const unfilteredOpen = unfilteredOpenByKey.get(prior.key);
    const resolvedItem = resolvedByKey.get(prior.key);
    const recorded = outcomes.get(prior.key);

    if (flight !== undefined) {
      next.push({
        key: prior.key,
        environmentId: prior.environmentId,
        item: listedLive?.item ?? unfilteredOpen ?? prior.item,
        live: true,
        offline: false,
        closedOutcome: null,
        closedCause: null,
      });
      continue;
    }

    // A confirmed merge or decline wins immediately even if the reply arrived before the snapshot push.
    if (recorded?.outcome === "merged" || recorded?.outcome === "declined") {
      next.push({
        key: prior.key,
        environmentId: prior.environmentId,
        item: resolvedItem ?? listedLive?.item ?? prior.item,
        live: false,
        offline: false,
        closedOutcome: recorded.outcome,
        closedCause: null,
      });
      continue;
    }

    const stale = staleEnvs.has(prior.environmentId);
    // A saved copy can be older than the close, so it never opens a closed card again.
    if (listedLive !== undefined && (prior.live || !stale)) {
      next.push({
        key: prior.key,
        environmentId: listedLive.environmentId,
        item: listedLive.item,
        live: true,
        offline: stale,
        closedOutcome: null,
        closedCause: null,
      });
      continue;
    }

    const effectiveRecorded =
      recorded?.outcome === "not_merged" && resolvedItemWinsOverRefusal(resolvedItem)
        ? undefined
        : recorded;

    if (!prior.live && prior.closedOutcome !== null) {
      if (prior.closedOutcome === "not_merged" && resolvedItemWinsOverRefusal(resolvedItem)) {
        const derived = closedOutcomeFromItem(resolvedItem!);
        next.push({
          ...prior,
          item: resolvedItem!,
          offline: false,
          closedOutcome: derived.outcome,
          closedCause: derived.note,
        });
      } else if (effectiveRecorded !== undefined && prior.closedOutcome === "closed") {
        next.push({
          ...prior,
          item: resolvedItem ?? prior.item,
          offline: false,
          closedOutcome: effectiveRecorded.outcome,
          closedCause: effectiveRecorded.cause,
        });
      } else if (resolvedItem !== undefined && prior.item !== resolvedItem) {
        const derived = closedOutcomeFromItem(resolvedItem);
        next.push({
          ...prior,
          item: resolvedItem,
          offline: false,
          closedOutcome: prior.closedOutcome === "closed" ? derived.outcome : prior.closedOutcome,
          closedCause:
            prior.closedOutcome === "closed"
              ? (prior.closedCause ?? derived.note)
              : prior.closedCause,
        });
      } else {
        next.push(prior);
      }
      continue;
    }

    // Computer went offline: keep the card in place, disabled, showing "Not connected".
    if (!onlineEnvs.has(prior.environmentId)) {
      next.push({
        key: prior.key,
        environmentId: prior.environmentId,
        item: prior.item,
        live: true,
        offline: true,
        closedOutcome: null,
        closedCause: null,
      });
      continue;
    }

    // Thread left the current group filter while the approval is still open on its computer.
    if (unfilteredOpen !== undefined) {
      next.push({
        key: prior.key,
        environmentId: prior.environmentId,
        item: unfilteredOpen,
        live: true,
        offline: false,
        closedOutcome: null,
        closedCause: null,
      });
      continue;
    }

    const derived = resolvedItem ? closedOutcomeFromItem(resolvedItem) : null;
    const closedOutcome: MergeApprovalClosedOutcome =
      effectiveRecorded?.outcome ?? derived?.outcome ?? "closed";
    const closedCause =
      effectiveRecorded?.cause ?? (closedOutcome === "closed" ? (derived?.note ?? null) : null);
    next.push({
      key: prior.key,
      environmentId: prior.environmentId,
      item: resolvedItem ?? prior.item,
      live: false,
      offline: false,
      closedOutcome,
      closedCause,
    });
  }

  const newcomers: Array<{
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly item: MergeApprovalNeedsYouItem;
  }> = [];
  for (const [key, entry] of listedOpenByKey) {
    if (!seenKeys.has(key)) newcomers.push({ key, ...entry });
  }
  newcomers.sort(compareMergeApprovalOrder);
  for (const newcomer of newcomers) {
    const recorded = outcomes.get(newcomer.key);
    const flight = inFlight.get(newcomer.key);
    if (
      flight === undefined &&
      (recorded?.outcome === "merged" || recorded?.outcome === "declined")
    ) {
      next.push({
        key: newcomer.key,
        environmentId: newcomer.environmentId,
        item: newcomer.item,
        live: false,
        offline: false,
        closedOutcome: recorded.outcome,
        closedCause: null,
      });
      continue;
    }
    next.push({
      key: newcomer.key,
      environmentId: newcomer.environmentId,
      item: newcomer.item,
      live: true,
      offline: flight === undefined && staleEnvs.has(newcomer.environmentId),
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

/** Leaves out complete merge approvals and proposals, so "Send answers" never merges or decides one. */
export function openNormalThreadQuestions(
  items: readonly CoordinatorNeedsYouItem[],
  threadId: ThreadId,
) {
  return openThreadQuestions(
    items.filter((item) => !hasCompleteMergeApproval(item) && !hasConstitutionProposal(item)),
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

/** Holds older-server approvals decided in this session whose merge failed so Try again skips decide. */
export const legacyApprovedUnmergedAtom = Atom.make<
  ReadonlyMap<string, LegacyApprovedUnmergedEntry>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("legacy-approved-unmerged"));

export function recordLegacyApprovedUnmerged(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  approval: GovernanceMergeApproval,
  cause: string | null,
): void {
  const key = mergeApprovalLockKey(environmentId, approval.id);
  const next = new Map(registry.get(legacyApprovedUnmergedAtom));
  next.set(key, {
    key,
    environmentId,
    approval: { ...approval, status: "approved" },
    cause,
  });
  registry.set(legacyApprovedUnmergedAtom, next);
}

export function clearLegacyApprovedUnmerged(
  registry: AtomRegistry.AtomRegistry,
  key: string,
): void {
  const current = registry.get(legacyApprovedUnmergedAtom);
  if (!current.has(key)) return;
  const next = new Map(current);
  next.delete(key);
  registry.set(legacyApprovedUnmergedAtom, next);
}

/** Selects legacy cards for an older server: pending approvals plus session-approved retries. */
export function selectLegacyMergeCards(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly snapshot: CoordinatorQueueSnapshot | null;
  readonly legacyRequests: ReadonlyArray<GovernanceMergeApproval>;
  readonly legacyApproved: ReadonlyMap<string, LegacyApprovedUnmergedEntry>;
  readonly openApprovalIds: ReadonlySet<string>;
  readonly seenQueueIds: ReadonlySet<string>;
  readonly outcomes: ReadonlyMap<string, MergeApprovalRecordedOutcome>;
  readonly inFlightMap: ReadonlyMap<string, MergeApprovalInFlightEntry>;
}): ReadonlyArray<{
  readonly item: MergeApprovalNeedsYouItem;
  readonly approval: GovernanceMergeApproval;
}> {
  const {
    environmentId,
    threadId,
    snapshot,
    legacyRequests,
    legacyApproved,
    openApprovalIds,
    seenQueueIds,
    outcomes,
    inFlightMap,
  } = input;
  if (snapshot === null) return [];

  const snapshotKnownIds = new Set<string>();
  for (const item of snapshot.needsYou) {
    const approvalId = item.mergeApproval?.approvalId ?? parseMergeApprovalNeedsYouId(item.id);
    if (approvalId !== null) snapshotKnownIds.add(approvalId);
  }

  const results: Array<{
    readonly item: MergeApprovalNeedsYouItem;
    readonly approval: GovernanceMergeApproval;
  }> = [];
  const includedIds = new Set<string>();
  const isHidden = (id: string) => {
    if (openApprovalIds.has(id) || seenQueueIds.has(id) || snapshotKnownIds.has(id)) {
      return true;
    }
    const key = mergeApprovalLockKey(environmentId, id);
    if (inFlightMap.has(key)) return false;
    const recorded = outcomes.get(key);
    return recorded?.outcome === "merged" || recorded?.outcome === "declined";
  };

  for (const approval of legacyRequests) {
    if (approval.threadId !== threadId || isHidden(approval.id)) continue;
    const adapted = mergeApprovalFromLegacy(approval);
    if (adapted === null) continue;
    includedIds.add(approval.id);
    results.push({ item: adapted, approval });
  }
  for (const entry of legacyApproved.values()) {
    if (
      entry.environmentId !== environmentId ||
      entry.approval.threadId !== threadId ||
      includedIds.has(entry.approval.id) ||
      isHidden(entry.approval.id)
    ) {
      continue;
    }
    const adapted = mergeApprovalFromLegacy(entry.approval, {
      allowApproved: true,
      lastError: entry.cause,
    });
    if (adapted === null) continue;
    includedIds.add(entry.approval.id);
    results.push({ item: adapted, approval: entry.approval });
  }
  return results;
}

/** Records terminal outcomes so a mounted list shows "Merged", "Declined", or the server cause. */
export const mergeApprovalOutcomesAtom = Atom.make<
  ReadonlyMap<string, MergeApprovalRecordedOutcome>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("merge-approval-outcomes"));

interface ObservedMergeSnapshot {
  readonly snapshot: CoordinatorQueueSnapshot;
  readonly threadId: ThreadId | null;
}

const mergeObservedSnapshotsAtom = Atom.make<
  ReadonlyMap<EnvironmentId, ReadonlyArray<ObservedMergeSnapshot>>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("merge-observed-snapshots"));

function observeMergeSnapshot(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  snapshot: CoordinatorQueueSnapshot,
  threadId: ThreadId | null = null,
): void {
  const current = registry.get(mergeObservedSnapshotsAtom);
  const existing = current.get(environmentId);
  if (
    existing !== undefined &&
    existing.some((entry) => entry.snapshot === snapshot && entry.threadId === threadId)
  ) {
    return;
  }
  const snapshots = [...(existing ?? []), { snapshot, threadId }].slice(
    -MAX_OBSERVED_SNAPSHOTS_PER_ENV,
  );
  const next = new Map(current);
  next.set(environmentId, snapshots);
  registry.set(mergeObservedSnapshotsAtom, next);
}

function collectKnownSnapshots(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  directSnapshots: ReadonlyArray<CoordinatorQueueSnapshot>,
  threadId?: ThreadId,
): ReadonlySet<CoordinatorQueueSnapshot> {
  const observed = registry.get(mergeObservedSnapshotsAtom).get(environmentId);
  const snapshots = new Set<CoordinatorQueueSnapshot>();
  for (const entry of observed ?? []) {
    if (entry.threadId === null || (threadId !== undefined && entry.threadId === threadId)) {
      snapshots.add(entry.snapshot);
    }
  }
  for (const snapshot of directSnapshots) snapshots.add(snapshot);
  return snapshots;
}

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

/** Releases connection-lost locks once a fresh server snapshot covering the thread arrives after reconnect. */
export function releaseMergeApprovalsOnSnapshot(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  snapshot: CoordinatorQueueSnapshot | null,
  options?: { readonly threadId?: ThreadId },
): void {
  if (snapshot === null) return;
  const snapshotThreadId = options?.threadId;
  observeMergeSnapshot(registry, environmentId, snapshot, snapshotThreadId ?? null);
  const current = registry.get(mergeApprovalsInFlightAtom);
  let changed = false;
  const next = new Map(current);
  for (const [key, entry] of current) {
    const coversEntry =
      snapshotThreadId === undefined ||
      (entry.threadId !== undefined && entry.threadId === snapshotThreadId);
    if (
      entry.kind === "connection_lost" &&
      entry.environmentId === environmentId &&
      coversEntry &&
      !entry.seenSnapshots.has(snapshot)
    ) {
      next.delete(key);
      changed = true;
    }
  }
  if (changed) registry.set(mergeApprovalsInFlightAtom, next);
}

/**
 * Syncs a fresh server snapshot against connection-lost locks and pending refusal outcomes.
 * Uses snapshot object identity and resolved item state rather than server sequence numbers.
 */
export function syncMergeApprovalsWithSnapshot(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  snapshot: CoordinatorQueueSnapshot | null,
  options?: { readonly threadId?: ThreadId },
): void {
  if (snapshot === null) return;
  releaseMergeApprovalsOnSnapshot(registry, environmentId, snapshot, options);

  const current = registry.get(mergeApprovalOutcomesAtom);
  const notices = registry.get(mergeApprovalClosedNoticesAtom);
  const legacyApproved = registry.get(legacyApprovedUnmergedAtom);
  if (current.size === 0 && notices.size === 0 && legacyApproved.size === 0) return;

  const openKeys = new Set<string>();
  const resolvedOverrides = new Set<string>();
  const snapshotKnownKeys = new Set<string>();
  for (const item of snapshot.needsYou) {
    const approvalId = item.mergeApproval?.approvalId ?? parseMergeApprovalNeedsYouId(item.id);
    if (approvalId !== null) {
      snapshotKnownKeys.add(mergeApprovalLockKey(environmentId, approvalId));
    }
    if (!hasCompleteMergeApproval(item)) continue;
    const key = mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId);
    if (item.status === "open") {
      openKeys.add(key);
    } else if (resolvedItemWinsOverRefusal(item)) {
      resolvedOverrides.add(key);
    }
  }

  if (legacyApproved.size > 0 && snapshotKnownKeys.size > 0) {
    let legacyChanged = false;
    const nextLegacy = new Map(legacyApproved);
    for (const key of snapshotKnownKeys) {
      if (nextLegacy.delete(key)) legacyChanged = true;
    }
    if (legacyChanged) registry.set(legacyApprovedUnmergedAtom, nextLegacy);
  }

  let outcomesChanged = false;
  const nextOutcomes = new Map(current);
  for (const [key, recorded] of current) {
    if (recorded.environmentId !== environmentId || recorded.outcome !== "not_merged") continue;
    if (options?.threadId !== undefined && recorded.threadId !== options.threadId) continue;
    if (resolvedOverrides.has(key)) {
      nextOutcomes.delete(key);
      outcomesChanged = true;
      continue;
    }
    const pending = recorded.pendingSnapshots;
    if (pending == null || pending.has(snapshot)) continue;
    if (openKeys.has(key)) {
      nextOutcomes.delete(key);
      outcomesChanged = true;
    } else {
      nextOutcomes.set(key, { ...recorded, pendingSnapshots: null });
      outcomesChanged = true;
    }
  }
  if (outcomesChanged) registry.set(mergeApprovalOutcomesAtom, nextOutcomes);

  if (resolvedOverrides.size > 0 && notices.size > 0) {
    let noticesChanged = false;
    const nextNotices = new Map(notices);
    for (const key of resolvedOverrides) {
      if (nextNotices.delete(key)) noticesChanged = true;
    }
    if (noticesChanged) registry.set(mergeApprovalClosedNoticesAtom, nextNotices);
  }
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
  options?: { readonly threadId?: ThreadId },
): Promise<{ readonly executed: false } | { readonly executed: true; readonly result: A }> {
  const key = mergeApprovalLockKey(environmentId, approvalId);
  const current = registry.get(mergeApprovalsInFlightAtom);
  if (current.has(key)) return { executed: false };
  const threadField = options?.threadId === undefined ? {} : { threadId: options.threadId };
  const running = new Map(current);
  running.set(key, { kind: "running", environmentId, ...threadField, action });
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
        ...threadField,
        action,
        seenSnapshots: new Set(keepConnectionLost),
      });
    } else {
      latest.delete(key);
    }
    registry.set(mergeApprovalsInFlightAtom, latest);
  }
}

/** Shared one-call merge/decline decision flow used by both phone and web cards. */
export async function executeMergeApprovalDecision(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly item: MergeApprovalNeedsYouItem;
  readonly action: "approve" | "decline";
  readonly resolveNeedsYou: (payload: {
    readonly environmentId: EnvironmentId;
    readonly input: {
      readonly id: CoordinatorNeedsYouId;
      readonly chosenOptionId: string;
      readonly steerThread: boolean;
    };
  }) => Promise<AtomCommandResult<{ readonly item: CoordinatorNeedsYouItem }, unknown>>;
  readonly getCurrentSnapshots: () => ReadonlyArray<CoordinatorQueueSnapshot>;
  readonly formatError: (error: unknown) => string;
  readonly trackClosedNotice?: boolean;
}): Promise<MergeApprovalDecisionResult> {
  const { registry, environmentId, item, action } = input;
  const approvalId = item.mergeApproval.approvalId;
  const lockKey = mergeApprovalLockKey(environmentId, approvalId);
  const tappedUpdatedAt = item.updatedAt;
  const knownBeforeTap = collectKnownSnapshots(
    registry,
    environmentId,
    input.getCurrentSnapshots(),
    item.threadId,
  );
  const run = await runMergeApprovalExclusive<MergeApprovalDecisionResult>(
    registry,
    environmentId,
    approvalId,
    action,
    async () => {
      const result = await input.resolveNeedsYou({
        environmentId,
        input: {
          id: item.id,
          chosenOptionId:
            action === "approve"
              ? MERGE_APPROVAL_APPROVE_OPTION_ID
              : MERGE_APPROVAL_DECLINE_OPTION_ID,
          steerThread: true,
        },
      });
      if (result._tag === "Success") {
        const outcome = action === "approve" ? ("merged" as const) : ("declined" as const);
        recordMergeApprovalOutcome(registry, lockKey, {
          environmentId,
          threadId: item.threadId,
          outcome,
          cause: null,
          pendingSnapshots: null,
        });
        dismissMergeApprovalClosedNotice(registry, lockKey);
        return {
          result: {
            kind: "succeeded" as const,
            feedback: {
              outcome,
              steerStatus: result.value.item.steerStatus,
              prNumber: item.mergeApproval.prNumber,
              baseRef: item.mergeApproval.baseRef,
            },
          },
        };
      }
      if (isAtomCommandOutcomeUnknown(result) || isAtomCommandInterrupted(result)) {
        const known = collectKnownSnapshots(
          registry,
          environmentId,
          input.getCurrentSnapshots(),
          item.threadId,
        );
        return {
          result: { kind: "connection_lost" as const },
          connectionLost: { seenSnapshots: [...known] },
        };
      }
      const error = squashAtomCommandFailure(result);
      const cause = extractConflictReason(error) ?? input.formatError(error);
      const snapshotsNow = input.getCurrentSnapshots();
      const knownAfter = collectKnownSnapshots(
        registry,
        environmentId,
        snapshotsNow,
        item.threadId,
      );
      const newSnapshotsSinceTap = [...knownAfter].filter((snap) => !knownBeforeTap.has(snap));
      const snapshotsToInspect = [...snapshotsNow, ...newSnapshotsSinceTap];

      // Push arrived before reply and left the item open with a newer updatedAt: record nothing.
      const leftOpenByServer = snapshotsToInspect.some((snap) =>
        snap.needsYou.some(
          (candidate) =>
            candidate.id === item.id &&
            candidate.status === "open" &&
            candidate.updatedAt !== tappedUpdatedAt,
        ),
      );
      if (leftOpenByServer) {
        return { result: { kind: "refused_open" as const, cause } };
      }

      const closedMatch = snapshotsToInspect
        .flatMap((snap) => snap.needsYou)
        .find((candidate) => candidate.id === item.id && candidate.status !== "open");
      if (resolvedItemWinsOverRefusal(closedMatch)) {
        return { result: { kind: "refused_closed" as const, cause } };
      }

      // Check only snapshots covering this item's scope so another thread's snapshot cannot mark it gone.
      const newestPostTapSnap = newSnapshotsSinceTap.at(-1);
      const sameScopeSnapshots =
        snapshotsNow.length > 0
          ? snapshotsNow
          : newestPostTapSnap !== undefined
            ? [newestPostTapSnap]
            : [];
      const alreadyGone =
        isCoordinatorQueueNotFoundError(error) ||
        closedMatch !== undefined ||
        (sameScopeSnapshots.length > 0 &&
          !sameScopeSnapshots.some((snap) =>
            snap.needsYou.some(
              (candidate) => candidate.id === item.id && candidate.status === "open",
            ),
          ));

      if (alreadyGone) {
        recordMergeApprovalOutcome(registry, lockKey, {
          environmentId,
          threadId: item.threadId,
          outcome: "not_merged",
          cause,
          pendingSnapshots: null,
        });
        if (input.trackClosedNotice) {
          setMergeApprovalClosedNotice(registry, {
            key: lockKey,
            environmentId,
            item,
            cause,
          });
        }
        return { result: { kind: "refused_closed" as const, cause } };
      }

      // Reply arrived before the server's push: wait for the first unseen snapshot to decide.
      recordMergeApprovalOutcome(registry, lockKey, {
        environmentId,
        threadId: item.threadId,
        outcome: "not_merged",
        cause,
        pendingSnapshots: knownAfter,
      });
      return { result: { kind: "refused_open" as const, cause } };
    },
    { threadId: item.threadId },
  );
  return run.executed ? run.result : { kind: "skipped" };
}

/** Shared runner for legacy two-call approvals and "Switch to Autonomous". */
export async function executeMergeApprovalCustomAction(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly item: MergeApprovalNeedsYouItem;
  readonly action: MergeApprovalInFlightAction;
  readonly execute: () => Promise<void>;
  readonly fallbackError: string;
}): Promise<MergeApprovalCustomActionResult> {
  const { registry, environmentId, item, action } = input;
  const approvalId = item.mergeApproval.approvalId;
  const lockKey = mergeApprovalLockKey(environmentId, approvalId);
  const run = await runMergeApprovalExclusive<MergeApprovalCustomActionResult>(
    registry,
    environmentId,
    approvalId,
    action,
    async () => {
      try {
        await input.execute();
      } catch (cause) {
        const text = extractMergeApprovalErrorCause(cause) ?? input.fallbackError;
        return { result: { kind: "failed" as const, cause: text } };
      }
      const outcome = action === "decline" ? ("declined" as const) : ("merged" as const);
      recordMergeApprovalOutcome(registry, lockKey, {
        environmentId,
        threadId: item.threadId,
        outcome,
        cause: null,
        pendingSnapshots: null,
      });
      dismissMergeApprovalClosedNotice(registry, lockKey);
      return {
        result: {
          kind: "succeeded" as const,
          feedback: {
            outcome,
            steerStatus: "none" as const,
            prNumber: item.mergeApproval.prNumber,
            baseRef: item.mergeApproval.baseRef,
          },
        },
      };
    },
    { threadId: item.threadId },
  );
  return run.executed ? run.result : { kind: "skipped" };
}

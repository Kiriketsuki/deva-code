import {
  canonicalJsonDigest,
  CommandId,
  IsoDateTime,
  isOrchestrationV2WorkActive,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  type OrchestrationBusEvent,
  type OrchestrationV2Notification,
  type PullRequestCheck,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestRefreshWatchInput,
  type PullRequestRefreshWatchResult,
  type PullRequestThreadCommentsResult,
  type PullRequestWatchChecksTally,
  type PullRequestWatchFailingJob,
  type PullRequestWatchHealth,
  type ThreadPullRequestLink,
  type ThreadId,
  type ThreadPullRequestWatch,
} from "@deva/contracts";
import { commandIndicatesFailure } from "@deva/shared/toolOutput";
import {
  changeRequestsClosedBy,
  isChangeRequestCloseCommand,
} from "../sourceControl/sourceControlDefinitions.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  type ProviderChangeRequestActivity,
  type ProviderChangeRequestWatchFingerprint,
  type ProviderRemarkCursor,
  PullRequestProviderError,
} from "@deva/source-control-core/server/PullRequestProvider";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { forkParked } from "../serverActivation.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import { canonicalPullRequestUrl, parseGitHubPullRequestUrl } from "./GovernanceForgeGateway.ts";
import * as OrchestrationEventBus from "./OrchestrationEventBus.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchStateStore from "./PullRequestWatchStateStore.ts";
import * as ThreadGovernanceService from "./ThreadGovernanceService.ts";
import { isTerminalRunStatus } from "./ThreadManagementService.ts";
import {
  combinePullRequestWatchWakes,
  evaluatePullRequestWatch,
  PULL_REQUEST_WATCH_NO_CHECKS_MS,
  pullRequestWatchEndMessage,
  pullRequestWatchMessage,
} from "./pullRequestWatch.ts";

/** Full sweeps spend the account's shared host quota on reviews as well as CI. */
const SWEEP_MINUTES = 2;
const CHECKS_INTERVAL = "30 seconds";
/** A push can target another branch, so an unchanged head cannot hold the thread forever. */
const PUSH_GRACE_MS = 30_000;
/** Adaptive follow-up reconcile delay when a push read still sees the stale headSha. */
const PUSH_RETRY_MS = 15_000;
const CURSOR_FAILURE_LIMIT = 3;
/** Group reads in flight at once, inside the host's own request limit. */
const GROUP_READS = 4;
/** Without fingerprints, reread quiet PRs on snapshot changes or this interval to catch edits. */
const QUIET_REREAD_MS = 10 * 60_000;
/** Reread despite unchanged fingerprints; they miss review-thread comment edits. */
const FINGERPRINT_REREAD_MS = 30 * 60_000;
/** Deterministic backoff schedule for read errors: 30s -> 60s -> 2m -> 4m -> 8m -> 15m cap. */
const ERROR_BACKOFF_MS = [30_000, 60_000, 120_000, 240_000, 480_000, 900_000] as const;
const DEGRADED_ERROR_THRESHOLD = 3;
const WEBHOOK_DELIVERY_TTL_MS = 24 * 60 * 60_000;
const MAX_ERROR_SUMMARY_LENGTH = 240;

const isProviderError = Schema.is(PullRequestProviderError);

const isoFromMillis = (ms: number): IsoDateTime =>
  IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));

const clampSummary = (value: string): string => {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length <= MAX_ERROR_SUMMARY_LENGTH
    ? collapsed
    : `${collapsed.slice(0, MAX_ERROR_SUMMARY_LENGTH - 3).toWellFormed()}...`;
};

const providerFailureInfo = (
  cause: Cause.Cause<PullRequestService.PullRequestError>,
): {
  readonly reason: PullRequestProviderError["reason"] | null;
  readonly errorCode: string | null;
  readonly lastError: string;
  readonly retryAtMs: number | null;
} =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => ({
      reason: null,
      errorCode: "unknown",
      lastError: "Pull request read failed.",
      retryAtMs: null,
    }),
    onSome: (error) => {
      if (error._tag === "PullRequestOperationError" && isProviderError(error.cause)) {
        const providerError = error.cause;
        return {
          reason: providerError.reason,
          errorCode: providerError.reason,
          lastError: clampSummary(providerError.detail || providerError.message),
          retryAtMs:
            typeof providerError.retryAt === "number" && Number.isFinite(providerError.retryAt)
              ? providerError.retryAt
              : null,
        };
      }
      if (error._tag === "PullRequestUnavailableError") {
        return {
          reason: null,
          errorCode: error.reason,
          lastError: clampSummary(error.message),
          retryAtMs: null,
        };
      }
      return {
        reason: null,
        errorCode: error._tag,
        lastError: clampSummary(error.message),
        retryAtMs: null,
      };
    },
  });

const providerFailureReason = (cause: Cause.Cause<PullRequestService.PullRequestError>) =>
  providerFailureInfo(cause).reason;

const logFailure =
  (message: string, fields: Record<string, unknown>) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(message, { ...fields, cause });

interface WatchTarget {
  readonly thread: ProjectionStore.ProjectionThreadPullRequests;
  readonly link: ThreadPullRequestLink;
  readonly watch: ThreadPullRequestWatch;
}

interface WatchGroup {
  readonly key: string;
  readonly targets: ReadonlyArray<WatchTarget>;
  readonly fingerprint: string;
}

interface PendingRemarks {
  readonly failures: number;
  readonly startedAt: number;
  readonly fingerprint: string;
  readonly next: ProviderRemarkCursor;
  readonly seen: Set<string>;
  readonly comments: Map<string, PullRequestComment>;
  readonly reviewThreads: ProviderChangeRequestActivity["reviewThreads"];
}

interface LastRead {
  readonly pending?: PendingRemarks;
  readonly deferredThrough?: number;
  readonly at: number;
  readonly fingerprint: string;
  readonly inFlight: boolean;
  readonly pendingChecks?: string;
  readonly remarksComplete: boolean;
  readonly watches: ReadonlySet<string>;
  readonly status: string | null;
  readonly remarks: string | null;
}

interface ReadPlan {
  readonly detail: boolean;
  readonly activity: boolean;
}

interface Wake {
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
  readonly includesRemarks?: boolean;
}

/** A wake a pass holds back so each thread gets one for everything the pass found. */
interface HeldWake {
  readonly groupKey: string;
  readonly target: WatchTarget;
  readonly next: ThreadPullRequestWatch | null;
  readonly endedWatch?: ThreadPullRequestWatch;
  readonly wake: Wake;
  readonly reason?: WatchEndReason;
}

const watchKey = ({ thread, watch }: WatchTarget) => `${thread.id} ${watch.startedAt}`;

type WatchEndReason =
  | "merged"
  | "closed"
  | "comment-limit"
  | "settled"
  | "moved"
  | "subagent"
  | "stopped";

type ReconcileTrigger = "poll" | "webhook" | "push";

interface ReadOptions {
  readonly trigger: ReconcileTrigger;
  readonly force: boolean;
  /** Set only inside an adaptive retry fiber, which must never interrupt itself. */
  readonly fromAdaptiveRetry?: boolean;
}

interface WatchLife {
  readonly threadId: string;
  readonly pullRequest: string;
  readonly startedAt: number;
  readonly headSha: string | null;
  readonly pushedAt: number;
  readonly longestQuietMs: number;
  readonly wakes: number;
  readonly reads: number;
}

const lifeKeyOf = (threadId: string, link: ThreadPullRequestLink, watch: ThreadPullRequestWatch) =>
  `${threadId} ${threadPullRequestKeyOf(link)} ${watch.startedAt}`;
const lifeKey = ({ thread, link, watch }: WatchTarget) => lifeKeyOf(thread.id, link, watch);

const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

const snapshotFingerprint = ({ link }: WatchTarget) => {
  const snapshot = link.snapshot;
  return snapshot === null
    ? ""
    : [
        snapshot.state,
        snapshot.updatedAt,
        snapshot.checksState,
        snapshot.mergeability,
        snapshot.rebaseRequired,
        snapshot.reviewDecision,
        snapshot.isDraft,
      ].join(" ");
};

const checksFingerprint = (checks: PullRequestDetail["checks"]) =>
  checks
    .map(({ name, status, required }) => JSON.stringify([name, status, required]))
    .sort()
    .join("\n");

const computeChecksTally = (
  checks: ReadonlyArray<PullRequestCheck>,
): PullRequestWatchChecksTally => {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const check of checks) {
    if (check.placeholder === true) continue;
    if (check.status === "failure" || check.status === "cancelled") failed += 1;
    else if (check.status === "pending" || check.status === "action-required") pending += 1;
    else passed += 1;
  }
  return {
    passed: NonNegativeInt.make(passed),
    failed: NonNegativeInt.make(failed),
    pending: NonNegativeInt.make(pending),
  };
};

const computeChecksState = (checks: ReadonlyArray<PullRequestCheck>): string | null => {
  const real = checks.filter((check) => check.placeholder !== true);
  if (real.length === 0) return null;
  if (real.some((check) => check.status === "failure" || check.status === "cancelled")) {
    return "failing";
  }
  if (real.some((check) => check.status === "pending" || check.status === "action-required")) {
    return "pending";
  }
  return "passing";
};

const computeChecksDigest = (checks: ReadonlyArray<PullRequestCheck>): string | null => {
  const real = checks.filter((check) => check.placeholder !== true);
  if (real.length === 0) return null;
  const normalized = real
    .map((check) => ({
      name: check.name,
      status: check.status,
      required: check.required === true,
      url: check.url,
    }))
    .toSorted((left, right) => {
      if (left.name !== right.name) return left.name < right.name ? -1 : 1;
      if (left.status !== right.status) return left.status < right.status ? -1 : 1;
      const leftUrl = left.url ?? "";
      const rightUrl = right.url ?? "";
      if (leftUrl !== rightUrl) return leftUrl < rightUrl ? -1 : 1;
      return Number(left.required) - Number(right.required);
    });
  return canonicalJsonDigest(normalized);
};

const computeFailingJobs = (
  checks: ReadonlyArray<PullRequestCheck>,
): ReadonlyArray<PullRequestWatchFailingJob> =>
  checks
    .filter(
      (check) =>
        check.placeholder !== true && (check.status === "failure" || check.status === "cancelled"),
    )
    .map((check) => ({
      name: check.name,
      status: check.status,
      url: check.url !== null && check.url.trim().length > 0 ? check.url.trim() : null,
      ...(check.required === undefined ? {} : { required: check.required }),
    }));

const computeReviewDigest = (
  reviewDecision: string | null,
  remarks: ReadonlyArray<PullRequestComment> | null,
): string | null => {
  const reviewEntries = (remarks ?? [])
    .filter((remark) => remark.kind === "review" || remark.reviewState !== null)
    .map((remark) => ({
      id: remark.id,
      state: remark.reviewState,
      at: remark.editedAt ?? remark.createdAt,
    }))
    .toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (reviewDecision === null && reviewEntries.length === 0) return null;
  return canonicalJsonDigest({ reviewDecision, reviewEntries });
};

function planRead(
  group: WatchGroup,
  last: LastRead | undefined,
  durable: PullRequestWatchStateStore.PullRequestWatchStateRecord | undefined,
  fingerprint: ProviderChangeRequestWatchFingerprint | null,
  now: number,
  force: boolean,
): ReadPlan {
  if (force) {
    return { detail: true, activity: true };
  }
  if (durable?.nextRetryAt !== null && durable?.nextRetryAt !== undefined) {
    const retryAtMs = Date.parse(durable.nextRetryAt);
    if (Number.isFinite(retryAtMs) && now < retryAtMs) {
      return { detail: false, activity: false };
    }
  }
  if (last === undefined || group.targets.some((target) => !last.watches.has(watchKey(target)))) {
    return { detail: true, activity: true };
  }
  // Nothing on the host changes when the no-checks deadline passes, or when a push to another
  // branch clears a watch's answer, so either alone prompts a read.
  const checksDue = group.targets.some(
    ({ watch }) =>
      watch.checksPending === undefined ||
      (watch.checksAwaitedSince != null &&
        now - Date.parse(watch.checksAwaitedSince) >= PULL_REQUEST_WATCH_NO_CHECKS_MS),
  );
  const pollDue =
    durable?.nextPollAt !== null &&
    durable?.nextPollAt !== undefined &&
    Number.isFinite(Date.parse(durable.nextPollAt)) &&
    now >= Date.parse(durable.nextPollAt);
  if (fingerprint === null) {
    const read =
      last.inFlight ||
      !last.remarksComplete ||
      last.fingerprint !== group.fingerprint ||
      now - last.at >= QUIET_REREAD_MS;
    return { detail: read || checksDue || pollDue, activity: read };
  }
  const activity =
    last.remarks !== fingerprint.remarks ||
    !last.remarksComplete ||
    now - last.at >= FINGERPRINT_REREAD_MS;
  return {
    detail:
      activity ||
      checksDue ||
      pollDue ||
      last.status !== fingerprint.status ||
      (last.inFlight && fingerprint.coversDetail !== true),
    activity,
  };
}

// A push can supersede a read even when the previous push already cleared the checks.
const checksBeforeOf = ({ watch }: WatchTarget) => ({
  ...(watch.checksPending !== undefined && { checksPendingBefore: watch.checksPending }),
  ...(watch.pushedAt !== undefined && { pushedAtBefore: watch.pushedAt }),
});

const tallyKey = (tally: ThreadPullRequestWatch["checksTally"]) =>
  tally === undefined ? "" : `${tally.passed}/${tally.failed}/${tally.pending}`;

function watchesEqual(left: ThreadPullRequestWatch, right: ThreadPullRequestWatch): boolean {
  return (
    left.startedAt === right.startedAt &&
    left.headSha === right.headSha &&
    left.failedChecks.join("\n") === right.failedChecks.join("\n") &&
    left.passed === right.passed &&
    left.passedChecks.join("\n") === right.passedChecks.join("\n") &&
    (left.owedChecks ?? []).join("\n") === (right.owedChecks ?? []).join("\n") &&
    (left.awaitingApproval ?? []).join("\n") === (right.awaitingApproval ?? []).join("\n") &&
    (left.approvalAnnounced ?? false) === (right.approvalAnnounced ?? false) &&
    left.remarksThrough === right.remarksThrough &&
    left.remarkIds.join("\n") === right.remarkIds.join("\n") &&
    left.conflicting === right.conflicting &&
    left.rebaseRequired === right.rebaseRequired &&
    left.mergeQueueRemovalId === right.mergeQueueRemovalId &&
    left.wakes === right.wakes &&
    left.awaitingBaseline === right.awaitingBaseline &&
    left.checksAwaitedSince === right.checksAwaitedSince &&
    left.checksPending === right.checksPending &&
    left.until === right.until &&
    left.health === right.health &&
    (left.lastErrorSummary ?? null) === (right.lastErrorSummary ?? null) &&
    (left.consecutiveErrors ?? 0) === (right.consecutiveErrors ?? 0) &&
    (left.nextRetryAt ?? null) === (right.nextRetryAt ?? null) &&
    // `lastCheckedAt` is left out: comparing it would record every read of an unchanged watch.
    tallyKey(left.checksTally) === tallyKey(right.checksTally)
  );
}

const withDegradedHealth = (
  watch: ThreadPullRequestWatch,
  input: {
    readonly lastErrorSummary: string;
    readonly consecutiveErrors: number;
    readonly nextRetryAt: IsoDateTime;
  },
): ThreadPullRequestWatch => ({
  ...watch,
  health: "degraded",
  lastErrorSummary: input.lastErrorSummary,
  consecutiveErrors: NonNegativeInt.make(input.consecutiveErrors),
  nextRetryAt: input.nextRetryAt,
});

const extractGitHubWebhookSelectors = (
  eventName: string,
  payload: unknown,
): {
  readonly repository: string | null;
  readonly prNumbers: ReadonlySet<number>;
  readonly headShas: ReadonlySet<string>;
  readonly isForcePushOrSync: boolean;
} => {
  const prNumbers = new Set<number>();
  const headShas = new Set<string>();
  let repository: string | null = null;
  let isForcePushOrSync = false;

  const addNumber = (value: unknown) => {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
      prNumbers.add(value);
    }
  };
  const addSha = (value: unknown) => {
    if (typeof value === "string" && value.trim().length > 0) {
      headShas.add(value.trim());
    }
  };
  const addPullRequests = (value: unknown) => {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      if (Predicate.isObject(item)) addNumber(item.number);
    }
  };

  if (!Predicate.isObject(payload)) {
    return { repository, prNumbers, headShas, isForcePushOrSync };
  }
  if (Predicate.isObject(payload.repository) && typeof payload.repository.full_name === "string") {
    const trimmed = payload.repository.full_name.trim();
    if (trimmed.length > 0) repository = trimmed;
  }
  if (Predicate.isObject(payload.pull_request)) {
    addNumber(payload.pull_request.number);
    if (Predicate.isObject(payload.pull_request.head)) {
      addSha(payload.pull_request.head.sha);
    }
  }
  addNumber(payload.number);
  addSha(payload.before);
  addSha(payload.after);
  addSha(payload.sha);
  if (Predicate.isObject(payload.commit)) {
    addSha(payload.commit.sha);
  }
  if (Predicate.isObject(payload.check_run)) {
    addSha(payload.check_run.head_sha);
    addPullRequests(payload.check_run.pull_requests);
    if (Predicate.isObject(payload.check_run.check_suite)) {
      addSha(payload.check_run.check_suite.head_sha);
      addPullRequests(payload.check_run.check_suite.pull_requests);
    }
  }
  if (Predicate.isObject(payload.check_suite)) {
    addSha(payload.check_suite.head_sha);
    addPullRequests(payload.check_suite.pull_requests);
  }
  if (eventName === "pull_request" && payload.action === "synchronize") {
    isForcePushOrSync = true;
  }
  return { repository, prNumbers, headShas, isForcePushOrSync };
};

export interface GitHubWebhookIngestInput {
  readonly host?: string | undefined;
  readonly repository?: string | undefined;
  readonly eventName: string;
  readonly deliveryKey: string;
  readonly payload: unknown;
}

export interface GitHubWebhookIngestResult {
  readonly duplicate: boolean;
  readonly matchedWatchKeys: ReadonlyArray<string>;
}

export class PullRequestWatchReactor extends Context.Service<
  PullRequestWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly sweep: Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly refreshWatch: (
      input?: PullRequestRefreshWatchInput,
    ) => Effect.Effect<PullRequestRefreshWatchResult>;
    readonly ingestGitHubWebhook: (
      input: GitHubWebhookIngestInput,
    ) => Effect.Effect<GitHubWebhookIngestResult>;
  }
>()("deva/orchestration-v2/PullRequestWatchReactor") {}

export class PullRequestWatchSource extends Context.Service<
  PullRequestWatchSource,
  Pick<
    PullRequestService.PullRequestService["Service"],
    | "detail"
    | "activity"
    | "threadComments"
    | "checks"
    | "pollsChecks"
    | "watchFingerprint"
    | "invalidate"
    | "changes"
    | "withSharedProjectReads"
  >
>()("deva/orchestration-v2/PullRequestWatchReactor/PullRequestWatchSource") {}

/** @public */
export const makeWithSource = Effect.fn("PullRequestWatchReactor.makeWithSource")(function* (
  pullRequests: PullRequestWatchSource["Service"],
) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const stateStore = yield* PullRequestWatchStateStore.PullRequestWatchStateStore;
  const queues = yield* Effect.serviceOption(CoordinatorQueueService.CoordinatorQueueService);
  const eventBusOption = yield* Effect.serviceOption(OrchestrationEventBus.OrchestrationEventBus);
  const governanceOption = yield* Effect.serviceOption(
    ThreadGovernanceService.ThreadGovernanceService,
  );
  if (Option.isNone(governanceOption)) {
    yield* Effect.logWarning(
      "ThreadGovernanceService is unavailable. Open merge approvals will not reconcile on PR watch sweeps.",
    );
  }
  const random = yield* SecureRandom.SecureRandom;
  const bootedAt = yield* Clock.currentTimeMillis;
  const lives = new Map<string, WatchLife>();

  let webhookReconciles: FiberMap.FiberMap<string> | null = null;
  let adaptiveRetries: FiberMap.FiberMap<string> | null = null;
  // Webhook reconciles forked before start, so drain can still wait for them.
  const detachedReconciles = new Set<Fiber.Fiber<void>>();
  // A retry fiber that still sees the old head asks for one more round here. A FiberMap call
  // on its own key would interrupt the retry fiber before it saves what it read.
  const adaptiveRetryRequested = new Set<string>();

  const publishBusEvent = (event: OrchestrationBusEvent) =>
    Option.isNone(eventBusOption)
      ? Effect.void
      : eventBusOption.value.publish(event).pipe(
          Effect.catchCause(
            logFailure("pull request watch bus event publish failed", {
              eventType: event.type,
              busEventId: event.busEventId,
            }),
          ),
        );

  const lifeOf = (target: WatchTarget): WatchLife => {
    const existing = lives.get(lifeKey(target));
    if (existing !== undefined) return existing;
    const startedAt = Date.parse(target.watch.startedAt);
    const life: WatchLife = {
      threadId: target.thread.id,
      pullRequest: threadPullRequestKeyOf(target.link),
      startedAt,
      headSha: target.watch.headSha,
      pushedAt: startedAt,
      longestQuietMs: 0,
      wakes: 0,
      reads: 0,
    };
    lives.set(lifeKey(target), life);
    return life;
  };
  const woke = (target: WatchTarget) =>
    Effect.sync(() => {
      const life = lifeOf(target);
      lives.set(lifeKey(target), { ...life, wakes: life.wakes + 1 });
    });

  const reportEnd = Effect.fn("PullRequestWatchReactor.reportEnd")(function* (
    key: string,
    life: WatchLife,
    reason: WatchEndReason,
  ) {
    lives.delete(key);
    const now = yield* Clock.currentTimeMillis;
    const quietMs = now - life.pushedAt;
    yield* Effect.logInfo("pull request watch ended", {
      threadId: life.threadId,
      pullRequest: life.pullRequest,
      reason,
      minutes: minutes(now - life.startedAt),
      quietMinutes: minutes(quietMs),
      longestQuietMinutes: minutes(Math.max(life.longestQuietMs, quietMs)),
      wakes: life.wakes,
      reads: life.reads,
      partial: life.startedAt < bootedAt,
    });
  });
  const ended = (target: WatchTarget, reason: WatchEndReason) =>
    Effect.suspend(() => reportEnd(lifeKey(target), lifeOf(target), reason));

  /** The last sweep's groups, whose pull requests get host change feeds. */
  let currentGroups: ReadonlyArray<WatchGroup> = [];
  // A pass reads watches and records new ones, so passes must not overlap.
  const passes = Semaphore.makeUnsafe(1);
  const lastReads = new Map<string, LastRead>();
  /**
   * Each thread's merge and close commands, by item, with the pull requests each names. One counts
   * while it runs and, if it succeeded, until the read at its end is done.
   */
  const agentEnds = new Map<ThreadId, Map<string, ReadonlySet<number> | "any">>();
  // The agent needs no wake for a merge or close it made itself. Anything ending later, as a
  // `--auto` merge does, is news.
  const endedByAgent = (target: WatchTarget) =>
    [...(agentEnds.get(target.thread.id)?.values() ?? [])].some(
      (named) => named === "any" || named.has(target.link.number),
    );
  const threadTails = new Map<
    string,
    {
      readonly fetchedAt: number;
      readonly visibleThrough: number;
      readonly tails: ReadonlyMap<
        string,
        { readonly count: number; readonly comments: ReadonlyArray<PullRequestComment> }
      >;
    }
  >();

  const identityOf = (link: ThreadPullRequestLink) => ({
    host: normalizeThreadPullRequestKey(link).host,
    repository: link.repository,
    number: link.number,
  });

  /**
   * The orchestrator applies this only while the same watch is on, so a stop or restart
   * that lands during the host read wins.
   */
  const record = Effect.fn("PullRequestWatchReactor.record")(function* (
    target: WatchTarget,
    next: ThreadPullRequestWatch | null,
    wake?: Wake,
    endedWatch?: ThreadPullRequestWatch,
  ) {
    const uuid = yield* random.uuidV4();
    yield* engine.dispatch({
      type: "thread.pull-request-watch.sync",
      commandId: CommandId.make(`server:pr-watch:${target.thread.id}:${uuid}`),
      threadId: target.thread.id,
      ...identityOf(target.link),
      startedAt: target.watch.startedAt,
      watch: next,
      ...checksBeforeOf(target),
      ...(endedWatch === undefined ? {} : { endedWatch }),
      ...(wake === undefined
        ? {}
        : { wake: { ...wake, messageId: MessageId.make(`message:pr-watch:${uuid}`) } }),
    });
  });

  const readRemarks = Effect.fn("PullRequestWatchReactor.readRemarks")(
    function* (
      key: string,
      reference: PullRequestRef,
      comments: ReadonlyArray<PullRequestComment>,
      reviewThreads: ProviderChangeRequestActivity["reviewThreads"],
      now: number,
      rereadMs: number,
    ) {
      const remarks = [...comments];
      const visibleThrough = remarks.reduce(
        (latest, comment) => Math.max(latest, Date.parse(comment.editedAt ?? comment.createdAt)),
        0,
      );
      const paginated = reviewThreads.filter((thread) => thread.nextCommentsCursor != null);
      const cached = threadTails.get(key);
      // All tails share one watermark, so newer visible remarks or a changed thread must
      // refresh the entire group before any remarks can advance it.
      const reuse =
        cached !== undefined &&
        now - cached.fetchedAt < rereadMs &&
        cached.visibleThrough === visibleThrough &&
        cached.tails.size === paginated.length &&
        paginated.every(
          (thread) => cached.tails.get(thread.id)?.count === (thread.commentCount ?? 0),
        );
      const tails = new Map<
        string,
        { count: number; comments: ReadonlyArray<PullRequestComment> }
      >();
      for (const thread of paginated) {
        let cursor = thread.nextCommentsCursor ?? null;
        const count = thread.commentCount ?? 0;
        let tail = reuse ? cached.tails.get(thread.id) : undefined;
        if (tail === undefined) {
          const comments = new Map<string, PullRequestComment>();
          const cursors = new Set<string>();
          let hidden = 0;
          while (cursor !== null) {
            if (cursors.has(cursor)) return null;
            cursors.add(cursor);
            const page: PullRequestThreadCommentsResult = yield* pullRequests.threadComments(
              {
                ...reference,
                threadId: thread.id,
                cursor,
              },
              "conversation",
            );
            for (const comment of page.comments) {
              comments.set(comment.id, {
                ...comment,
                kind: "review-comment",
                path: thread.path,
                reviewState: null,
              });
            }
            hidden += page.hiddenCount ?? 0;
            cursor = page.nextCursor;
          }
          if (thread.comments.length + comments.size + hidden < count) return null;
          tail = { count, comments: [...comments.values()] };
        }
        tails.set(thread.id, tail);
        remarks.push(...tail.comments);
      }
      threadTails.set(key, {
        fetchedAt: reuse ? cached.fetchedAt : now,
        visibleThrough,
        tails,
      });
      return remarks.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    },
    (effect, key) =>
      effect.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            // A retry must refresh every tail before advancing the shared remark watermark.
            if (Exit.isFailure(exit) || exit.value === null) threadTails.delete(key);
          }),
        ),
      ),
  );

  /** Wakes the current pass found, sent by `sendHeld` once every read of the pass is done. */
  let held: Array<HeldWake> = [];
  const hold = (wake: HeldWake) => Effect.sync(() => void held.push(wake));

  const sendOne = (item: HeldWake) =>
    record(item.target, item.next, item.wake, item.endedWatch).pipe(
      Effect.tap(() => woke(item.target)),
      Effect.tap(() => (item.reason === undefined ? Effect.void : ended(item.target, item.reason))),
      Effect.catchCause((cause) => {
        lastReads.delete(item.groupKey);
        return logFailure("pull request watch update failed", {
          threadId: item.target.thread.id,
          pullRequest: item.groupKey,
        })(cause);
      }),
    );

  const sendTogether = Effect.fn("PullRequestWatchReactor.sendTogether")(function* (
    items: readonly [HeldWake, ...ReadonlyArray<HeldWake>],
  ) {
    const [first, ...rest] = items;
    const uuid = yield* random.uuidV4();
    yield* engine.dispatch({
      type: "thread.pull-request-watch.sync",
      commandId: CommandId.make(`server:pr-watch:${first.target.thread.id}:${uuid}`),
      threadId: first.target.thread.id,
      ...identityOf(first.target.link),
      startedAt: first.target.watch.startedAt,
      watch: first.next,
      ...checksBeforeOf(first.target),
      ...(first.endedWatch === undefined ? {} : { endedWatch: first.endedWatch }),
      others: rest.map((item) => ({
        ...identityOf(item.target.link),
        startedAt: item.target.watch.startedAt,
        watch: item.next,
        ...checksBeforeOf(item.target),
        ...(item.endedWatch === undefined ? {} : { endedWatch: item.endedWatch }),
        ...(item.wake.includesRemarks === true ? { includesRemarks: true } : {}),
      })),
      wake: {
        ...combinePullRequestWatchWakes([first.wake, ...rest.map((item) => item.wake)]),
        ...(first.wake.includesRemarks === true ? { includesRemarks: true } : {}),
        sections: items.map(({ wake }) => ({
          text: wake.text,
          outcome: wake.notification.outcome,
          summary: wake.notification.summary,
        })),
        messageId: MessageId.make(`message:pr-watch:${uuid}`),
      },
    });
    yield* Effect.forEach(
      items,
      (item) =>
        woke(item.target).pipe(
          Effect.andThen(item.reason === undefined ? Effect.void : ended(item.target, item.reason)),
        ),
      { discard: true },
    );
  });

  const sendHeld = Effect.suspend(() => {
    const byThread = new Map<string, Array<HeldWake>>();
    for (const item of held) {
      byThread.set(item.target.thread.id, [...(byThread.get(item.target.thread.id) ?? []), item]);
    }
    held = [];
    return Effect.forEach(
      byThread.values(),
      ([first, ...rest]) =>
        rest.length === 0
          ? sendOne(first!)
          : // A watch that ended or moved during the pass fails the whole command; each then
            // goes on its own, as the orchestrator decides for it alone.
            sendTogether([first!, ...rest]).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                () => Effect.forEach([first!, ...rest], sendOne, { discard: true }),
              ),
            ),
      { discard: true },
    );
  });

  const finished = (
    groupKey: string,
    target: WatchTarget,
    detail: Pick<PullRequestDetail, "state" | "baseBranch" | "mergeCommitSha" | "mergedBy">,
  ) => {
    const reason = detail.state === "merged" ? "merged" : "closed";
    return endedByAgent(target)
      ? record(target, null).pipe(Effect.tap(() => ended(target, reason)))
      : hold({
          groupKey,
          target,
          next: null,
          wake: pullRequestWatchEndMessage({
            number: target.link.number,
            url: target.link.url,
            detail,
          }),
          reason,
        });
  };

  // A merged snapshot still gets one read, so the wake can name the merge commit.
  const endsWithoutRead = ({ thread }: WatchTarget): WatchEndReason | undefined =>
    thread.handoff?.state === "departed"
      ? "moved"
      : thread.settledOverride === "settled" || thread.settledAt !== null
        ? "settled"
        : thread.lineage.relationshipToParent === "subagent"
          ? "subagent"
          : undefined;

  const eachTarget = <E>(
    group: WatchGroup,
    step: (target: WatchTarget) => Effect.Effect<void, E>,
  ) =>
    Effect.forEach(group.targets, (target) =>
      step(target).pipe(
        Effect.as(true),
        Effect.catchCause((cause) => {
          lastReads.delete(group.key);
          return logFailure("pull request watch update failed", {
            threadId: target.thread.id,
            pullRequest: group.key,
          })(cause).pipe(Effect.as(false));
        }),
      ),
    ).pipe(Effect.map((landed) => landed.every(Boolean)));

  const watchOwners = (group: WatchGroup) =>
    new Set(
      group.targets.filter((target) => !endedByAgent(target)).map((target) => target.thread.id),
    );

  const finishWaits = (group: WatchGroup, state: "merged" | "closed") => {
    const first = group.targets[0]!;
    if (identityOf(first.link).host !== "github.com" || Option.isNone(queues)) return Effect.void;
    const prKey = threadPullRequestKeyOf(first.link);
    return queues.value
      .checkPullRequestWaits({
        type: "watch",
        projectId: first.thread.projectId,
        key: prKey,
        state,
        notified: watchOwners(group),
      })
      .pipe(Effect.catchCause(logFailure("pull request wait resolution failed", { prKey })));
  };

  // A merged PR's watch holds its thread from settling, so it must not wait out the host.
  const endMergedSnapshots = (group: WatchGroup) => {
    const merged = group.targets.filter((target) => target.link.snapshot?.state === "merged");
    if (merged.length === 0) return Effect.succeed(group);
    return eachTarget({ ...group, targets: merged }, (target) =>
      target.link.snapshot ? finished(group.key, target, target.link.snapshot) : Effect.void,
    ).pipe(
      Effect.tap(() => finishWaits(group, "merged")),
      Effect.as({ ...group, targets: group.targets.filter((target) => !merged.includes(target)) }),
    );
  };

  const referenceOf = (group: WatchGroup) => {
    const first = group.targets[0]!;
    return { projectId: first.thread.projectId, ...identityOf(first.link) };
  };

  const pullRequestOf = (group: WatchGroup) => threadPullRequestKeyOf(group.targets[0]!.link);

  const fingerprintOf = (group: WatchGroup) =>
    pullRequests.watchFingerprint(referenceOf(group)).pipe(
      Effect.catchCause(
        (cause): Effect.Effect<ProviderChangeRequestWatchFingerprint | null | "paused"> =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : providerFailureReason(cause) === "rate-limited"
              ? Effect.succeed("paused")
              : Effect.logDebug("pull request watch fingerprint failed", {
                  pullRequest: group.key,
                  cause,
                }).pipe(Effect.as(null)),
      ),
    );

  const adaptiveRetryLoop = Effect.fn("PullRequestWatchReactor.adaptiveRetry")(
    function* (prKey: string, delayMs: number) {
      while (true) {
        yield* Effect.sleep(Duration.millis(delayMs));
        adaptiveRetryRequested.delete(prKey);
        yield* readOnChange(prKey, { trigger: "push", force: true, fromAdaptiveRetry: true });
        if (!adaptiveRetryRequested.delete(prKey)) return;
      }
    },
    (effect, prKey) =>
      effect.pipe(
        Effect.catchCause(logFailure("pull request watch adaptive retry failed", { prKey })),
      ),
  );

  const scheduleAdaptiveRetry = (
    prKey: string,
    delayMs: number,
    options: ReadOptions,
  ): Effect.Effect<void> => {
    if (options.fromAdaptiveRetry === true) {
      return Effect.sync(() => void adaptiveRetryRequested.add(prKey));
    }
    if (adaptiveRetries === null) return Effect.void;
    return FiberMap.run(
      adaptiveRetries,
      prKey,
    )(adaptiveRetryLoop(prKey, delayMs)).pipe(Effect.asVoid);
  };

  // The retry fiber ends by itself, so only another caller may remove it.
  const cancelAdaptiveRetry = (prKey: string, options: ReadOptions): Effect.Effect<void> =>
    options.fromAdaptiveRetry === true || adaptiveRetries === null
      ? Effect.void
      : FiberMap.remove(adaptiveRetries, prKey);

  /**
   * Cached fingerprint or detail reads are only hints. When one disagrees with an open approval,
   * confirm against GitHub without cache before expiring any row.
   */
  const reconcileApprovalHint = Effect.fn("PullRequestWatchReactor.reconcileApprovalHint")(
    function* (input: {
      readonly prUrl: string;
      readonly state: "open" | "closed" | "merged";
      readonly headSha: string | null;
      readonly baseRef?: string | null | undefined;
    }) {
      if (Option.isNone(governanceOption)) return;
      const governance = governanceOption.value;
      const canonical = canonicalPullRequestUrl(input.prUrl);
      const pending = yield* governance
        .listApprovals({ status: "pending" })
        .pipe(Effect.orElseSucceed(() => []));
      const disagrees = pending.some((approval) => {
        if (canonicalPullRequestUrl(approval.prUrl) !== canonical) return false;
        if (input.state !== "open") return true;
        if (input.headSha !== null && approval.headSha !== input.headSha) return true;
        if (
          input.baseRef !== undefined &&
          input.baseRef !== null &&
          approval.baseRef !== input.baseRef
        ) {
          return true;
        }
        return false;
      });
      if (!disagrees) return;
      yield* governance
        .reconcilePullRequestFromForge(canonical)
        .pipe(
          Effect.asVoid,
          Effect.catchCause(
            logFailure("governance approval forge reconciliation failed", { prUrl: canonical }),
          ),
        );
    },
  );

  interface ApprovalWatchTarget {
    readonly prUrl: string;
    readonly repository: string;
    readonly number: number;
    readonly threadId: ThreadId;
    readonly headShas: ReadonlyArray<string>;
    readonly baseRefs: ReadonlyArray<string>;
  }

  const listPendingApprovalTargets = (
    excludeCanonicalUrls: ReadonlySet<string>,
  ): Effect.Effect<ReadonlyArray<ApprovalWatchTarget>> => {
    if (Option.isNone(governanceOption)) return Effect.succeed([]);
    return governanceOption.value.listApprovals({ status: "pending" }).pipe(
      Effect.map((approvals) => {
        const byUrl = new Map<
          string,
          {
            readonly prUrl: string;
            readonly repository: string;
            readonly number: number;
            readonly threadId: ThreadId;
            readonly headShas: Set<string>;
            readonly baseRefs: Set<string>;
          }
        >();
        for (const approval of approvals) {
          const parsed = parseGitHubPullRequestUrl(approval.prUrl);
          if (parsed === undefined) continue;
          if (excludeCanonicalUrls.has(parsed.canonicalUrl)) continue;
          const existing = byUrl.get(parsed.canonicalUrl);
          if (existing !== undefined) {
            existing.headShas.add(approval.headSha);
            existing.baseRefs.add(approval.baseRef);
            continue;
          }
          byUrl.set(parsed.canonicalUrl, {
            prUrl: parsed.canonicalUrl,
            repository: parsed.repository,
            number: parsed.number,
            threadId: approval.threadId,
            headShas: new Set([approval.headSha]),
            baseRefs: new Set([approval.baseRef]),
          });
        }
        return [...byUrl.values()].map((entry) => ({
          prUrl: entry.prUrl,
          repository: entry.repository,
          number: entry.number,
          threadId: entry.threadId,
          headShas: [...entry.headShas],
          baseRefs: [...entry.baseRefs],
        }));
      }),
      Effect.orElseSucceed(() => [] as ReadonlyArray<ApprovalWatchTarget>),
    );
  };

  const reconcileUnwatchedApprovalTarget = Effect.fn(
    "PullRequestWatchReactor.reconcileUnwatchedApprovalTarget",
  )(function* (target: ApprovalWatchTarget, forceInvalidate: boolean) {
    if (Option.isNone(governanceOption)) return;
    const governance = governanceOption.value;
    const shell = yield* projections
      .getThreadShell(target.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell !== null && shell.deletedAt === null) {
      const reference: PullRequestRef = {
        projectId: shell.projectId,
        host: "github.com",
        repository: target.repository,
        number: target.number,
      };
      if (forceInvalidate) {
        yield* pullRequests.invalidate({ reference }).pipe(Effect.ignore);
      }
      const fingerprintExit = yield* Effect.exit(pullRequests.watchFingerprint(reference));
      if (Exit.isSuccess(fingerprintExit)) {
        const fp = fingerprintExit.value;
        if (fp !== null && fp.state !== undefined) {
          const headMoved =
            fp.headSha !== undefined && target.headShas.some((sha) => sha !== fp.headSha);
          if (fp.state !== "open" || headMoved) {
            // Confirm with an uncached forge read so a cached fingerprint never expires a newer approval.
            yield* governance.reconcilePullRequestFromForge(target.prUrl).pipe(
              Effect.asVoid,
              Effect.catchCause(
                logFailure("governance approval forge reconciliation failed", {
                  prUrl: target.prUrl,
                }),
              ),
            );
          }
          return;
        }
        const detailExit = yield* Effect.exit(
          pullRequests.detail({ ...reference, allowStale: false }),
        );
        if (Exit.isSuccess(detailExit)) {
          const detail = detailExit.value;
          const headMoved =
            detail.headSha !== undefined && target.headShas.some((sha) => sha !== detail.headSha);
          const baseMoved = target.baseRefs.some((baseRef) => baseRef !== detail.baseBranch);
          if (detail.state !== "open" || headMoved || baseMoved) {
            yield* governance.reconcilePullRequestFromForge(target.prUrl).pipe(
              Effect.asVoid,
              Effect.catchCause(
                logFailure("governance approval forge reconciliation failed", {
                  prUrl: target.prUrl,
                }),
              ),
            );
          }
          return;
        }
      }
    }
    yield* governance
      .reconcilePullRequestFromForge(target.prUrl)
      .pipe(
        Effect.asVoid,
        Effect.catchCause(
          logFailure("governance approval forge reconciliation failed", { prUrl: target.prUrl }),
        ),
      );
  });

  const readGroup = Effect.fn("PullRequestWatchReactor.readGroup")(function* (
    group: WatchGroup,
    fingerprint: ProviderChangeRequestWatchFingerprint | null,
    options: ReadOptions,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const nowIso = isoFromMillis(now);
    const last = lastReads.get(group.key);
    const prevDurableOption = yield* stateStore
      .get(group.key)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const prevDurable = Option.getOrUndefined(prevDurableOption);
    const plan = planRead(group, last, prevDurable, fingerprint, now, options.force);
    if (!plan.detail) {
      if (fingerprint !== null && fingerprint.state !== undefined) {
        yield* reconcileApprovalHint({
          prUrl: group.targets[0]!.link.url,
          state: fingerprint.state,
          headSha: fingerprint.headSha ?? null,
        });
      }
      return;
    }
    const newWatch =
      last === undefined || group.targets.some((target) => !last.watches.has(watchKey(target)));
    let pending = newWatch ? undefined : last.pending;
    const restart = last?.remarksComplete === false && !pending;
    if (
      options.force ||
      newWatch ||
      restart ||
      (fingerprint !== null && last?.remarks !== fingerprint.remarks)
    ) {
      // A new watch, forced refresh, or changed host remarks needs a fresh view of every tail.
      threadTails.delete(group.key);
    }
    const reference = referenceOf(group);
    // Unconditionally invalidate cached reads on forced/webhook/refresh reads (even when fingerprint === null).
    if (options.force || fingerprint !== null || restart) {
      yield* pullRequests.invalidate({ reference });
    }
    const [detailRead, activityRead] = yield* Effect.all(
      [
        Effect.exit(pullRequests.detail({ ...reference, allowStale: false })),
        Effect.exit(
          plan.activity
            ? pullRequests.activity(reference, pending?.next ?? "conversation").pipe(Effect.asSome)
            : Effect.succeed(Option.none<ProviderChangeRequestActivity>()),
        ),
      ],
      { concurrency: 2 },
    );
    const firstTarget = group.targets[0]!;
    const prKey = threadPullRequestKeyOf(firstTarget.link);

    if (Exit.isFailure(detailRead)) {
      if (Cause.hasInterruptsOnly(detailRead.cause)) {
        return yield* Effect.failCause(detailRead.cause);
      }
      if (!pending) lastReads.delete(group.key);
      const unended = yield* endMergedSnapshots(group);
      if (unended.targets.length === 0) {
        return;
      }
      const { errorCode, lastError, retryAtMs } = providerFailureInfo(detailRead.cause);
      const consecutiveErrors = NonNegativeInt.make((prevDurable?.consecutiveErrors ?? 0) + 1);
      const backoffMs =
        ERROR_BACKOFF_MS[Math.min(consecutiveErrors - 1, ERROR_BACKOFF_MS.length - 1)]!;
      const nextRetryMs =
        retryAtMs !== null && retryAtMs > now
          ? Math.max(now + backoffMs, retryAtMs)
          : now + backoffMs;
      const nextRetryAt = isoFromMillis(nextRetryMs);
      const degradedNow = consecutiveErrors >= DEGRADED_ERROR_THRESHOLD;
      const health: PullRequestWatchHealth = degradedNow
        ? "degraded"
        : (prevDurable?.health ?? "healthy");
      const shouldEmitDegraded = degradedNow && (prevDurable?.degradedEmittedAt ?? null) === null;
      const degradedEmittedAt = shouldEmitDegraded
        ? nowIso
        : (prevDurable?.degradedEmittedAt ?? null);

      const errorRecord: PullRequestWatchStateStore.PullRequestWatchStateRecord = {
        watchKey: group.key,
        projectId: firstTarget.thread.projectId,
        host: reference.host,
        repository: reference.repository,
        number: PositiveInt.make(reference.number),
        url: firstTarget.link.url,
        headSha: prevDurable?.headSha ?? firstTarget.watch.headSha ?? null,
        prState: prevDurable?.prState ?? firstTarget.link.snapshot?.state ?? "open",
        mergeableState:
          prevDurable?.mergeableState ?? firstTarget.link.snapshot?.mergeability ?? null,
        rebaseRequired: prevDurable?.rebaseRequired ?? firstTarget.watch.rebaseRequired ?? false,
        checksDigest: prevDurable?.checksDigest ?? null,
        checksState: prevDurable?.checksState ?? firstTarget.link.snapshot?.checksState ?? null,
        checksTally: prevDurable?.checksTally ?? {
          passed: NonNegativeInt.make(0),
          failed: NonNegativeInt.make(0),
          pending: NonNegativeInt.make(0),
        },
        checksTransitionSeq: prevDurable?.checksTransitionSeq ?? 0,
        reviewState: prevDurable?.reviewState ?? firstTarget.link.snapshot?.reviewDecision ?? null,
        reviewDigest: prevDurable?.reviewDigest ?? null,
        health,
        consecutiveErrors,
        lastError,
        lastErrorCode: errorCode,
        degradedEmittedAt,
        lastCheckedAt: prevDurable?.lastCheckedAt ?? null,
        lastWebhookAt: prevDurable?.lastWebhookAt ?? null,
        nextPollAt: nextRetryAt,
        nextRetryAt,
        updatedAt: nowIso,
      };
      yield* stateStore
        .upsert(errorRecord)
        .pipe(
          Effect.catchCause(logFailure("pull request watch error state save failed", { prKey })),
        );

      if (degradedNow) {
        yield* eachTarget(unended, (target) => {
          const nextWatch = withDegradedHealth(target.watch, {
            lastErrorSummary: lastError,
            consecutiveErrors,
            nextRetryAt,
          });
          return watchesEqual(nextWatch, target.watch) ? Effect.void : record(target, nextWatch);
        });
        if (shouldEmitDegraded) {
          yield* Effect.forEach(
            unended.targets,
            (target) =>
              publishBusEvent({
                type: "pr.watch_degraded",
                busEventId: `prw:degraded:${prKey}:${nowIso}`,
                occurredAt: nowIso,
                projectId: target.thread.projectId,
                sourceThreadId: target.thread.id,
                prKey,
                number: target.link.number,
                url: target.link.url,
                headSha: target.watch.headSha ?? prevDurable?.headSha ?? null,
                health: "degraded",
                consecutiveErrors: PositiveInt.make(consecutiveErrors),
                errorCode,
                lastError,
                nextRetryAt,
              }),
            { discard: true },
          );
        }
      }
      return yield* Effect.failCause(detailRead.cause);
    }

    const detail = detailRead.value;
    yield* reconcileApprovalHint({
      prUrl: firstTarget.link.url,
      state: detail.state,
      headSha: detail.headSha ?? null,
      baseRef: detail.baseBranch,
    });
    for (const target of group.targets) {
      const life = lifeOf(target);
      const headSha = detail.headSha ?? life.headSha;
      const pushed = life.headSha !== null && headSha !== life.headSha;
      lives.set(lifeKey(target), {
        ...life,
        headSha,
        reads: life.reads + 1,
        ...(pushed
          ? { pushedAt: now, longestQuietMs: Math.max(life.longestQuietMs, now - life.pushedAt) }
          : {}),
      });
    }

    const checksTally = computeChecksTally(detail.checks);
    const checksDigest = computeChecksDigest(detail.checks);
    const checksState = computeChecksState(detail.checks);
    const checksTransitionSeq =
      checksDigest !== null && checksDigest !== (prevDurable?.checksDigest ?? null)
        ? (prevDurable?.checksTransitionSeq ?? 0) + 1
        : (prevDurable?.checksTransitionSeq ?? 0);
    const nextHeadSha = detail.headSha ?? prevDurable?.headSha ?? null;

    if (detail.state !== "open") {
      lastReads.delete(group.key);
      yield* cancelAdaptiveRetry(prKey, options);
      yield* finishWaits(group, detail.state);
      const closedRecord: PullRequestWatchStateStore.PullRequestWatchStateRecord = {
        watchKey: group.key,
        projectId: firstTarget.thread.projectId,
        host: reference.host,
        repository: reference.repository,
        number: PositiveInt.make(reference.number),
        url: firstTarget.link.url,
        headSha: nextHeadSha,
        prState: detail.state,
        mergeableState: detail.mergeability,
        rebaseRequired: detail.rebaseRequired === true,
        checksDigest,
        checksState,
        checksTally,
        checksTransitionSeq,
        reviewState: detail.reviewDecision ?? null,
        reviewDigest: prevDurable?.reviewDigest ?? null,
        health: "healthy",
        consecutiveErrors: NonNegativeInt.make(0),
        lastError: null,
        lastErrorCode: null,
        degradedEmittedAt: null,
        lastCheckedAt: nowIso,
        lastWebhookAt:
          options.trigger === "webhook" ? nowIso : (prevDurable?.lastWebhookAt ?? null),
        nextPollAt: null,
        nextRetryAt: null,
        updatedAt: nowIso,
      };
      yield* stateStore
        .upsert(closedRecord)
        .pipe(
          Effect.catchCause(logFailure("pull request watch close state save failed", { prKey })),
        );
      if (detail.state === "merged") {
        const mergedAtIso =
          detail.mergedAt !== null &&
          detail.mergedAt !== undefined &&
          Number.isFinite(Date.parse(detail.mergedAt))
            ? IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(Date.parse(detail.mergedAt))))
            : null;
        yield* Effect.forEach(
          group.targets,
          (target) =>
            publishBusEvent({
              type: "pr.merged",
              busEventId: `prw:merged:${prKey}:${detail.mergeCommitSha ?? nextHeadSha ?? nowIso}`,
              occurredAt: nowIso,
              projectId: target.thread.projectId,
              sourceThreadId: target.thread.id,
              prKey,
              number: target.link.number,
              url: target.link.url,
              headSha: nextHeadSha,
              baseBranch: detail.baseBranch,
              mergeCommitSha: detail.mergeCommitSha ?? null,
              mergedBy: detail.mergedBy?.login ?? null,
              mergedAt: mergedAtIso,
            }),
          { discard: true },
        );
      }
      return yield* eachTarget(group, (target) => finished(group.key, target, detail));
    }

    // A failed comments read leaves remarks incomplete, so the next pass reads them again;
    // checks, head and conflicts from the detail still reach the evaluator.
    const readFailed = (cause: Cause.Cause<PullRequestService.PullRequestError>) => {
      threadTails.delete(group.key);
      if (providerFailureReason(cause) === "rate-limited") return Effect.void;
      if (pending) {
        const failures = pending.failures + 1;
        pending = failures >= CURSOR_FAILURE_LIMIT ? undefined : { ...pending, failures };
      }
      return logFailure("pull request watch activity read failed", { pullRequest: group.key })(
        cause,
      );
    };
    if (Exit.isFailure(activityRead)) yield* readFailed(activityRead.cause);
    const page = Exit.isSuccess(activityRead)
      ? Option.getOrUndefined(activityRead.value)
      : undefined;
    let remarks: ReadonlyArray<PullRequestComment> | null = null;
    let reread = false;
    let deferredThrough = last?.deferredThrough;
    // Only top-level remarks have continuation cursors. Missing threads require a fresh read.
    if (page && (!page.commentsTruncated || page.reviewThreadsTruncated === false)) {
      const next = page.nextRemarks;
      const stamp = fingerprint?.remarks ?? group.fingerprint;
      if (next && !pending) {
        pending = {
          // Without a host date, only timestamps already seen before this scan are safe.
          startedAt: Math.max(page.remarksReadAt ?? 0, deferredThrough ?? 0),
          failures: 0,
          fingerprint: stamp,
          next,
          seen: new Set(),
          comments: new Map(),
          reviewThreads: page.reviewThreads,
        };
      }
      // A cycle invalidates the scan. A fresh prefix can give us a usable cursor again.
      const cursor = [next?.commentsAfter, next?.reviewsAfter].join("\n");
      if (next && pending?.seen.has(cursor)) {
        pending = undefined;
      } else if (pending) {
        const since = Math.min(
          ...group.targets.map(({ watch }) => Date.parse(watch.remarksThrough)),
        );
        for (const comment of page.comments) {
          if (Date.parse(comment.editedAt ?? comment.createdAt) >= since) {
            pending.comments.set(comment.id, comment);
          }
        }
        if (next) {
          pending.seen.add(cursor);
          pending = { ...pending, next, failures: 0 };
        }
      }
      if (!next) {
        const result = yield* Effect.exit(
          readRemarks(
            group.key,
            reference,
            pending ? [...pending.comments.values()] : page.comments,
            pending?.reviewThreads ?? page.reviewThreads,
            now,
            fingerprint === null ? QUIET_REREAD_MS : FINGERPRINT_REREAD_MS,
          ),
        );
        if (Exit.isFailure(result)) yield* readFailed(result.cause);
        else if (result.value === null) pending = undefined;
        else remarks = result.value;
        if (pending && remarks) {
          // A newer tail must not advance past an edit to a page read in an earlier sweep.
          const { startedAt } = pending;
          const snapshot = remarks.filter((comment) => {
            const at = Date.parse(comment.editedAt ?? comment.createdAt);
            if (at <= startedAt) return true;
            deferredThrough = Math.max(deferredThrough ?? 0, at);
            return false;
          });
          reread = snapshot.length !== remarks.length || pending.fingerprint !== stamp;
          remarks = snapshot;
          pending = undefined;
        }
      }
    }
    // A fresh host read can still show the commit before the push. Leave those watches
    // unread so the next pass also fetches any remarks they missed, and schedule a 15s follow-up.
    const targets = group.targets.filter(
      ({ watch }) =>
        watch.pushedAt === undefined ||
        watch.headSha === null ||
        (detail.headSha !== undefined && detail.headSha !== watch.headSha) ||
        now - Date.parse(watch.pushedAt) >= PUSH_GRACE_MS,
    );
    const running = detail.checks.some((check) => check.status === "pending");
    const hasStalePushGrace = targets.length < group.targets.length;
    if (hasStalePushGrace) {
      yield* scheduleAdaptiveRetry(prKey, PUSH_RETRY_MS, options);
    } else {
      yield* cancelAdaptiveRetry(prKey, options);
    }

    const nextHealth: PullRequestWatchHealth =
      detail.mergeability === "conflicting" ? "conflicting" : "healthy";
    const reviewDecision = detail.reviewDecision ?? null;
    const reviewDigest = computeReviewDigest(reviewDecision, remarks);
    const nextPollAt = isoFromMillis(
      now + (hasStalePushGrace ? PUSH_RETRY_MS : SWEEP_MINUTES * 60_000),
    );

    const durableRecord: PullRequestWatchStateStore.PullRequestWatchStateRecord = {
      watchKey: group.key,
      projectId: firstTarget.thread.projectId,
      host: reference.host,
      repository: reference.repository,
      number: PositiveInt.make(reference.number),
      url: firstTarget.link.url,
      headSha: nextHeadSha,
      prState: detail.state,
      mergeableState: detail.mergeability,
      rebaseRequired: detail.rebaseRequired === true,
      checksDigest,
      checksState,
      checksTally,
      checksTransitionSeq,
      reviewState: reviewDecision,
      reviewDigest: reviewDigest ?? prevDurable?.reviewDigest ?? null,
      health: nextHealth,
      consecutiveErrors: NonNegativeInt.make(0),
      lastError: null,
      lastErrorCode: null,
      degradedEmittedAt: null,
      lastCheckedAt: nowIso,
      lastWebhookAt: options.trigger === "webhook" ? nowIso : (prevDurable?.lastWebhookAt ?? null),
      nextPollAt,
      nextRetryAt: null,
      updatedAt: nowIso,
    };
    yield* stateStore
      .upsert(durableRecord)
      .pipe(Effect.catchCause(logFailure("pull request watch state save failed", { prKey })));

    lastReads.set(group.key, {
      ...(pending && { pending }),
      ...(deferredThrough !== undefined && { deferredThrough }),
      at:
        plan.activity || last === undefined
          ? (threadTails.get(group.key)?.fetchedAt ?? now)
          : last.at,
      fingerprint: group.fingerprint,
      inFlight: detail.mergeability === "unknown" || running,
      ...(running &&
        pullRequests.pollsChecks(detail.provider) && {
          pendingChecks: checksFingerprint(detail.checks),
        }),
      remarksComplete: plan.activity
        ? remarks !== null && !reread
        : (last?.remarksComplete ?? false),
      watches: new Set(targets.map(watchKey)),
      status: fingerprint?.status ?? null,
      remarks: fingerprint?.remarks ?? null,
    });

    const failingJobs = computeFailingJobs(detail.checks);
    const totalChecksCount = NonNegativeInt.make(
      checksTally.passed + checksTally.failed + checksTally.pending,
    );

    yield* eachTarget({ ...group, targets }, (target) =>
      Effect.gen(function* () {
        const previousHeadSha = target.watch.headSha ?? prevDurable?.headSha ?? null;
        if (previousHeadSha !== null && nextHeadSha !== null && previousHeadSha !== nextHeadSha) {
          yield* publishBusEvent({
            type: "pr.head_updated",
            busEventId: `prw:head_updated:${prKey}:${previousHeadSha}:${nextHeadSha}`,
            occurredAt: nowIso,
            projectId: target.thread.projectId,
            sourceThreadId: target.thread.id,
            prKey,
            number: target.link.number,
            url: target.link.url,
            previousHeadSha,
            headSha: nextHeadSha,
            headBranch: detail.headBranch,
            trigger:
              options.trigger === "webhook"
                ? "webhook"
                : target.watch.pushedAt !== undefined
                  ? "push"
                  : "poll",
          });
        }

        const report = evaluatePullRequestWatch(target.watch, detail, remarks, now);
        // The tally and read time let clients show live checks without a host read of their own.
        const next: ThreadPullRequestWatch = {
          ...report.next,
          checksTally,
          lastCheckedAt: nowIso,
        };
        let emittedChecksFailed = false;
        let emittedReviewUpdated = false;
        for (const change of report.changes) {
          if (change.kind === "checks-passed") {
            yield* publishBusEvent({
              type: "pr.checks_passed",
              busEventId: `prw:checks_passed:${prKey}:${report.next.headSha ?? "unknown"}:t${checksTransitionSeq}:${checksDigest ?? "none"}`,
              occurredAt: nowIso,
              projectId: target.thread.projectId,
              sourceThreadId: target.thread.id,
              prKey,
              number: target.link.number,
              url: target.link.url,
              headSha: report.next.headSha,
              passedCount: checksTally.passed,
              totalCount: totalChecksCount,
              requiredOnly: change.required,
              checksDigest,
            });
          } else if (
            (change.kind === "checks-failed" || change.kind === "checks-finished") &&
            !emittedChecksFailed
          ) {
            emittedChecksFailed = true;
            const failedNames =
              failingJobs.length > 0
                ? failingJobs.map((job) => job.name)
                : change.kind === "checks-failed"
                  ? change.failed.map((check) => check.name)
                  : change.failing.map((check) => check.name);
            yield* publishBusEvent({
              type: "pr.checks_failed",
              busEventId: `prw:checks_failed:${prKey}:${report.next.headSha ?? "unknown"}:t${checksTransitionSeq}:${checksDigest ?? "none"}`,
              occurredAt: nowIso,
              projectId: target.thread.projectId,
              sourceThreadId: target.thread.id,
              prKey,
              number: target.link.number,
              url: target.link.url,
              headSha: report.next.headSha,
              failedChecks: failedNames,
              failingJobs: [...failingJobs],
              passedCount: checksTally.passed,
              pendingCount: checksTally.pending,
              totalCount: totalChecksCount,
              checksDigest,
            });
          } else if (change.kind === "conflicting") {
            yield* publishBusEvent({
              type: "pr.conflict_detected",
              // A pass interrupted after this publish repeats it with the same id, so the bus drops it.
              busEventId: `pr.conflict_detected:${target.thread.id}:${prKey}:${report.next.headSha ?? "unknown"}`,
              occurredAt: nowIso,
              projectId: target.thread.projectId,
              sourceThreadId: target.thread.id,
              prKey,
              number: target.link.number,
              url: target.link.url,
              headSha: report.next.headSha,
              baseBranch: detail.baseBranch,
              mergeableState: "conflicting",
              rebaseRequired: detail.rebaseRequired === true,
            });
          } else if (change.kind === "remarks") {
            const reviewRemarks = change.remarks.filter(
              (remark) => remark.kind === "review" || remark.reviewState !== null,
            );
            for (const reviewRemark of reviewRemarks) {
              emittedReviewUpdated = true;
              const trimmedBody = reviewRemark.body.trim();
              yield* publishBusEvent({
                type: "pr.review_updated",
                busEventId: `prw:review:${prKey}:${reviewRemark.id}:${reviewRemark.editedAt ?? reviewRemark.createdAt}`,
                occurredAt: nowIso,
                projectId: target.thread.projectId,
                sourceThreadId: target.thread.id,
                prKey,
                number: target.link.number,
                url: target.link.url,
                headSha: report.next.headSha,
                reviewDecision,
                reviewerLogin: reviewRemark.author?.login ?? null,
                reviewState: reviewRemark.reviewState,
                summary: trimmedBody.length > 0 ? clampSummary(trimmedBody) : null,
                reviewUrl:
                  reviewRemark.url !== null && reviewRemark.url.trim().length > 0
                    ? reviewRemark.url.trim()
                    : null,
                reviewId: reviewRemark.id,
              });
            }
          }
        }

        if (
          !emittedReviewUpdated &&
          target.watch.awaitingBaseline !== "all" &&
          reviewDecision !== null &&
          prevDurable?.reviewState !== undefined &&
          prevDurable.reviewState !== reviewDecision
        ) {
          yield* publishBusEvent({
            type: "pr.review_updated",
            busEventId: `prw:review_decision:${prKey}:${report.next.headSha ?? "unknown"}:${reviewDecision}`,
            occurredAt: nowIso,
            projectId: target.thread.projectId,
            sourceThreadId: target.thread.id,
            prKey,
            number: target.link.number,
            url: target.link.url,
            headSha: report.next.headSha,
            reviewDecision,
            reviewerLogin: null,
            reviewState: reviewDecision,
            summary: null,
            reviewUrl: null,
            reviewId: null,
          });
        }

        if (report.changes.length > 0) {
          const wake = {
            ...pullRequestWatchMessage({
              number: target.link.number,
              url: target.link.url,
              baseBranch: detail.baseBranch,
              headSha: report.next.headSha,
              report,
            }),
            includesRemarks: report.changes.some((change) => change.kind === "remarks"),
          };
          // An ending watch keeps what this pass saw, so watching again starts from it.
          return yield* hold(
            report.exhausted
              ? {
                  groupKey: group.key,
                  target,
                  next: null,
                  endedWatch: next,
                  wake,
                  reason: "comment-limit",
                }
              : { groupKey: group.key, target, next, wake },
          );
        }
        return yield* watchesEqual(next, target.watch) ? Effect.void : record(target, next);
      }),
    );
  });

  const pollChecks = Effect.fn("PullRequestWatchReactor.pollChecks")(function* (group: WatchGroup) {
    const last = lastReads.get(group.key);
    if (
      last?.pendingChecks === undefined ||
      !group.targets.some(({ watch }) => watch.checksPending)
    )
      return;
    // GitLab's fingerprint sees pipeline changes before its cached detail and checks expire.
    if (last.status !== null) {
      const fingerprint = yield* fingerprintOf(group);
      if (fingerprint === "paused" || fingerprint?.status === last.status) return;
      if (fingerprint !== null)
        return yield* readGroup(group, fingerprint, { trigger: "poll", force: false });
    }
    const reference = referenceOf(group);
    const result = yield* pullRequests.checks(reference);
    if (
      !result ||
      (result.state === "open" && checksFingerprint(result.checks) === last.pendingChecks)
    )
      return;
    // Check results carry no head SHA. Confirm the transition against fresh detail before waking.
    yield* pullRequests.invalidate({ reference });
    yield* readGroup(group, null, { trigger: "poll", force: true });
  });

  // Each trigger names its own span.
  const pass = Effect.fnUntraced(function* (
    trigger: "sweep" | "checks" | { readonly pullRequest: string },
    options: ReadOptions = { trigger: "poll", force: false },
  ) {
    if (
      trigger === "checks" &&
      !lastReads.values().some((read) => read.pendingChecks !== undefined)
    ) {
      return;
    }
    held = [];
    const threads = yield* projections.getThreadsWithPullRequests();
    const targets = threads.flatMap((thread) =>
      visibleThreadPullRequests(thread.pullRequests ?? []).flatMap((link) =>
        link.watch === undefined ||
        (typeof trigger === "object" && threadPullRequestKeyOf(link) !== trigger.pullRequest)
          ? []
          : [{ thread, link, watch: link.watch }],
      ),
    );
    if (trigger === "sweep") {
      const present = new Set(targets.map(lifeKey));
      yield* Effect.forEach(
        [...lives].filter(([key]) => !present.has(key)),
        ([key, life]) => reportEnd(key, life, "stopped"),
        { discard: true },
      );
    }
    const byPullRequest = new Map<string, Array<WatchTarget>>();
    const ending: Array<readonly [WatchTarget, WatchEndReason]> = [];
    for (const target of targets) {
      // Group by project because checkout access differs; one failure must not end another project's watches.
      const key = `${target.thread.projectId} ${threadPullRequestKeyOf(target.link)}`;
      if (trigger === "checks") {
        const last = lastReads.get(key);
        if (last?.pendingChecks === undefined || !last.watches.has(watchKey(target))) continue;
      }
      lifeOf(target);
      const reason = endsWithoutRead(target);
      if (reason !== undefined) {
        ending.push([target, reason]);
        continue;
      }
      // The watch must survive a failed handoff, but it cannot wake the source during the move.
      if (target.thread.handoff?.state === "departing") continue;
      byPullRequest.set(key, [...(byPullRequest.get(key) ?? []), target]);
    }
    const groups = [...byPullRequest].map(([key, members]): WatchGroup => ({
      key,
      targets: members,
      fingerprint: [...new Set(members.map(snapshotFingerprint))].toSorted().join("\n"),
    }));
    if (trigger === "sweep") {
      currentGroups = groups;
      for (const cache of [lastReads, threadTails]) {
        for (const key of cache.keys()) if (!byPullRequest.has(key)) cache.delete(key);
      }
      yield* stateStore
        .pruneInactive(new Set(byPullRequest.keys()))
        .pipe(Effect.catchCause(logFailure("pull request watch state prune failed", {})));
    }
    yield* Effect.forEach(
      ending,
      ([target, reason]) =>
        record(target, null).pipe(
          Effect.tap(() => ended(target, reason)),
          Effect.catchCause(
            logFailure("pull request watch stop failed", {
              threadId: target.thread.id,
              pullRequest: threadPullRequestKeyOf(target.link),
            }),
          ),
        ),
      { discard: true },
    );
    if (trigger === "checks") {
      yield* Effect.forEach(
        groups,
        (group) =>
          pollChecks(group).pipe(
            Effect.catchCause(
              logFailure("pull request watch checks failed", { pullRequest: group.key }),
            ),
          ),
        { concurrency: GROUP_READS, discard: true },
      );
      return yield* sendHeld;
    }
    const forceRead = options.force || typeof trigger === "object";
    const watchedCanonicalPrUrls = new Set(
      groups.map((group) => canonicalPullRequestUrl(group.targets[0]!.link.url)),
    );
    const unwatchedApprovalTargets =
      trigger === "sweep" ? yield* listPendingApprovalTargets(watchedCanonicalPrUrls) : [];

    // Every fingerprint is asked for at once so the host can batch them, and each group reads
    // as soon as its own answer lands rather than waiting on the slowest host.
    const reads = yield* Semaphore.make(GROUP_READS);
    yield* Effect.all(
      [
        trigger === "sweep" && Option.isSome(queues)
          ? queues.value
              .checkPullRequestWaits({
                type: "sweep",
                read: pullRequests.watchFingerprint,
                watched: new Map(groups.map((group) => [group.key, watchOwners(group)])),
              })
              .pipe(Effect.catchCause(logFailure("pull request wait check failed", {})))
          : Effect.void,
        Effect.forEach(
          groups,
          (group) =>
            Effect.gen(function* () {
              // The host just reported a change or a refresh was requested, so a cached fingerprint may predate it.
              if (forceRead) yield* pullRequests.invalidate({ reference: referenceOf(group) });
              const fingerprint = yield* fingerprintOf(group);
              const last = lastReads.get(group.key);
              // Open pull request views refresh only when the host state moved.
              if (
                forceRead &&
                fingerprint !== null &&
                fingerprint !== "paused" &&
                (last === undefined ||
                  last.status !== fingerprint.status ||
                  last.remarks !== fingerprint.remarks)
              ) {
                yield* pullRequests.invalidate(
                  { reference: referenceOf(group) },
                  { notifyReaders: true },
                );
              }
              if (fingerprint === "paused" && !options.force) {
                yield* endMergedSnapshots(group);
                return;
              }
              yield* reads.withPermit(
                readGroup(group, fingerprint === "paused" ? null : fingerprint, {
                  ...options,
                  force: forceRead,
                }).pipe(
                  Effect.catchCause(
                    logFailure("pull request watch check failed", { pullRequest: group.key }),
                  ),
                ),
              );
            }),
          { concurrency: "unbounded", discard: true },
        ),
        Effect.forEach(
          unwatchedApprovalTargets,
          (target) =>
            reconcileUnwatchedApprovalTarget(target, forceRead).pipe(
              Effect.catchCause(
                logFailure("governance approval sweep check failed", { prUrl: target.prUrl }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        ),
      ],
      { concurrency: 3, discard: true },
    );
    yield* sendHeld;
  }, passes.withPermit);

  const sweepPass = pass("sweep", { trigger: "poll", force: false }).pipe(
    Effect.catchCause(logFailure("pull request watch sweep failed", {})),
    Effect.withSpan("PullRequestWatchReactor.sweep"),
  );
  // Each watched pull request resolves its project, so one sweep reads the project list once.
  const sweep = pullRequests.withSharedProjectReads(sweepPass);

  const readOnChange = (
    pullRequest: string,
    options: ReadOptions = { trigger: "poll", force: true },
  ) =>
    pass({ pullRequest }, options).pipe(
      Effect.catchCause(logFailure("pull request watch change read failed", { pullRequest })),
      Effect.withSpan("PullRequestWatchReactor.readOnChange"),
    );

  // A full read, since an unchanged fingerprint or snapshot would otherwise skip the detail.
  const readThreadWatches = (threadId: ThreadId) =>
    projections.getThreadsWithPullRequests(threadId).pipe(
      Effect.flatMap((threads) =>
        Effect.forEach(
          threads.flatMap((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? [])
              .filter((link) => link.watch !== undefined)
              .map((link) => [thread.projectId, threadPullRequestKeyOf(link)] as const),
          ),
          ([projectId, pullRequest]) =>
            // After any pass in flight, which could record a read from before the merge.
            passes
              .withPermit(Effect.sync(() => lastReads.delete(`${projectId} ${pullRequest}`)))
              .pipe(Effect.andThen(readOnChange(pullRequest))),
          { discard: true },
        ),
      ),
      Effect.catchCause(logFailure("pull request watch read after a merge failed", { threadId })),
    );

  const refreshWatch: PullRequestWatchReactor["Service"]["refreshWatch"] = Effect.fn(
    "PullRequestWatchReactor.refreshWatch",
  )(function* (input) {
    const nowIso = isoFromMillis(yield* Clock.currentTimeMillis);
    const threads = yield* projections
      .getThreadsWithPullRequests(input?.threadId)
      .pipe(Effect.orElseSucceed(() => []));
    const normalizedHost = input?.host?.trim().toLowerCase();
    const normalizedRepo = input?.repository?.trim().toLowerCase();
    const matchedWatchKeys = new Set<string>();
    const matchedPrKeys = new Set<string>();

    for (const thread of threads) {
      if (input?.projectId !== undefined && thread.projectId !== input.projectId) continue;
      for (const link of visibleThreadPullRequests(thread.pullRequests ?? [])) {
        if (link.watch === undefined) continue;
        const normalized = normalizeThreadPullRequestKey(link);
        if (normalizedHost !== undefined && normalized.host.toLowerCase() !== normalizedHost) {
          continue;
        }
        if (
          normalizedRepo !== undefined &&
          normalized.repository.toLowerCase() !== normalizedRepo
        ) {
          continue;
        }
        if (input?.number !== undefined && link.number !== input.number) continue;
        const prKey = threadPullRequestKeyOf(link);
        const key = `${thread.projectId} ${prKey}`;
        matchedWatchKeys.add(key);
        matchedPrKeys.add(prKey);
      }
    }

    if (matchedWatchKeys.size > 0) {
      yield* stateStore
        .clearBackoff({ watchKeys: [...matchedWatchKeys], nowIso })
        .pipe(Effect.catchCause(logFailure("pull request watch clearBackoff failed", {})));
      yield* passes.withPermit(
        Effect.sync(() => {
          for (const key of matchedWatchKeys) {
            lastReads.delete(key);
          }
        }),
      );
      yield* Effect.forEach(
        matchedPrKeys,
        (prKey) => readOnChange(prKey, { trigger: "poll", force: true }),
        { discard: true },
      );
    }

    const stored = yield* stateStore
      .list({
        ...(input?.projectId === undefined ? {} : { projectId: input.projectId }),
        ...(input?.host === undefined ? {} : { host: input.host }),
        ...(input?.repository === undefined ? {} : { repository: input.repository }),
        ...(input?.number === undefined ? {} : { number: input.number }),
      })
      .pipe(Effect.orElseSucceed(() => []));
    const filtered =
      input?.threadId !== undefined
        ? stored.filter((row) => matchedWatchKeys.has(row.watchKey))
        : stored;
    return {
      refreshed: NonNegativeInt.make(matchedPrKeys.size),
      watches: filtered.map(PullRequestWatchStateStore.toPullRequestWatchStatusRecord),
    };
  });

  const forkWebhookReconcile = (prKey: string, reconcile: Effect.Effect<void>) =>
    webhookReconciles !== null
      ? FiberMap.run(webhookReconciles, prKey)(reconcile).pipe(Effect.asVoid)
      : Effect.forkDetach(reconcile).pipe(
          Effect.tap((fiber) =>
            Effect.sync(() => {
              detachedReconciles.add(fiber);
              fiber.addObserver(() => detachedReconciles.delete(fiber));
            }),
          ),
          Effect.asVoid,
        );

  const ingestGitHubWebhook: PullRequestWatchReactor["Service"]["ingestGitHubWebhook"] = Effect.fn(
    "PullRequestWatchReactor.ingestGitHubWebhook",
  )(function* (input) {
    const now = yield* Clock.currentTimeMillis;
    const nowIso = isoFromMillis(now);
    const isNew = yield* stateStore
      .recordWebhookDeliveryIfNew({
        deliveryKey: input.deliveryKey,
        eventName: input.eventName,
        receivedAt: nowIso,
        expiresAt: isoFromMillis(now + WEBHOOK_DELIVERY_TTL_MS),
      })
      .pipe(Effect.orElseSucceed(() => true));
    if (!isNew) {
      return { duplicate: true, matchedWatchKeys: [] };
    }

    const selectors = extractGitHubWebhookSelectors(input.eventName, input.payload);
    const targetHost = (input.host ?? "github.com").trim().toLowerCase();
    const targetRepo = (selectors.repository ?? input.repository ?? "").trim().toLowerCase();
    if (targetRepo.length === 0) {
      return { duplicate: false, matchedWatchKeys: [] };
    }

    const threads = yield* projections
      .getThreadsWithPullRequests()
      .pipe(Effect.orElseSucceed(() => []));
    const storedStates = yield* stateStore
      .list({ host: targetHost, repository: targetRepo })
      .pipe(Effect.orElseSucceed(() => []));
    const storedHeadByWatchKey = new Map(
      storedStates.map((row) => [row.watchKey, row.headSha] as const),
    );

    const exactMatchedKeys = new Set<string>();
    const exactMatchedPrKeys = new Set<string>();
    const repoWatchKeys = new Set<string>();
    const repoPrKeys = new Set<string>();

    for (const thread of threads) {
      for (const link of visibleThreadPullRequests(thread.pullRequests ?? [])) {
        if (link.watch === undefined) continue;
        const normalized = normalizeThreadPullRequestKey(link);
        if (normalized.host.toLowerCase() !== targetHost) continue;
        if (normalized.repository.toLowerCase() !== targetRepo) continue;
        const prKey = threadPullRequestKeyOf(link);
        const key = `${thread.projectId} ${prKey}`;
        repoWatchKeys.add(key);
        repoPrKeys.add(prKey);

        const knownSha = link.watch.headSha ?? storedHeadByWatchKey.get(key) ?? null;
        const matchesNumber = selectors.prNumbers.has(link.number);
        const matchesSha = knownSha !== null && selectors.headShas.has(knownSha);
        if (matchesNumber || matchesSha) {
          exactMatchedKeys.add(key);
          exactMatchedPrKeys.add(prKey);
        }
      }
    }

    const useRepoFallback =
      exactMatchedKeys.size === 0 &&
      (selectors.isForcePushOrSync || selectors.prNumbers.size === 0);
    const matchedWatchKeys = useRepoFallback ? [...repoWatchKeys] : [...exactMatchedKeys];
    const matchedPrKeys = useRepoFallback ? [...repoPrKeys] : [...exactMatchedPrKeys];

    if (matchedWatchKeys.length > 0) {
      yield* stateStore
        .markWebhookReceived({
          watchKeys: matchedWatchKeys,
          receivedAt: nowIso,
          nextPollAt: nowIso,
        })
        .pipe(
          Effect.catchCause(logFailure("pull request watch webhook timestamp save failed", {})),
        );
      // GitHub waits at most 10s for the reply, so the reconcile runs in its own fiber
      // and never waits for a sweep on the request path.
      yield* Effect.forEach(
        matchedPrKeys,
        (prKey) =>
          forkWebhookReconcile(
            prKey,
            // After any pass in flight, which could record a read from before the delivery.
            passes
              .withPermit(
                Effect.sync(() => {
                  for (const key of matchedWatchKeys) {
                    if (key.endsWith(` ${prKey}`)) lastReads.delete(key);
                  }
                }),
              )
              .pipe(Effect.andThen(readOnChange(prKey, { trigger: "webhook", force: true }))),
          ),
        { discard: true },
      );
    }

    if (targetHost === "github.com") {
      const watchedUrls = new Set(
        threads.flatMap((thread) =>
          visibleThreadPullRequests(thread.pullRequests ?? []).flatMap((link) =>
            link.watch !== undefined && matchedPrKeys.includes(threadPullRequestKeyOf(link))
              ? [canonicalPullRequestUrl(link.url)]
              : [],
          ),
        ),
      );
      const pendingTargets = yield* listPendingApprovalTargets(watchedUrls);
      const matchingApprovalTargets = pendingTargets.filter((target) => {
        if (target.repository !== targetRepo) return false;
        const matchesNumber = selectors.prNumbers.has(target.number);
        const matchesSha = target.headShas.some((sha) => selectors.headShas.has(sha));
        return matchesNumber || matchesSha || useRepoFallback;
      });
      yield* Effect.forEach(
        matchingApprovalTargets,
        (target) =>
          forkWebhookReconcile(
            `approval:${target.prUrl}`,
            reconcileUnwatchedApprovalTarget(target, true),
          ),
        { discard: true },
      );
    }

    return { duplicate: false, matchedWatchKeys };
  });

  const drain: PullRequestWatchReactor["Service"]["drain"] = Effect.gen(function* () {
    if (webhookReconciles !== null) {
      yield* FiberMap.awaitEmpty(webhookReconciles).pipe(Effect.ignore);
    }
    yield* Fiber.awaitAll([...detachedReconciles]);
    yield* passes.withPermit(Effect.void);
  }).pipe(Effect.withSpan("PullRequestWatchReactor.drain"));

  const start: PullRequestWatchReactor["Service"]["start"] = Effect.fn(
    "PullRequestWatchReactor.start",
  )(function* () {
    webhookReconciles = yield* FiberMap.make<string>();
    adaptiveRetries = yield* FiberMap.make<string>();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        webhookReconciles = null;
        adaptiveRetries = null;
      }),
    );

    // Reading a thread's watches as its agent's merge or close ends lets them end at once.
    const agentReads = yield* FiberMap.make<string>();
    const finished = new Set<string>();
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (event.type === "run.updated") {
          // A run can stop before its command reports that it ended.
          const commands = agentEnds.get(event.threadId);
          if (commands === undefined || !isTerminalRunStatus(event.payload.status)) {
            return Effect.void;
          }
          for (const id of commands.keys()) if (!finished.has(id)) commands.delete(id);
          if (commands.size === 0) agentEnds.delete(event.threadId);
          return Effect.void;
        }
        if (event.type !== "turn-item.updated") return Effect.void;
        const item = event.payload;
        if (finished.has(item.id)) return Effect.void;
        const closes =
          item.type === "command_execution" && isChangeRequestCloseCommand(item.input)
            ? changeRequestsClosedBy(item.input)
            : undefined;
        if (closes === undefined) {
          // An update can reveal `auto` after an earlier one, without the input, counted it.
          const commands = agentEnds.get(event.threadId);
          if (commands?.delete(item.id) === true && commands.size === 0) {
            agentEnds.delete(event.threadId);
          }
          return Effect.void;
        }
        const commands = agentEnds.get(event.threadId) ?? new Map();
        agentEnds.set(event.threadId, commands);
        commands.set(item.id, closes);
        if (isOrchestrationV2WorkActive(item.status)) return Effect.void;
        finished.add(item.id);
        const done = Effect.sync(() => {
          commands.delete(item.id);
          if (commands.size === 0 && agentEnds.get(event.threadId) === commands) {
            agentEnds.delete(event.threadId);
          }
        });
        // Some providers report a command that failed as completed.
        return Effect.andThen(
          item.status === "completed" &&
            !(item.type === "command_execution" && commandIndicatesFailure(item))
            ? Effect.void
            : done,
          FiberMap.run(
            agentReads,
            item.id,
          )(readThreadWatches(event.threadId).pipe(Effect.ensuring(done))),
        );
      }).pipe(Effect.catchCause(logFailure("pull request watch command stream failed", {}))),
    );
    // One feed per pull request: the host keeps one subscription per pull request and account.
    const feeds = yield* FiberMap.make<string>();
    const follow = Effect.gen(function* () {
      const wanted = new Map(currentGroups.map((group) => [pullRequestOf(group), group]));
      const stale = Array.from(feeds, ([pullRequest]) => pullRequest).filter(
        (pullRequest) => !wanted.has(pullRequest),
      );
      yield* Effect.forEach(stale, (pullRequest) => FiberMap.remove(feeds, pullRequest), {
        discard: true,
      });
      for (const [pullRequest, group] of wanted) {
        if (yield* FiberMap.has(feeds, pullRequest)) continue;
        // An ended feed restarts here, so a host that refused it is asked again each sweep.
        const feed = yield* pullRequests.changes(referenceOf(group));
        yield* FiberMap.run(
          feeds,
          pullRequest,
        )(
          feed.pipe(
            // A review sends an event per comment; those landing during a read make one more.
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.runForEach(() => readOnChange(pullRequest)),
          ),
        );
      }
    });
    // A watch's first read is its baseline, so it reads now: CI that finishes before the next
    // sweep would otherwise be taken as old news and never wake the thread. A push or rerun
    // clears a watch's checks answer, and its queued wakes wait for the read that sets it again.
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (event.type !== "thread.pull-request-synced") return Effect.void;
        const unread = visibleThreadPullRequests(event.payload.pullRequests ?? []).flatMap((link) =>
          link.watch === undefined ||
          (lives.has(lifeKeyOf(event.threadId, link, link.watch)) &&
            link.watch.checksPending !== undefined)
            ? []
            : [threadPullRequestKeyOf(link)],
        );
        return Effect.forEach(
          new Set(unread),
          (prKey) => readOnChange(prKey, { trigger: "push", force: true }),
          { discard: true },
        );
      }).pipe(Effect.catchCause(logFailure("pull request watch event stream failed", {}))),
    );
    yield* forkParked(
      pullRequests
        .withSharedProjectReads(pass("checks"))
        .pipe(
          Effect.catchCause(logFailure("pull request watch checks pass failed", {})),
          Effect.withSpan("PullRequestWatchReactor.checks"),
          Effect.delay(CHECKS_INTERVAL),
          Effect.forever,
        ),
    );
    yield* forkParked(
      // Feeds resolve their projects inside the sweep's shared reads, before they fork.
      pullRequests
        .withSharedProjectReads(Effect.andThen(sweepPass, follow))
        .pipe(Effect.repeat(Schedule.spaced(`${SWEEP_MINUTES} minutes`)), Effect.asVoid),
    );
  });

  return {
    start,
    sweep,
    drain,
    refreshWatch,
    ingestGitHubWebhook,
  } satisfies PullRequestWatchReactor["Service"];
});

/** @public */
export const makeFromSource = Effect.flatMap(PullRequestWatchSource, makeWithSource);

/** @public */
export const make = Effect.flatMap(PullRequestService.PullRequestService, makeWithSource);

export const layer = Layer.effect(PullRequestWatchReactor, make);

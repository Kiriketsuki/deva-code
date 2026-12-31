import {
  canonicalJsonDigest,
  CoordinatorCardLink,
  cardLinkLabel,
  MAX_CARD_LINKS,
  COORDINATOR_VISUAL_DIFF_MAX_LENGTH,
  CommandId,
  CoordinatorDecisionActor,
  CoordinatorDecisionId,
  CoordinatorDecisionStatus,
  type CoordinatorDecisionItem,
  type CoordinatorExternalEvent,
  CoordinatorNeedsYouQuestion,
  CoordinatorNeedsYouAnswer,
  needsYouQuestions,
  CONSTITUTION_PROPOSAL_OPTION,
  CoordinatorNeedsYouCategory,
  CoordinatorNeedsYouConstitutionProposal,
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouOption,
  CoordinatorNeedsYouPriority,
  CoordinatorNeedsYouStatus,
  type CoordinatorNeedsYouItem,
  CoordinatorQueueConflictError,
  type CoordinatorQueueError,
  CoordinatorQueueNotFoundError,
  CoordinatorQueuePersistenceError,
  type CoordinatorQueueSnapshot,
  CoordinatorQueueValidationError,
  type CoordinatorQueuesDismissNeedsYouInput,
  type CoordinatorQueuesDismissNeedsYouResult,
  type CoordinatorQueuesOverrideDecisionInput,
  type CoordinatorQueuesOverrideDecisionResult,
  type CoordinatorQueuesQueryInput,
  type CoordinatorQueuesAnswerNeedsYouBatchInput,
  type CoordinatorQueuesAnswerNeedsYouBatchResult,
  type CoordinatorQueuesResolveNeedsYouInput,
  type CoordinatorQueuesResolveNeedsYouResult,
  type CoordinatorQueuesResolveWaitInput,
  type CoordinatorQueuesResolveWaitResult,
  type CoordinatorQueuesRetrySteerInput,
  type CoordinatorQueuesRetrySteerResult,
  CoordinatorSteerDelivery,
  CoordinatorSteerStatus,
  CoordinatorVisualArtifact,
  CoordinatorWaitId,
  CoordinatorWaitKind,
  CoordinatorWaitStatus,
  type CoordinatorWaitItem,
  type GovernanceError,
  type MessageEnvelope,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@deva/contracts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import { NEEDS_YOU_ANSWER_MESSAGE_PREFIX, needsYouAnswerMark } from "@deva/shared/needsYouAnswer";
import { PullRequestProviderError } from "@deva/source-control-core/server/PullRequestProvider";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { BotDecisions } from "../bots/BotDecisions.ts";
import {
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { SAFE_IMAGE_FILE_EXTENSIONS } from "../imageMime.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { PROPOSAL_RESULT, readProposalAnswer, saveProposalAnswer } from "./constitutionProposal.ts";
import { endTunes, settleEndedTunes } from "./constitutionTune.ts";
import * as GovernanceEventSink from "./GovernanceEventSink.ts";
import { parseGitHubPullRequestUrl } from "./GovernanceForgeGateway.ts";
import {
  buildMergeApprovalNeedsYouItem,
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
  type MergeApprovalQueueRow,
  parseMergeApprovalNeedsYouId,
} from "./mergeApprovalNeedsYou.ts";
import {
  publishThreadConstitutionSummary,
  ThreadConstitutionService,
} from "./ThreadConstitutionService.ts";
import * as ThreadGovernanceService from "./ThreadGovernanceService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const MAX_OPEN_WAITS_PER_THREAD = 100;
const MAX_OPEN_NEEDS_YOU_PER_THREAD = 50;
const MAX_DECISIONS_PER_THREAD = 500;
const MAX_STEER_ERROR_CHARS = 500;
const PENDING_STEER_TIMEOUT_MINUTES = 2;
const isProviderError = Schema.is(PullRequestProviderError);
const PR_WAKE_RETRY_MS = 120_000;

type ReadFingerprint = PullRequestService.PullRequestService["Service"]["watchFingerprint"];

type PullRequestCheck =
  | {
      readonly type: "sweep";
      readonly read: ReadFingerprint;
      readonly watched?: ReadonlyMap<string, ReadonlySet<ThreadId>>;
    }
  | {
      readonly type: "add";
      readonly read: ReadFingerprint;
      readonly id: CoordinatorWaitId;
      readonly own: boolean;
    }
  | {
      readonly type: "watch";
      readonly projectId: ProjectId;
      readonly key: string;
      readonly state: "merged" | "closed";
      readonly notified: ReadonlySet<ThreadId>;
    };

function pullRequestTarget(key: string, url?: string | null) {
  const short = /^(?:github\.com\/)?([\w.-]+\/[\w.-]+)#(\d+)$/i.exec(key.trim());
  const parse = (value: string) => parseGitHubPullRequestUrl(value.split(/[?#]/, 1)[0]!);
  const fromKey = short
    ? parseGitHubPullRequestUrl(`https://github.com/${short[1]}/pull/${short[2]}`)
    : parse(key);
  const fromUrl = url ? parse(url) : undefined;
  if (fromKey && fromUrl && fromKey.canonicalUrl !== fromUrl.canonicalUrl) return;
  const pr = fromKey ?? fromUrl;
  if (!pr || !Number.isSafeInteger(pr.number) || pr.number < 1) return;
  return { ...pr, key: `${pr.repository}#${pr.number}` };
}

function nextPullRequestCheck(
  state: "open" | "invalid" | PullRequestProviderError | null | undefined,
  now: number,
  createdAt: string,
) {
  if (state === "open") {
    const age = now - Date.parse(createdAt);
    const minutes = age >= 86_400_000 ? 30 : age >= 3_600_000 ? 10 : 0;
    return { reason: null, retryAt: minutes ? now + minutes * 60_000 : null };
  }
  if (state === "invalid") {
    return { reason: "This wait needs a GitHub pull request URL or owner/name#12.", retryAt: null };
  }
  if (state?.reason === "rate-limited" || state?.reason === "failed") {
    return {
      reason:
        state.reason === "rate-limited"
          ? "GitHub rate limit reached. The server will check again after the limit resets."
          : "GitHub could not return this pull request. The server will try again.",
      retryAt: Math.max(now + 120_000, state.retryAt ?? 0),
    };
  }
  return {
    reason:
      "Cannot read this pull request. Check the repository, number and GitHub account. No wake until access returns.",
    retryAt: now + 3_600_000,
  };
}

export interface AddWaitInput {
  readonly threadId: ThreadId;
  readonly callerThreadId?: ThreadId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly label: string;
  readonly kind: CoordinatorWaitKind;
  readonly targetKey: string;
  readonly targetThreadId?: ThreadId | null | undefined;
  readonly targetUrl?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly wakeOnResolve?: boolean | undefined;
}

export interface ListWaitsInput {
  readonly threadId?: ThreadId | undefined;
  readonly status?: CoordinatorWaitStatus | undefined;
}

export interface AddNeedsYouInput {
  readonly id?: CoordinatorNeedsYouId;
  readonly threadId: ThreadId;
  readonly projectId?: ProjectId | null | undefined;
  readonly title: string;
  readonly summary: string;
  readonly category: CoordinatorNeedsYouCategory;
  readonly priority?: CoordinatorNeedsYouPriority | undefined;
  readonly links?: readonly CoordinatorCardLink[] | undefined;
  readonly questions?: readonly CoordinatorNeedsYouQuestion[] | undefined;
  readonly dedupeKey?: string | undefined;
  readonly options?: ReadonlyArray<CoordinatorNeedsYouOption> | undefined;
  readonly allowCustomAnswer?: boolean | undefined;
  readonly defaultTaken?: string | null | undefined;
  readonly visualArtifact?: CoordinatorVisualArtifact | null | undefined;
  /** Only the Constitution tool of a helper sets it. No tool or client input carries it. */
  readonly constitutionProposal?: CoordinatorNeedsYouConstitutionProposal | undefined;
}

export interface ListNeedsYouInput {
  readonly threadId?: ThreadId | undefined;
  readonly status?: CoordinatorNeedsYouStatus | undefined;
  readonly category?: CoordinatorNeedsYouCategory | undefined;
}

export interface RecordDecisionInput {
  readonly threadId: ThreadId;
  readonly projectId?: ProjectId | null | undefined;
  readonly actor?: CoordinatorDecisionActor | undefined;
  readonly category?: CoordinatorNeedsYouCategory | undefined;
  readonly title: string;
  readonly chosenOption: string;
  readonly rationale: string;
  readonly alternatives?: ReadonlyArray<string> | undefined;
  readonly reversible?: boolean | undefined;
  readonly visualArtifact?: CoordinatorVisualArtifact | null | undefined;
}

export interface ListDecisionsInput {
  readonly threadId?: ThreadId | undefined;
  readonly status?: CoordinatorDecisionStatus | undefined;
  readonly category?: CoordinatorNeedsYouCategory | undefined;
}

export interface ResolveWaitsByTargetInput {
  readonly waitId?: CoordinatorWaitId;
  readonly kind: CoordinatorWaitKind;
  readonly targetKey: string;
  readonly resolutionSummary: string;
  readonly eventId?: string | undefined;
  readonly wakeOwners?: boolean | undefined;
}

type QueueMaker =
  | { readonly kind: "user" }
  | { readonly kind: "agent"; readonly threadId?: ThreadId | undefined };
type QueueEntity = "decision" | "needs_you" | "wait";

export class CoordinatorQueueService extends Context.Service<
  CoordinatorQueueService,
  {
    readonly getSnapshot: (
      input?: CoordinatorQueuesQueryInput,
    ) => Effect.Effect<CoordinatorQueueSnapshot, CoordinatorQueueError>;
    readonly subscribe: (
      input?: CoordinatorQueuesQueryInput,
    ) => Stream.Stream<CoordinatorQueueSnapshot, CoordinatorQueueError>;
    readonly subscribeMutations: () => Stream.Stream<void>;
    /** The event bus resolves drained thread waits in its own transaction, then calls this. */
    readonly notifyWaitsChanged: Effect.Effect<void>;

    readonly addWait: (
      input: AddWaitInput,
    ) => Effect.Effect<CoordinatorWaitItem, CoordinatorQueueError>;
    readonly checkPullRequestWaits: (
      input: PullRequestCheck,
    ) => Effect.Effect<void, CoordinatorQueueError>;
    readonly resolveWait: (
      input: CoordinatorQueuesResolveWaitInput & {
        /** The thread that resolves the wait. Its own wait sends it no wake by default. */
        readonly resolvedByThreadId?: ThreadId | undefined;
      },
    ) => Effect.Effect<CoordinatorQueuesResolveWaitResult, CoordinatorQueueError>;
    readonly itemOwner: (
      entity: QueueEntity,
      id: string,
    ) => Effect.Effect<ThreadId, CoordinatorQueueError>;
    readonly listWaits: (
      input?: ListWaitsInput,
    ) => Effect.Effect<ReadonlyArray<CoordinatorWaitItem>, CoordinatorQueueError>;

    readonly addNeedsYou: (
      input: AddNeedsYouInput,
    ) => Effect.Effect<
      CoordinatorNeedsYouItem & { readonly attachmentHint?: string },
      CoordinatorQueueError
    >;
    readonly answerNeedsYouBatch: (
      input: CoordinatorQueuesAnswerNeedsYouBatchInput & { readonly maker: QueueMaker },
    ) => Effect.Effect<CoordinatorQueuesAnswerNeedsYouBatchResult, CoordinatorQueueError>;
    readonly resolveNeedsYou: (
      input: CoordinatorQueuesResolveNeedsYouInput & { readonly maker: QueueMaker },
    ) => Effect.Effect<CoordinatorQueuesResolveNeedsYouResult, CoordinatorQueueError>;
    readonly dismissNeedsYou: (
      input: CoordinatorQueuesDismissNeedsYouInput & { readonly maker?: QueueMaker | undefined },
    ) => Effect.Effect<CoordinatorQueuesDismissNeedsYouResult, CoordinatorQueueError>;
    /** Ends, closes and settles each helper that is due, and the helper of a thread that closed. */
    readonly closeEndedHelpers: (endedId?: ThreadId) => Effect.Effect<void, CoordinatorQueueError>;
    readonly listNeedsYou: (
      input?: ListNeedsYouInput,
    ) => Effect.Effect<ReadonlyArray<CoordinatorNeedsYouItem>, CoordinatorQueueError>;

    readonly recordDecision: (
      input: RecordDecisionInput,
    ) => Effect.Effect<CoordinatorDecisionItem, CoordinatorQueueError>;
    readonly overrideDecision: (
      input: CoordinatorQueuesOverrideDecisionInput & { readonly maker: QueueMaker },
    ) => Effect.Effect<CoordinatorQueuesOverrideDecisionResult, CoordinatorQueueError>;
    readonly listDecisions: (
      input?: ListDecisionsInput,
    ) => Effect.Effect<ReadonlyArray<CoordinatorDecisionItem>, CoordinatorQueueError>;

    readonly retrySteer: (
      input: CoordinatorQueuesRetrySteerInput & { readonly maker: QueueMaker },
    ) => Effect.Effect<CoordinatorQueuesRetrySteerResult, CoordinatorQueueError>;

    readonly resolveWaitsByTarget: (
      input: ResolveWaitsByTargetInput,
    ) => Effect.Effect<ReadonlyArray<CoordinatorWaitItem>, CoordinatorQueueError>;
    readonly onExternalEvent: (
      event: CoordinatorExternalEvent,
    ) => Effect.Effect<ReadonlyArray<CoordinatorWaitItem>, CoordinatorQueueError>;
  }
>()("deva/orchestration-v2/CoordinatorQueueService") {}

const WaitRow = Schema.Struct({
  id: CoordinatorWaitId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  label: Schema.String,
  kind: CoordinatorWaitKind,
  targetKey: Schema.String,
  targetThreadId: Schema.NullOr(ThreadId),
  targetUrl: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(Schema.String),
  status: CoordinatorWaitStatus,
  wakeOnResolve: Schema.Number,
  resolutionSummary: Schema.NullOr(Schema.String),
  resolvedByEventId: Schema.NullOr(Schema.String),
  wakeStatus: CoordinatorSteerStatus,
  wakeError: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  resolvedAt: Schema.NullOr(Schema.String),
});

const LinksJson = Schema.fromJsonString(Schema.Array(CoordinatorCardLink));
const encodeLinks = Schema.encodeEffect(LinksJson);
const QuestionsJson = Schema.fromJsonString(Schema.Array(CoordinatorNeedsYouQuestion));
// Persist the first item id and order so a retry from any card reproduces the same message.
const AnswersJson = Schema.fromJsonString(
  Schema.Struct({
    batchId: CoordinatorNeedsYouId,
    position: Schema.Int,
    answers: Schema.optionalKey(Schema.Array(CoordinatorNeedsYouAnswer)),
  }),
);
const encodeAnswers = Schema.encodeEffect(AnswersJson);
const encodeQuestions = Schema.encodeEffect(QuestionsJson);

const ProposalJson = Schema.fromJsonString(CoordinatorNeedsYouConstitutionProposal);
const encodeProposal = Schema.encodeEffect(ProposalJson);

const NeedsYouRow = Schema.Struct({
  id: CoordinatorNeedsYouId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  title: Schema.String,
  summary: Schema.String,
  category: CoordinatorNeedsYouCategory,
  priority: CoordinatorNeedsYouPriority,
  options: Schema.fromJsonString(Schema.Array(CoordinatorNeedsYouOption)),
  links: Schema.NullOr(LinksJson),
  questions: Schema.NullOr(QuestionsJson),
  dedupeKey: Schema.NullOr(Schema.String),
  revision: Schema.Int,
  response: Schema.NullOr(AnswersJson),
  allowCustomAnswer: Schema.Number,
  defaultTaken: Schema.NullOr(Schema.String),
  visualArtifact: Schema.NullOr(Schema.fromJsonString(CoordinatorVisualArtifact)),
  constitutionProposal: Schema.NullOr(ProposalJson),
  status: CoordinatorNeedsYouStatus,
  chosenOptionId: Schema.NullOr(Schema.String),
  humanNote: Schema.NullOr(Schema.String),
  steerStatus: CoordinatorSteerStatus,
  steerDelivery: Schema.NullOr(CoordinatorSteerDelivery),
  steerRunId: Schema.NullOr(RunId),
  steerError: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  resolvedAt: Schema.NullOr(Schema.String),
});

const DecisionRow = Schema.Struct({
  id: CoordinatorDecisionId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  sourceNeedsYouId: Schema.NullOr(CoordinatorNeedsYouId),
  actor: CoordinatorDecisionActor,
  category: CoordinatorNeedsYouCategory,
  title: Schema.String,
  chosenOption: Schema.String,
  rationale: Schema.String,
  alternatives: Schema.fromJsonString(Schema.Array(Schema.String)),
  reversible: Schema.Number,
  visualArtifact: Schema.NullOr(Schema.fromJsonString(CoordinatorVisualArtifact)),
  status: CoordinatorDecisionStatus,
  version: Schema.Int,
  overrideChoice: Schema.NullOr(Schema.String),
  overrideNote: Schema.NullOr(Schema.String),
  overriddenAt: Schema.NullOr(Schema.String),
  steerStatus: CoordinatorSteerStatus,
  steerDelivery: Schema.NullOr(CoordinatorSteerDelivery),
  steerRunId: Schema.NullOr(RunId),
  steerError: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

const decodeWaitRows = Schema.decodeUnknownEffect(Schema.Array(WaitRow));
const decodeNeedsYouRows = Schema.decodeUnknownEffect(Schema.Array(NeedsYouRow));
const decodeDecisionRows = Schema.decodeUnknownEffect(Schema.Array(DecisionRow));
const encodeOptions = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(CoordinatorNeedsYouOption)),
);
const encodeAlternatives = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeVisualArtifact = Schema.encodeEffect(Schema.fromJsonString(CoordinatorVisualArtifact));

const toWaitItem = (row: typeof WaitRow.Type): CoordinatorWaitItem => ({
  id: row.id,
  threadId: row.threadId,
  projectId: row.projectId,
  label: row.label,
  kind: row.kind,
  targetKey: row.targetKey,
  targetThreadId: row.targetThreadId,
  targetUrl: row.targetUrl,
  summary:
    row.kind === "pr" && row.status === "open" && row.wakeError
      ? [row.summary, row.wakeError].filter(Boolean).join("\n")
      : row.summary,
  status: row.status,
  wakeOnResolve: row.wakeOnResolve === 1,
  resolutionSummary: row.resolutionSummary,
  resolvedByEventId: row.resolvedByEventId,
  wakeStatus: row.wakeStatus,
  wakeError: row.wakeError,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  resolvedAt: row.resolvedAt,
});

const toNeedsYouItem = (row: typeof NeedsYouRow.Type): CoordinatorNeedsYouItem => ({
  id: row.id,
  threadId: row.threadId,
  projectId: row.projectId,
  title: row.title,
  summary: row.summary,
  category: row.category,
  priority: row.priority,
  options: row.options,
  ...(row.links === null ? {} : { links: row.links }),
  ...(row.questions === null ? {} : { questions: row.questions }),
  dedupeKey: row.dedupeKey,
  revision: row.revision,
  ...(row.response?.answers === undefined ? {} : { answers: row.response.answers }),
  allowCustomAnswer: row.allowCustomAnswer === 1,
  defaultTaken: row.defaultTaken,
  visualArtifact: row.visualArtifact,
  ...(row.constitutionProposal === null ? {} : { constitutionProposal: row.constitutionProposal }),
  status: row.status,
  chosenOptionId: row.chosenOptionId,
  humanNote: row.humanNote,
  steerStatus: row.steerStatus,
  steerDelivery: row.steerDelivery,
  steerRunId: row.steerRunId,
  steerError: row.steerError,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  resolvedAt: row.resolvedAt,
});

const toDecisionItem = (row: typeof DecisionRow.Type): CoordinatorDecisionItem => ({
  id: row.id,
  threadId: row.threadId,
  projectId: row.projectId,
  sourceNeedsYouId: row.sourceNeedsYouId,
  actor: row.actor,
  category: row.category,
  title: row.title,
  chosenOption: row.chosenOption,
  rationale: row.rationale,
  alternatives: row.alternatives,
  reversible: row.reversible === 1,
  visualArtifact: row.visualArtifact,
  status: row.status,
  version: row.version,
  overrideChoice: row.overrideChoice,
  overrideNote: row.overrideNote,
  overriddenAt: row.overriddenAt,
  steerStatus: row.steerStatus,
  steerDelivery: row.steerDelivery,
  steerRunId: row.steerRunId,
  steerError: row.steerError,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const isDomainError = (error: unknown): error is CoordinatorQueueError =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  (error._tag === "CoordinatorQueueNotFoundError" ||
    error._tag === "CoordinatorQueueConflictError" ||
    error._tag === "CoordinatorQueueValidationError" ||
    error._tag === "CoordinatorQueuePersistenceError");

const mapPersistenceError =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, CoordinatorQueueError, R> =>
    effect.pipe(
      Effect.mapError((cause) =>
        isDomainError(cause) ? cause : new CoordinatorQueuePersistenceError({ operation, cause }),
      ),
    );

const formatErrorSummary = (error: unknown): string => {
  const raw =
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim().length > 0
      ? error.message.trim()
      : "Failed to deliver steer message to thread.";
  return raw.slice(0, MAX_STEER_ERROR_CHARS);
};

const needsYouCommandId = (id: CoordinatorNeedsYouId) => CommandId.make(`coord:needs-you:${id}`);
const needsYouMessageId = (id: CoordinatorNeedsYouId) =>
  MessageId.make(`${NEEDS_YOU_ANSWER_MESSAGE_PREFIX}${id}`);

const decisionOverrideCommandId = (id: CoordinatorDecisionId, version: number) =>
  CommandId.make(`coord:decision-override:${id}:v${version}`);
const decisionOverrideMessageId = (id: CoordinatorDecisionId, version: number) =>
  MessageId.make(`coord:decision-override:${id}:v${version}`);

const waitWakeCommandId = (id: CoordinatorWaitId) => CommandId.make(`coord:wait:${id}`);
const waitWakeMessageId = (id: CoordinatorWaitId) => MessageId.make(`coord:wait:${id}`);

// Match references to evidence, not topics like "Should we take a screenshot?" or "Edit app.ts?".
function missingCardEvidence(input: AddNeedsYouInput) {
  const pictures = new Set<string>();
  const visual = input.visualArtifact;
  if (visual?.kind === "image") pictures.add(visual.attachmentId);
  const text = [input.title, input.summary, input.defaultTaken ?? ""];
  const addOptions = (options: readonly CoordinatorNeedsYouOption[]) => {
    for (const option of options) {
      text.push(option.label, option.description ?? "");
      if (option.image) pictures.add(option.image.attachmentId);
    }
  };
  addOptions(input.options ?? []);
  for (const question of input.questions ?? []) {
    text.push(question.prompt);
    if (question.image) pictures.add(question.image.attachmentId);
    addOptions(question.options);
  }

  const named = new Set<string>();
  const imageFiles = new Set<string>();
  let refersToPicture = false;
  const files = new Set(
    input.links?.filter((link) => link.kind === "file").map((link) => link.target),
  );
  if (visual?.kind === "diff" && visual.filePath) files.add(visual.filePath);
  for (const field of text) {
    const line = field.replace(/[*\x60]/g, "");
    for (const match of line.matchAll(
      /\b(?:picture|image|screenshot|photo)s?\s+#?([a-z]|\d+)\b(?!\.\w)/gi,
    )) {
      if (/\b(?:docker|container|disk|base|vm)\s+$/i.test(line.slice(0, match.index))) continue;
      // Lowercase "a" before a word is usually an article, as in "picture a new layout".
      if (
        (match[1] === "a" || match[1] === "I") &&
        /^\s+(?!or\b|and\b)[a-z]/i.test(line.slice(match.index + match[0].length))
      )
        continue;
      named.add(match[1]!.toLowerCase());
      const next = /^\s*(?:or\b|and\b|vs\.?|\/)\s*([A-Z]|\d+)\b/.exec(
        line.slice(match.index + match[0].length),
      );
      if (next) named.add(next[1]!.toLowerCase());
    }
    // "See the screenshot" points at evidence. "Should users see the photo?" asks about a feature.
    refersToPicture ||=
      /(?:^|[.!?:;(\n])\s*(?:please\s+)?see\s+(?:the\s+)?(?:image|picture|screenshot|photo)s?\b(?=\s*(?:$|[.,!?:;)]|for\b))/i.test(
        line,
      ) ||
      /\b(?:attached|enclosed)\s+(?:image|picture|screenshot|photo)s?\b/i.test(line) ||
      /\b(?:image|picture|screenshot|photo)s?\s+(?:(?:is |are )?attached|below|above|shown here)\b/i.test(
        line,
      ) ||
      /!\[[^\]\n]*\]\(/.test(line);
    for (const match of line.matchAll(
      /\b(attached file|see file|see the file|attached|see|screenshot|picture|image)\s+['"]?([\w./-]+\.[a-z0-9]+)\b/gi,
    )) {
      const file = match[2]!;
      if (/^v?\d+(?:\.\d+)+$/i.test(file)) continue;
      if (/\.(png|jpe?g|gif|webp|svg|avif|bmp|heic)$/i.test(file)) imageFiles.add(file);
      else if (
        /^(?:attached|see (?:the )?file)/i.test(match[1]!) &&
        !files.has(file) &&
        ![...files].some((path) => path.endsWith("/" + file))
      )
        return "If the reader needs the file, add it to links with kind file and a workspace-relative target.";
    }
  }
  if (pictures.size < Math.max(named.size, imageFiles.size, Number(refersToPicture))) {
    return "If the reader needs the named pictures, attach each as a question or option image (attachmentId or absolute path) or an image visualArtifact.";
  }
  return null;
}

// Only capable clients request this page. Legacy queue snapshots and actor types stay unchanged.
export const listBotNeedsYou = Effect.fn("CoordinatorQueueService.listBotNeedsYou")(function* (
  ...args: Parameters<BotDecisions["Service"]["inbox"]>
) {
  const page = yield* (yield* BotDecisions).inbox(...args);
  return {
    ...page,
    items: page.items.map((item) => ({
      ...item,
      kind: "botDecision" as const,
      id: CoordinatorNeedsYouId.make(item.decisionId),
    })),
  };
});

const botReference = (id: string) => id.startsWith("bot-decision:");
const readOnlyBot = () => invalid("id", "Use the Bot decision card for this request.");

const invalid = (field: string, reason: string) =>
  new CoordinatorQueueValidationError({ field, reason });

type AnswerInput = CoordinatorQueuesAnswerNeedsYouBatchInput["items"][number];

const normalizeQuestionKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

const fallbackQuestionKey = (input: AddNeedsYouInput) => {
  const identity = input.questions
    ? { prompts: input.questions.map((q) => normalizeQuestionKey(q.prompt)) }
    : { labels: (input.options ?? []).map((option) => normalizeQuestionKey(option.label)) };
  return `${normalizeQuestionKey(input.title)}:${canonicalJsonDigest(identity)}`;
};

const validateAnswer = Effect.fnUntraced(function* (
  item: CoordinatorNeedsYouItem,
  input: AnswerInput,
  allowWholeReply: boolean,
) {
  let chosenOptionId = trimOrNull(input.chosenOptionId);
  let humanNote = trimOrNull(input.humanNote);
  if (
    allowWholeReply &&
    item.questions &&
    !input.answers &&
    !chosenOptionId &&
    humanNote &&
    item.questions.every((question) => question.allowCustomAnswer !== false)
  ) {
    return { chosenOptionId, humanNote };
  }
  if (!item.questions && !input.answers) {
    if (!chosenOptionId && !humanNote)
      return yield* invalid("chosenOptionId", "Choose an option or provide a note.");
    if (
      chosenOptionId &&
      item.options.length &&
      !item.options.some((o) => o.id === chosenOptionId)
    ) {
      return yield* invalid(
        "chosenOptionId",
        `Option '${chosenOptionId}' does not match any offered option.`,
      );
    }
    if (!chosenOptionId && !item.allowCustomAnswer)
      return yield* invalid("chosenOptionId", "Choose one of the offered options.");
    return { chosenOptionId, humanNote };
  }
  if (chosenOptionId || (humanNote && !item.questions))
    return yield* invalid("answers", "Use one answer format per item.");
  const questions = needsYouQuestions(item);
  if (input.answers?.length !== questions.length)
    return yield* invalid("answers", "Answer every question exactly once.");
  for (const question of questions) {
    const answer = input.answers.find((a) => a.questionId === question.id);
    if (!answer) return yield* invalid("answers", `Missing answer for '${question.id}'.`);
    const { optionIds } = answer;
    const custom = trimOrNull(answer.customText);
    if ((!optionIds.length && !custom) || (custom && question.allowCustomAnswer === false)) {
      return yield* invalid("answers", `Provide an allowed answer for '${question.id}'.`);
    }
    if (
      (!question.multiSelect && optionIds.length > 1) ||
      new Set(optionIds).size !== optionIds.length ||
      optionIds.some((id) => !question.options.some((option) => option.id === id))
    ) {
      return yield* invalid("answers", `Invalid option selection for '${question.id}'.`);
    }
    if (!item.questions) {
      chosenOptionId = optionIds[0] ?? null;
      humanNote = custom;
    }
  }
  return { chosenOptionId, humanNote };
});

const formatAnswerLines = (item: CoordinatorNeedsYouItem) => {
  if (!item.questions || !item.answers) {
    const label =
      item.options.find((o) => o.id === item.chosenOptionId)?.label ?? item.chosenOptionId;
    return [`Answer: ${[label, item.humanNote].filter(Boolean).join("; note: ")}`];
  }
  const lines = item.questions.map((question) => {
    const answer = item.answers?.find((a) => a.questionId === question.id);
    const labels = answer?.optionIds
      .map((id) => question.options.find((o) => o.id === id)?.label ?? id)
      .join(", ");
    return `${question.prompt}: ${[labels, answer?.customText?.trim()].filter(Boolean).join("; note: ")}`;
  });
  if (item.humanNote) lines.push(`Note: ${item.humanNote}`);
  return lines;
};

/**
 * The clients hide a card mark at the start of a line. With the indent only a real mark starts a
 * line, so a note or a title cannot hide words from the person. The breaks are those of `^` with `m`.
 */
const indentExtraLines = (text: string) => text.replace(/\r\n|[\n\r\u2028\u2029]/g, "\n  ");

const formatNeedsYouSteerText = (items: readonly CoordinatorNeedsYouItem[]) =>
  `Answers to open questions:\n${items
    .map((item) =>
      [
        `${needsYouAnswerMark(item.id, item.revision ?? 1)}${indentExtraLines(item.title)}`,
        ...formatAnswerLines(item).map((line) => `- ${indentExtraLines(line)}`),
      ].join("\n"),
    )
    // Without the empty line, Markdown puts the next title into the list item above it.
    .join("\n\n")}`;

const formatDecisionOverrideSteerText = (decision: CoordinatorDecisionItem): string =>
  [
    `[Coordinator Decision Overridden] ${decision.title}`,
    `Previous choice: ${decision.chosenOption}`,
    `New choice: ${decision.overrideChoice ?? ""}`,
    ...(decision.overrideNote !== null && decision.overrideNote.trim().length > 0
      ? [`Override note: ${decision.overrideNote.trim()}`]
      : []),
    `Decision ID: ${decision.id} (v${decision.version})`,
  ].join("\n");

const formatWaitWakeText = (wait: CoordinatorWaitItem): string =>
  [
    `[Coordinator Wait Resolved] ${wait.label}`,
    `Target: ${wait.kind}:${wait.targetKey}`,
    ...(wait.resolutionSummary !== null && wait.resolutionSummary.trim().length > 0
      ? [`Summary: ${wait.resolutionSummary.trim()}`]
      : []),
    `Wait ID: ${wait.id}`,
  ].join("\n");

const trimOrNull = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const WAIT_SELECT_COLUMNS = `
  item_id AS "id",
  thread_id AS "threadId",
  project_id AS "projectId",
  label,
  kind,
  target_key AS "targetKey",
  target_thread_id AS "targetThreadId",
  target_url AS "targetUrl",
  summary,
  status,
  wake_on_resolve AS "wakeOnResolve",
  resolution_summary AS "resolutionSummary",
  resolved_by_event_id AS "resolvedByEventId",
  wake_status AS "wakeStatus",
  wake_error AS "wakeError",
  created_at AS "createdAt",
  updated_at AS "updatedAt",
  resolved_at AS "resolvedAt"
`;

const NEEDS_YOU_SELECT_COLUMNS = `
  item_id AS "id",
  thread_id AS "threadId",
  project_id AS "projectId",
  title,
  summary,
  category,
  priority,
  options_json AS "options",
  links_json AS "links",
  questions_json AS "questions",
  dedupe_key AS "dedupeKey",
  revision,
  answers_json AS "response",
  allow_custom_answer AS "allowCustomAnswer",
  default_taken AS "defaultTaken",
  visual_artifact_json AS "visualArtifact",
  constitution_proposal_json AS "constitutionProposal",
  status,
  chosen_option_id AS "chosenOptionId",
  human_note AS "humanNote",
  steer_status AS "steerStatus",
  steer_delivery AS "steerDelivery",
  steer_run_id AS "steerRunId",
  steer_error AS "steerError",
  created_at AS "createdAt",
  updated_at AS "updatedAt",
  resolved_at AS "resolvedAt"
`;

const DECISION_SELECT_COLUMNS = `
  decision_id AS "id",
  thread_id AS "threadId",
  project_id AS "projectId",
  source_needs_you_id AS "sourceNeedsYouId",
  actor,
  category,
  title,
  chosen_option AS "chosenOption",
  rationale,
  alternatives_json AS "alternatives",
  reversible,
  visual_artifact_json AS "visualArtifact",
  status,
  version,
  override_choice AS "overrideChoice",
  override_note AS "overrideNote",
  overridden_at AS "overriddenAt",
  steer_status AS "steerStatus",
  steer_delivery AS "steerDelivery",
  steer_run_id AS "steerRunId",
  steer_error AS "steerError",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

const PRIORITY_RANK: Readonly<Record<CoordinatorNeedsYouPriority, number>> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const compareNeedsYouItems = (
  left: CoordinatorNeedsYouItem,
  right: CoordinatorNeedsYouItem,
): number => {
  const statusDiff = (left.status === "open" ? 0 : 1) - (right.status === "open" ? 0 : 1);
  if (statusDiff !== 0) return statusDiff;
  const priorityDiff = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
  if (priorityDiff !== 0) return priorityDiff;
  return right.createdAt.localeCompare(left.createdAt);
};

const parseMergeApprovalDecision = Effect.fnUntraced(function* (
  item: CoordinatorNeedsYouItem,
  input: AnswerInput,
  maker: QueueMaker | undefined,
) {
  if (maker === undefined || maker.kind !== "user") {
    return yield* invalid("maker", "Only the user can decide a merge approval.");
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== (item.revision ?? 1)) {
    return yield* new CoordinatorQueueConflictError({
      entity: "needs_you",
      id: item.id,
      reason: `Expected revision ${input.expectedRevision}, but the current revision is ${item.revision ?? 1}.`,
    });
  }
  if (input.humanNote !== undefined && input.humanNote.trim().length > 0) {
    return yield* invalid("humanNote", "Choose Approve once or Decline without a custom note.");
  }
  let chosenOptionId: string | undefined;
  if (input.answers !== undefined) {
    if (input.chosenOptionId !== undefined) {
      return yield* invalid("answers", "Use one answer format per item.");
    }
    if (input.answers.length !== 1) {
      return yield* invalid("answers", "Answer the merge approval with one option.");
    }
    const answer = input.answers[0]!;
    if (answer.questionId !== item.id) {
      return yield* invalid("answers", `Unexpected question id '${answer.questionId}'.`);
    }
    if (answer.customText !== undefined && answer.customText.trim().length > 0) {
      return yield* invalid("answers", "Custom text is not allowed for a merge approval.");
    }
    if (answer.optionIds.length !== 1) {
      return yield* invalid("answers", "Choose Approve once or Decline.");
    }
    chosenOptionId = answer.optionIds[0];
  } else {
    chosenOptionId = input.chosenOptionId?.trim();
  }
  if (chosenOptionId === MERGE_APPROVAL_APPROVE_OPTION_ID) return "approved" as const;
  if (chosenOptionId === MERGE_APPROVAL_DECLINE_OPTION_ID) return "rejected" as const;
  return yield* invalid("chosenOptionId", "Choose Approve once or Decline.");
});

const governanceErrorToQueueError = (
  id: CoordinatorNeedsYouId,
  error: GovernanceError,
): CoordinatorQueueError => {
  if (error._tag === "ThreadConstitutionEscalationForbiddenError") {
    return invalid("maker", error.reason);
  }
  if (error._tag === "GovernanceMergeDeniedError") {
    return new CoordinatorQueueConflictError({
      entity: "needs_you",
      id,
      reason: error.reasons.join(" "),
    });
  }
  return new CoordinatorQueueConflictError({
    entity: "needs_you",
    id,
    reason: error.message,
  });
};

const MERGE_APPROVAL_SELECT_COLUMNS = `
  a.id,
  a.thread_id,
  a.pr_url,
  a.head_sha,
  a.base_ref,
  a.capping_owner_thread_ids_json,
  a.owner_decisions_json,
  a.status,
  a.decided_by_actor,
  a.decision_note,
  a.request_details_json,
  a.last_merge_error,
  a.created_at,
  a.updated_at,
  a.decided_at,
  t.project_id
`;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const pullRequests = yield* Effect.serviceOption(PullRequestService.PullRequestService);
  const governanceOption = yield* Effect.serviceOption(
    ThreadGovernanceService.ThreadGovernanceService,
  );
  const constitutions = yield* Effect.serviceOption(ThreadConstitutionService);
  const governanceEventsOption = yield* Effect.serviceOption(
    GovernanceEventSink.GovernanceEventSink,
  );

  const sequenceRef = yield* Ref.make(0);
  // Every change re-emits the current snapshot, so slow subscribers coalesce to the latest signal.
  const changes = yield* PubSub.sliding<void>(1);
  const notifyChanged = Ref.update(sequenceRef, (seq) => seq + 1).pipe(
    Effect.andThen(PubSub.publish(changes, undefined)),
    Effect.asVoid,
  );

  if (Option.isNone(governanceOption)) {
    yield* Effect.logWarning(
      "ThreadGovernanceService is unavailable. Merge approval actions in Needs You are disabled.",
    );
  }
  if (Option.isSome(governanceEventsOption)) {
    yield* governanceEventsOption.value.subscribe.pipe(
      Stream.runForEach((event) =>
        event.type === "governance.merge.approval_requested" ||
        event.type === "governance.merge.approval_decided" ||
        event.type === "governance.merge.executed"
          ? notifyChanged
          : Effect.void,
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  } else {
    yield* Effect.logWarning(
      "GovernanceEventSink is unavailable. Merge approval live updates in Needs You are disabled.",
    );
  }

  // Untraced: internal helper shared by public traced service operations.
  const resolveProjectId = Effect.fnUntraced(function* (
    threadId: ThreadId,
    explicit: ProjectId | null | undefined,
  ) {
    if (explicit !== undefined && explicit !== null) return explicit;
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    return shell !== null && shell.deletedAt === null ? shell.projectId : null;
  });

  // Untraced: internal helper shared by addNeedsYou and recordDecision.
  const validateVisualArtifact = Effect.fnUntraced(function* (
    threadId: ThreadId,
    visualArtifact: CoordinatorVisualArtifact | null | undefined,
  ) {
    if (visualArtifact === undefined || visualArtifact === null) return;
    if (visualArtifact.kind === "diff") {
      if (visualArtifact.diff.length > COORDINATOR_VISUAL_DIFF_MAX_LENGTH) {
        return yield* new CoordinatorQueueValidationError({
          field: "visualArtifact.diff",
          reason: `Diff exceeds maximum length of ${COORDINATOR_VISUAL_DIFF_MAX_LENGTH} characters.`,
        });
      }
      return;
    }
    const expectedSegment = toSafeThreadAttachmentSegment(threadId);
    const actualSegment = parseThreadSegmentFromAttachmentId(visualArtifact.attachmentId);
    if (expectedSegment === null || actualSegment !== expectedSegment) {
      return yield* new CoordinatorQueueValidationError({
        field: "visualArtifact.attachmentId",
        reason: "Visual artifact attachment must belong to the target thread.",
      });
    }
    const resolvedPath = resolveAttachmentPathById({
      attachmentsDir: config.attachmentsDir,
      attachmentId: visualArtifact.attachmentId,
    });
    if (resolvedPath === null) {
      return yield* new CoordinatorQueueValidationError({
        field: "visualArtifact.attachmentId",
        reason: "Visual artifact attachment was not found.",
      });
    }
    const parsedExt = parseAttachmentFileExtension(visualArtifact.attachmentId);
    const pathExt = path.extname(resolvedPath).toLowerCase();
    const idExt = parsedExt === null ? pathExt : `.${parsedExt}`;
    if (visualArtifact.kind === "html") {
      if (idExt !== ".html" || pathExt !== ".html") {
        return yield* new CoordinatorQueueValidationError({
          field: "visualArtifact.attachmentId",
          reason: 'HTML visual artifact must reference an ".html" attachment.',
        });
      }
      return;
    }
    if ((visualArtifact.caption?.length ?? 0) > 512 || (visualArtifact.alt?.length ?? 0) > 512) {
      return yield* invalid("visualArtifact", "Limit caption and alt to 512 characters each.");
    }
    if (!SAFE_IMAGE_FILE_EXTENSIONS.has(idExt) || !SAFE_IMAGE_FILE_EXTENSIONS.has(pathExt)) {
      return yield* new CoordinatorQueueValidationError({
        field: "visualArtifact.attachmentId",
        reason: "Image visual artifact must reference a supported image attachment.",
      });
    }
  });

  // Untraced: post-commit thread delivery shared by resolve/override/wake/retry operations.
  const deliverSteer = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId | null;
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly text: string;
    readonly createdBy: "user" | "system";
    readonly envelope?: MessageEnvelope | undefined;
  }) {
    const projectId = yield* resolveProjectId(input.threadId, input.projectId);
    if (projectId === null) {
      return {
        ok: false as const,
        error: `Thread ${input.threadId} was not found.`,
      };
    }
    const sent = yield* threads
      .sendToThread({
        projectId,
        commandId: input.commandId,
        threadId: input.threadId,
        messageId: input.messageId,
        text: input.text,
        attachments: [],
        mode: "auto",
        createdBy: input.createdBy,
        creationSource: "server",
        ...(input.envelope === undefined ? {} : { envelope: input.envelope }),
      })
      .pipe(Effect.result);
    if (Result.isSuccess(sent)) {
      return {
        ok: true as const,
        delivery: sent.success.delivery,
        runId: sent.success.run.id,
      };
    }
    return {
      ok: false as const,
      error: formatErrorSummary(sent.failure),
    };
  });

  // Untraced: internal helper shared by listNeedsYou, getSnapshot, resolveBatch, and dismissNeedsYou.
  const readMergeApprovalNeedsYouRows = Effect.fnUntraced(function* (where: {
    readonly approvalId?: string | undefined;
    readonly threadId?: ThreadId | null | undefined;
    readonly openOnly?: boolean | undefined;
  }) {
    const rows = yield* sql<MergeApprovalQueueRow>`
      SELECT ${sql.unsafe(MERGE_APPROVAL_SELECT_COLUMNS)}
      FROM governance_merge_approvals a
      LEFT JOIN orchestration_v2_projection_threads t
        ON t.thread_id = a.thread_id AND t.deleted_at IS NULL
      WHERE json_array_length(a.capping_owner_thread_ids_json) = 0
        AND (${where.approvalId ?? null} IS NULL OR a.id = ${where.approvalId ?? null})
        AND (${where.threadId ?? null} IS NULL OR a.thread_id = ${where.threadId ?? null})
        AND (${where.openOnly === true ? 1 : 0} = 0 OR a.status = 'pending')
      ORDER BY a.created_at DESC
    `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("readMergeApprovals"));
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const projectId =
          row.project_id !== null
            ? row.project_id
            : yield* resolveProjectId(ThreadId.make(row.thread_id), null);
        return buildMergeApprovalNeedsYouItem({ ...row, project_id: projectId });
      }),
    );
  });

  const itemOwner = Effect.fn("CoordinatorQueueService.itemOwner")(function* (
    entity: QueueEntity,
    id: string,
  ) {
    if (entity === "needs_you") {
      const approvalId = parseMergeApprovalNeedsYouId(id);
      if (approvalId !== null) {
        const [approvalRow] = yield* sql<{ threadId: ThreadId }>`
          SELECT thread_id AS "threadId" FROM governance_merge_approvals WHERE id = ${approvalId}
        `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("itemOwner"));
        if (approvalRow === undefined) {
          return yield* new CoordinatorQueueNotFoundError({ entity, id });
        }
        return approvalRow.threadId;
      }
    }
    const query =
      entity === "decision"
        ? sql<{
            threadId: ThreadId;
          }>`SELECT thread_id AS "threadId" FROM coordinator_decisions WHERE decision_id = ${id}`
        : entity === "needs_you"
          ? sql<{
              threadId: ThreadId;
            }>`SELECT thread_id AS "threadId" FROM coordinator_needs_you_items WHERE item_id = ${id}`
          : sql<{
              threadId: ThreadId;
            }>`SELECT thread_id AS "threadId" FROM coordinator_wait_items WHERE item_id = ${id}`;
    const [row] = yield* query.pipe(NodeSqliteClient.readOnly, mapPersistenceError("itemOwner"));
    if (row === undefined) return yield* new CoordinatorQueueNotFoundError({ entity, id });
    return row.threadId;
  });

  const listWaits: CoordinatorQueueService["Service"]["listWaits"] = Effect.fn(
    "CoordinatorQueueService.listWaits",
  )(function* (input = {}) {
    const rows = yield* sql`
      SELECT ${sql.unsafe(WAIT_SELECT_COLUMNS)}
      FROM coordinator_wait_items
      WHERE (${input.threadId ?? null} IS NULL OR thread_id = ${input.threadId ?? null})
        AND (${input.status ?? null} IS NULL OR status = ${input.status ?? null})
      ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END ASC, updated_at DESC
    `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("listWaits"));
    const decoded = yield* decodeWaitRows(rows).pipe(mapPersistenceError("listWaits"));
    return decoded.map(toWaitItem);
  });

  const listNeedsYou: CoordinatorQueueService["Service"]["listNeedsYou"] = Effect.fn(
    "CoordinatorQueueService.listNeedsYou",
  )(function* (input = {}) {
    const rows = yield* sql`
      SELECT ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)}
      FROM coordinator_needs_you_items
      WHERE (${input.threadId ?? null} IS NULL OR thread_id = ${input.threadId ?? null})
        AND (${input.status ?? null} IS NULL OR status = ${input.status ?? null})
        AND (${input.category ?? null} IS NULL OR category = ${input.category ?? null})
      ORDER BY
        CASE WHEN status = 'open' THEN 0 ELSE 1 END ASC,
        CASE priority
          WHEN 'urgent' THEN 0
          WHEN 'high' THEN 1
          WHEN 'normal' THEN 2
          ELSE 3
        END ASC,
        created_at DESC
    `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("listNeedsYou"));
    const decoded = yield* decodeNeedsYouRows(rows).pipe(mapPersistenceError("listNeedsYou"));
    const normalItems = decoded.map(toNeedsYouItem);
    if (input.category !== undefined && input.category !== "risk") {
      return normalItems;
    }
    const approvalItems = (yield* readMergeApprovalNeedsYouRows({
      threadId: input.threadId ?? null,
      openOnly: input.status === "open",
    })).filter((item) => input.status === undefined || item.status === input.status);
    if (approvalItems.length === 0) return normalItems;
    return [...normalItems, ...approvalItems].toSorted(compareNeedsYouItems);
  });

  const listDecisions: CoordinatorQueueService["Service"]["listDecisions"] = Effect.fn(
    "CoordinatorQueueService.listDecisions",
  )(function* (input = {}) {
    const rows = yield* sql`
      SELECT ${sql.unsafe(DECISION_SELECT_COLUMNS)}
      FROM coordinator_decisions
      WHERE (${input.threadId ?? null} IS NULL OR thread_id = ${input.threadId ?? null})
        AND (${input.status ?? null} IS NULL OR status = ${input.status ?? null})
        AND (${input.category ?? null} IS NULL OR category = ${input.category ?? null})
      ORDER BY updated_at DESC
    `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("listDecisions"));
    const decoded = yield* decodeDecisionRows(rows).pipe(mapPersistenceError("listDecisions"));
    return decoded.map(toDecisionItem);
  });

  const getSnapshot: CoordinatorQueueService["Service"]["getSnapshot"] = Effect.fn(
    "CoordinatorQueueService.getSnapshot",
  )(function* (input = {}) {
    const threadId = input.threadId ?? null;
    const includeResolved = input.includeResolved === true;
    const sequence = yield* Ref.get(sequenceRef);
    const [
      waitCountRows,
      needsYouCountRows,
      mergeApprovalCountRows,
      decisionCountRows,
      waitRows,
      needsYouRows,
      decisionRows,
    ] = yield* Effect.all([
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS "count"
          FROM coordinator_wait_items
          WHERE status = 'open' AND (${threadId} IS NULL OR thread_id = ${threadId})
        `.pipe(NodeSqliteClient.readOnly),
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS "count"
          FROM coordinator_needs_you_items
          WHERE status = 'open' AND (${threadId} IS NULL OR thread_id = ${threadId})
        `.pipe(NodeSqliteClient.readOnly),
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS "count"
          FROM governance_merge_approvals
          WHERE status = 'pending'
            AND json_array_length(capping_owner_thread_ids_json) = 0
            AND (${threadId} IS NULL OR thread_id = ${threadId})
        `.pipe(NodeSqliteClient.readOnly),
      sql<{ readonly count: number }>`
          SELECT COUNT(*) AS "count"
          FROM coordinator_decisions
          WHERE status = 'active' AND (${threadId} IS NULL OR thread_id = ${threadId})
        `.pipe(NodeSqliteClient.readOnly),
      sql`
          SELECT ${sql.unsafe(WAIT_SELECT_COLUMNS)}
          FROM coordinator_wait_items
          WHERE (${threadId} IS NULL OR thread_id = ${threadId})
            AND (${includeResolved ? 1 : 0} = 1 OR status = 'open')
          ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END ASC, updated_at DESC
        `.pipe(NodeSqliteClient.readOnly),
      sql`
          SELECT ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)}
          FROM coordinator_needs_you_items
          WHERE (${threadId} IS NULL OR thread_id = ${threadId})
            AND (${includeResolved ? 1 : 0} = 1 OR status = 'open' OR (
              ${input.includeDecisionImages ? 1 : 0} = 1 AND status = 'resolved'
              AND EXISTS (
                SELECT 1 FROM coordinator_decisions AS decision
                WHERE decision.source_needs_you_id = coordinator_needs_you_items.item_id
                  AND decision.thread_id = coordinator_needs_you_items.thread_id
                  AND decision.status = 'active'
              )
              AND (
                links_json IS NOT NULL OR EXISTS (SELECT 1 FROM json_tree(options_json) WHERE key = 'image' AND type = 'object')
                OR EXISTS (SELECT 1 FROM json_tree(questions_json) WHERE key = 'image' AND type = 'object')
              )
            ))
          ORDER BY
            CASE WHEN status = 'open' THEN 0 ELSE 1 END ASC,
            CASE priority
              WHEN 'urgent' THEN 0
              WHEN 'high' THEN 1
              WHEN 'normal' THEN 2
              ELSE 3
            END ASC,
            created_at DESC
        `.pipe(NodeSqliteClient.readOnly),
      sql`
          SELECT ${sql.unsafe(DECISION_SELECT_COLUMNS)}
          FROM coordinator_decisions
          WHERE (${threadId} IS NULL OR thread_id = ${threadId})
            AND (${includeResolved ? 1 : 0} = 1 OR status = 'active')
          ORDER BY updated_at DESC
        `.pipe(NodeSqliteClient.readOnly),
    ]).pipe(mapPersistenceError("getSnapshot"));
    const [waits, needsYou, decisions, mergeApprovals] = yield* Effect.all([
      decodeWaitRows(waitRows),
      decodeNeedsYouRows(needsYouRows),
      decodeDecisionRows(decisionRows),
      readMergeApprovalNeedsYouRows({ threadId, openOnly: !includeResolved }),
    ]).pipe(mapPersistenceError("getSnapshot"));
    const allNeedsYou =
      mergeApprovals.length === 0
        ? needsYou.map(toNeedsYouItem)
        : [...needsYou.map(toNeedsYouItem), ...mergeApprovals].toSorted(compareNeedsYouItems);
    return {
      sequence,
      counts: {
        openNeedsYou: (needsYouCountRows[0]?.count ?? 0) + (mergeApprovalCountRows[0]?.count ?? 0),
        openWaits: waitCountRows[0]?.count ?? 0,
        activeDecisions: decisionCountRows[0]?.count ?? 0,
      },
      waits: waits.map(toWaitItem),
      needsYou: allNeedsYou,
      decisions: decisions.map(toDecisionItem),
    };
  });

  const subscribe: CoordinatorQueueService["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a mutation between the two is never missed.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(getSnapshot(input)),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => getSnapshot(input))),
        );
      }),
    );

  const subscribeMutations: CoordinatorQueueService["Service"]["subscribeMutations"] = () =>
    Stream.unwrap(Effect.map(PubSub.subscribe(changes), Stream.fromSubscription));

  const addWait: CoordinatorQueueService["Service"]["addWait"] = Effect.fn(
    "CoordinatorQueueService.addWait",
  )(function* (input) {
    const label = input.label.trim();
    const pr =
      input.kind === "pr" ? pullRequestTarget(input.targetKey, input.targetUrl) : undefined;
    if (input.kind === "pr" && !pr) {
      return yield* invalid(
        "targetKey",
        "Use owner/name#12 or a GitHub pull request URL in targetKey or targetUrl.",
      );
    }
    const targetKey = pr?.key ?? input.targetKey.trim();
    if (label.length === 0) {
      return yield* new CoordinatorQueueValidationError({
        field: "label",
        reason: "Wait label must not be blank.",
      });
    }
    if (targetKey.length === 0) {
      return yield* new CoordinatorQueueValidationError({
        field: "targetKey",
        reason: "Wait targetKey must not be blank.",
      });
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const projectId = yield* resolveProjectId(input.threadId, input.projectId);
    const targetThreadId = input.targetThreadId ?? null;
    const targetUrl = pr?.canonicalUrl ?? trimOrNull(input.targetUrl);
    const summary = trimOrNull(input.summary);
    const wakeOnResolve = input.wakeOnResolve === false ? 0 : 1;

    const write = Effect.gen(function* () {
      const open = yield* sql<{ id: CoordinatorWaitId; key: string; url: string | null }>`
        SELECT item_id AS id, target_key AS key, target_url AS url
        FROM coordinator_wait_items
        WHERE thread_id = ${input.threadId}
          AND kind = ${input.kind}
          AND (target_key = ${targetKey} OR kind = 'pr')
          AND status = 'open'
      `;
      // Before migration 179 the same PR could have a URL or a label as its key.
      const existing =
        open.find((row) => row.key === targetKey) ??
        (pr && open.find((row) => pullRequestTarget(row.key, row.url)?.key === targetKey));
      if (existing) {
        const [updated] = yield* sql`
          UPDATE coordinator_wait_items
          SET label = ${label},
            project_id = COALESCE(${projectId}, project_id),
            target_key = ${targetKey},
            target_thread_id = COALESCE(${targetThreadId}, target_thread_id),
            target_url = COALESCE(${targetUrl}, target_url),
            summary = COALESCE(${summary}, summary),
            pr_armed = ${pr ? 1 : 0},
            pr_check_after = NULL,
            wake_on_resolve = ${wakeOnResolve},
            updated_at = ${now}
          WHERE item_id = ${existing.id} AND status = 'open'
          RETURNING ${sql.unsafe(WAIT_SELECT_COLUMNS)}
        `;
        const [decoded] = yield* decodeWaitRows(updated === undefined ? [] : [updated]);
        if (decoded === undefined) {
          return yield* new CoordinatorQueuePersistenceError({ operation: "addWait.dedupe" });
        }
        return toWaitItem(decoded);
      }
      const counted = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS "count"
        FROM coordinator_wait_items
        WHERE thread_id = ${input.threadId} AND status = 'open'
      `;
      if ((counted[0]?.count ?? 0) >= MAX_OPEN_WAITS_PER_THREAD) {
        return yield* new CoordinatorQueueValidationError({
          field: "threadId",
          reason: `Thread already has ${MAX_OPEN_WAITS_PER_THREAD} open waits. Resolve or cancel one first.`,
        });
      }
      const id = CoordinatorWaitId.make(`wait:${yield* random.uuidV4()}`);
      const [inserted] = yield* sql`
        INSERT INTO coordinator_wait_items (
          item_id, thread_id, project_id, label, kind, target_key,
          target_thread_id, target_url, summary, status, wake_on_resolve, pr_armed,
          resolution_summary, resolved_by_event_id, wake_status, wake_error,
          created_at, updated_at, resolved_at
        )
        VALUES (
          ${id}, ${input.threadId}, ${projectId}, ${label}, ${input.kind}, ${targetKey},
          ${targetThreadId}, ${targetUrl}, ${summary}, 'open', ${wakeOnResolve}, ${pr ? 1 : 0},
          NULL, NULL, 'none', NULL,
          ${now}, ${now}, NULL
        )
        RETURNING ${sql.unsafe(WAIT_SELECT_COLUMNS)}
      `;
      const [decoded] = yield* decodeWaitRows(inserted === undefined ? [] : [inserted]);
      if (decoded === undefined) {
        return yield* new CoordinatorQueuePersistenceError({ operation: "addWait.insert" });
      }
      return toWaitItem(decoded);
    });

    const wait = yield* sql.withTransaction(write).pipe(
      mapPersistenceError("addWait"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    if (!pr || Option.isNone(pullRequests)) return wait;
    yield* checkPullRequestWaits({
      type: "add",
      read: pullRequests.value.watchFingerprint,
      id: wait.id,
      own: input.callerThreadId === input.threadId,
    });
    const rows = yield* sql`
      SELECT ${sql.unsafe(WAIT_SELECT_COLUMNS)} FROM coordinator_wait_items WHERE item_id = ${wait.id}
    `.pipe(mapPersistenceError("addWait"));
    const [current] = yield* decodeWaitRows(rows).pipe(mapPersistenceError("addWait"));
    return current ? toWaitItem(current) : wait;
  });

  // Untraced: post-commit wake delivery shared by resolveWait, resolveWaitsByTarget, and retrySteer.
  const deliverWaitWake = Effect.fnUntraced(function* (wait: CoordinatorWaitItem) {
    const delivered = yield* deliverSteer({
      threadId: wait.threadId,
      projectId: wait.projectId,
      commandId: waitWakeCommandId(wait.id),
      messageId: waitWakeMessageId(wait.id),
      text: formatWaitWakeText(wait),
      createdBy: "system",
    });
    const now = DateTime.formatIso(yield* DateTime.now);
    const wakeStatus: CoordinatorSteerStatus = delivered.ok ? "sent" : "failed";
    const wakeError = delivered.ok ? null : delivered.error;
    const retryAt =
      !delivered.ok &&
      wait.kind === "pr" &&
      wait.wakeStatus === "pending" &&
      wait.resolvedByEventId?.startsWith("pr.")
        ? Date.parse(now) + PR_WAKE_RETRY_MS
        : null;
    const rows = yield* sql`
      UPDATE coordinator_wait_items
      SET wake_status = ${wakeStatus},
        pr_check_after = ${retryAt},
        wake_error = ${wakeError},
        updated_at = ${now}
      WHERE item_id = ${wait.id}
      RETURNING ${sql.unsafe(WAIT_SELECT_COLUMNS)}
    `.pipe(
      mapPersistenceError("deliverWaitWake"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    const [decoded] = yield* decodeWaitRows(rows).pipe(mapPersistenceError("deliverWaitWake"));
    return decoded === undefined
      ? { ...wait, wakeStatus, wakeError, updatedAt: now }
      : toWaitItem(decoded);
  });

  const resolveWait: CoordinatorQueueService["Service"]["resolveWait"] = Effect.fn(
    "CoordinatorQueueService.resolveWait",
  )(function* (input) {
    const nextStatus = input.status ?? "resolved";
    const resolutionSummary = trimOrNull(input.resolutionSummary);
    const now = DateTime.formatIso(yield* DateTime.now);

    const write = Effect.gen(function* () {
      const existingRows = yield* sql<{
        readonly status: string;
        readonly wakeOnResolve: number;
        readonly threadId: string;
      }>`
        SELECT status, wake_on_resolve AS "wakeOnResolve", thread_id AS "threadId"
        FROM coordinator_wait_items
        WHERE item_id = ${input.id}
      `;
      const existing = existingRows[0];
      if (existing === undefined) {
        return yield* new CoordinatorQueueNotFoundError({ entity: "wait", id: input.id });
      }
      if (existing.status !== "open") {
        return yield* new CoordinatorQueueConflictError({
          entity: "wait",
          id: input.id,
          reason: `Wait item is already ${existing.status}.`,
        });
      }
      const shouldWake =
        nextStatus === "resolved" &&
        (input.wakeOwner ??
          (existing.wakeOnResolve === 1 && existing.threadId !== input.resolvedByThreadId));
      const initialWakeStatus: CoordinatorSteerStatus =
        nextStatus === "cancelled" ? "none" : shouldWake ? "pending" : "skipped";
      const updated = yield* sql`
        UPDATE coordinator_wait_items
        SET status = ${nextStatus},
          resolution_summary = COALESCE(${resolutionSummary}, resolution_summary),
          wake_status = ${initialWakeStatus},
          pr_check_after = NULL,
          wake_error = NULL,
          updated_at = ${now},
          resolved_at = ${now}
        WHERE item_id = ${input.id} AND status = 'open'
        RETURNING ${sql.unsafe(WAIT_SELECT_COLUMNS)}
      `;
      if (updated.length === 0) {
        return yield* new CoordinatorQueueConflictError({
          entity: "wait",
          id: input.id,
          reason: "Wait item was already resolved concurrently.",
        });
      }
      const [decoded] = yield* decodeWaitRows(updated);
      if (decoded === undefined) {
        return yield* new CoordinatorQueuePersistenceError({ operation: "resolveWait" });
      }
      return { wait: toWaitItem(decoded), shouldWake };
    });

    const committed = yield* sql.withTransaction(write).pipe(
      mapPersistenceError("resolveWait"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    if (!committed.shouldWake) {
      return { wait: committed.wait };
    }
    const finalWait = yield* deliverWaitWake(committed.wait);
    return { wait: finalWait };
  });

  const addNeedsYou: CoordinatorQueueService["Service"]["addNeedsYou"] = Effect.fn(
    "CoordinatorQueueService.addNeedsYou",
  )(function* (input) {
    if (input.id && botReference(input.id)) return yield* readOnlyBot();
    if (input.id !== undefined && parseMergeApprovalNeedsYouId(input.id) !== null) {
      return yield* invalid("id", "Merge approval ids are reserved for Merge rules.");
    }
    const title = input.title.trim();
    if (title.length === 0) {
      return yield* new CoordinatorQueueValidationError({
        field: "title",
        reason: "Title must not be blank.",
      });
    }
    const visualArtifact = input.visualArtifact ?? null;
    yield* validateVisualArtifact(input.threadId, visualArtifact);
    let hasVisual = visualArtifact?.kind === "html" || visualArtifact?.kind === "image";
    const options = input.options ?? [];
    if (input.questions && (input.questions.length === 0 || input.questions.length > 10)) {
      return yield* invalid("questions", "Provide between one and ten questions.");
    }
    const questions = input.questions?.map((question) =>
      question.allowCustomAnswer === undefined && input.allowCustomAnswer !== undefined
        ? { ...question, allowCustomAnswer: input.allowCustomAnswer }
        : question,
    );
    if (questions && options.some((option) => option.image)) {
      return yield* invalid(
        "options",
        "Put option images inside questions when you supply questions.",
      );
    }
    const seenQuestions = new Set<string>();
    for (const question of questions ?? []) {
      if (!question.id.trim() || seenQuestions.has(question.id) || !question.prompt.trim()) {
        return yield* invalid(
          "questions",
          "Each question needs a unique id and a non-empty prompt.",
        );
      }
      seenQuestions.add(question.id);
      if (question.image) {
        yield* validateVisualArtifact(input.threadId, question.image);
        hasVisual = true;
      }
      if (!question.options.length && question.allowCustomAnswer === false) {
        return yield* invalid("questions", "Offer options or allow a custom answer.");
      }
    }
    for (const choices of [options, ...(questions ?? []).map((q) => q.options)]) {
      if (new Set(choices.map((option) => option.id)).size !== choices.length) {
        return yield* invalid("options", "Option ids must be unique within each question.");
      }
      for (const option of choices) {
        if (!option.image) continue;
        yield* validateVisualArtifact(input.threadId, option.image);
        hasVisual = true;
      }
    }
    if (
      input.links &&
      (input.links.length > MAX_CARD_LINKS || input.links.some((link) => !cardLinkLabel(link)))
    ) {
      return yield* invalid(
        "links",
        "Use up to four targets of at most 256 characters each. Use HTTPS for pr or issue, a workspace-relative path for file, or a thread id for thread.",
      );
    }
    if (input.category === "ui" && !hasVisual) {
      return yield* invalid("visualArtifact", "UI questions need an image or HTML preview.");
    }
    // An explicit item id is the caller's own identity, so it also keys the card.
    const dedupeKey =
      input.dedupeKey?.trim() ?? (input.id ? `id:${input.id}` : fallbackQuestionKey(input));
    if (!dedupeKey) return yield* invalid("dedupeKey", "Dedupe key must not be blank.");
    const linksJson = input.links?.length
      ? yield* encodeLinks([
          ...new Map(input.links.map((link) => [link.kind + link.target, link])).values(),
        ]).pipe(mapPersistenceError("addNeedsYou"))
      : null;
    const questionsJson = questions
      ? yield* encodeQuestions(questions).pipe(mapPersistenceError("addNeedsYou"))
      : null;
    const optionsJson = yield* encodeOptions(options).pipe(mapPersistenceError("addNeedsYou"));
    const visualArtifactJson =
      visualArtifact === null
        ? null
        : yield* encodeVisualArtifact(visualArtifact).pipe(mapPersistenceError("addNeedsYou"));
    const proposalJson =
      input.constitutionProposal === undefined
        ? null
        : yield* encodeProposal(input.constitutionProposal).pipe(
            mapPersistenceError("addNeedsYou"),
          );
    const now = DateTime.formatIso(yield* DateTime.now);
    const projectId = yield* resolveProjectId(input.threadId, input.projectId);
    const priority = input.priority ?? "normal";
    const allowCustomAnswer = input.allowCustomAnswer === false ? 0 : 1;
    const defaultTaken = trimOrNull(input.defaultTaken);

    const write = Effect.gen(function* () {
      if (input.id !== undefined) {
        const [existing] = yield* decodeNeedsYouRows(
          yield* sql`
          SELECT ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)} FROM coordinator_needs_you_items
          WHERE item_id = ${input.id} AND thread_id = ${input.threadId}`,
        );
        if (existing) return { item: toNeedsYouItem(existing), changed: false };
      }
      const id = input.id ?? CoordinatorNeedsYouId.make(`needs-you:${yield* random.uuidV4()}`);
      const contentChanged = sql`(
        (title, summary, priority, options_json, questions_json, allow_custom_answer, default_taken, visual_artifact_json,
         links_json, constitution_proposal_json)
        IS NOT
        (excluded.title, excluded.summary, excluded.priority, excluded.options_json, excluded.questions_json,
         excluded.allow_custom_answer, excluded.default_taken, excluded.visual_artifact_json,
         excluded.links_json, excluded.constitution_proposal_json)
      )`;
      const inserted = yield* sql`
        INSERT INTO coordinator_needs_you_items (
          item_id, thread_id, project_id, title, summary, category, priority,
          questions_json, dedupe_key, options_json, allow_custom_answer, default_taken, visual_artifact_json,
          links_json, constitution_proposal_json,
          status, chosen_option_id, human_note, steer_status, steer_delivery,
          steer_run_id, steer_error, created_at, updated_at, resolved_at
        )
        VALUES (
          ${id}, ${input.threadId}, ${projectId}, ${title}, ${input.summary}, ${input.category}, ${priority},
          ${questionsJson}, ${dedupeKey}, ${optionsJson}, ${allowCustomAnswer}, ${defaultTaken}, ${visualArtifactJson},
          ${linksJson}, ${proposalJson},
          'open', NULL, NULL, 'none', NULL,
          NULL, NULL, ${now}, ${now}, NULL
        )
        ON CONFLICT(thread_id, dedupe_key) WHERE status = 'open' AND dedupe_key IS NOT NULL
        DO UPDATE SET
          title = excluded.title, summary = excluded.summary, category = excluded.category,
          priority = excluded.priority, questions_json = excluded.questions_json,
          options_json = excluded.options_json, allow_custom_answer = excluded.allow_custom_answer,
          default_taken = excluded.default_taken, visual_artifact_json = excluded.visual_artifact_json,
          links_json = excluded.links_json, constitution_proposal_json = excluded.constitution_proposal_json,
          updated_at = excluded.updated_at, revision = revision + ${contentChanged}
        WHERE ${contentChanged} OR category IS NOT excluded.category
        RETURNING ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)}
      `;
      // SQLite omits unchanged conflicts from RETURNING. Read the card before releasing the transaction.
      const rows = inserted.length
        ? inserted
        : yield* sql`
            SELECT ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)} FROM coordinator_needs_you_items
            WHERE thread_id = ${input.threadId} AND dedupe_key = ${dedupeKey} AND status = 'open'
          `;
      const [decoded] = yield* decodeNeedsYouRows(rows);
      if (decoded === undefined) {
        return yield* new CoordinatorQueuePersistenceError({ operation: "addNeedsYou" });
      }
      if (decoded.id === id) {
        const [counted] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS "count" FROM coordinator_needs_you_items
          WHERE thread_id = ${input.threadId} AND status = 'open'
        `;
        if ((counted?.count ?? 0) > MAX_OPEN_NEEDS_YOU_PER_THREAD) {
          return yield* invalid(
            "threadId",
            `Thread already has ${MAX_OPEN_NEEDS_YOU_PER_THREAD} open needs-you items. Resolve or dismiss one first.`,
          );
        }
      }
      const item = toNeedsYouItem(decoded);
      // Claim at most one hint per card, even across revisions, retries and server restarts.
      const hint =
        inserted.length && !input.constitutionProposal ? missingCardEvidence(input) : null;
      if (hint) {
        const sent = yield* sql`
          UPDATE coordinator_needs_you_items SET attachment_hint_sent = 1
          WHERE item_id = ${decoded.id} AND attachment_hint_sent = 0 RETURNING item_id
        `;
        if (sent.length) return { item: { ...item, attachmentHint: hint }, changed: true };
      }
      return { item, changed: inserted.length > 0 };
    });

    return yield* sql.withTransaction(write).pipe(
      mapPersistenceError("addNeedsYou"),
      Effect.tap(({ changed }) => (changed ? notifyChanged : Effect.void)),
      Effect.map(({ item }) => item),
      Effect.uninterruptible,
    );
  });

  // Untraced: post-commit steer delivery shared by resolveNeedsYou and retrySteer.
  const deliverNeedsYouSteer = Effect.fnUntraced(function* (
    items: readonly CoordinatorNeedsYouItem[],
    maker: QueueMaker,
    retry = false,
  ) {
    const item = items[0];
    if (!item) return yield* invalid("items", "Provide at least one answer.");
    const delivered = yield* deliverSteer({
      threadId: item.threadId,
      projectId: item.projectId,
      commandId: needsYouCommandId(item.id),
      messageId: needsYouMessageId(item.id),
      text:
        maker.kind === "agent"
          ? `${retry ? "Delivery retried" : "Answer submitted"} by an automated client.\n${formatNeedsYouSteerText(items)}`
          : formatNeedsYouSteerText(items),
      // Legacy answers have no reliable author. A retry authenticates only the retry request.
      createdBy: !retry && maker.kind === "user" ? "user" : "system",
    });
    const now = DateTime.formatIso(yield* DateTime.now);
    const steerStatus: CoordinatorSteerStatus = delivered.ok ? "sent" : "failed";
    const steerDelivery = delivered.ok ? delivered.delivery : null;
    const steerRunId = delivered.ok ? delivered.runId : null;
    const steerError = delivered.ok ? null : delivered.error;
    yield* sql`
      UPDATE coordinator_needs_you_items
      SET steer_status = ${steerStatus},
        steer_delivery = ${steerDelivery},
        steer_run_id = ${steerRunId},
        steer_error = ${steerError},
        updated_at = ${now}
      WHERE item_id IN ${sql.in(items.map((entry) => entry.id))} AND steer_status='pending'
    `.pipe(
      mapPersistenceError("deliverNeedsYouSteer"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    return items.map((entry) => ({
      ...entry,
      steerStatus,
      steerDelivery,
      steerRunId,
      steerError,
      updatedAt: now,
    }));
  });

  // Untraced: sends a non-human system_event notice so the asking thread hears the merge result
  // without receiving human merge override authority.
  const deliverMergeResultNotice = Effect.fnUntraced(function* (input: {
    readonly approvalId: string;
    readonly item: CoordinatorNeedsYouItem;
    readonly key: string;
    readonly text: string;
  }) {
    const idKey = `coord:merge-approval:${input.approvalId}:${input.key}`;
    return yield* deliverSteer({
      threadId: input.item.threadId,
      projectId: input.item.projectId,
      commandId: CommandId.make(idKey),
      messageId: MessageId.make(idKey),
      text: input.text,
      createdBy: "system",
      envelope: {
        origin: "system_event",
        eventType: "governance_merge_result",
        sourceId: input.approvalId,
        summary: input.text,
      },
    });
  });

  // Untraced: persists one coordinator decision row when a user decides a merge approval or a
  // proposed Constitution.
  const recordUserDecision = Effect.fnUntraced(function* (input: {
    readonly item: CoordinatorNeedsYouItem;
    readonly threadId?: ThreadId;
    readonly category: CoordinatorNeedsYouCategory;
    readonly chosenOption: string;
    readonly alternatives: ReadonlyArray<string>;
    readonly reversible: boolean;
    readonly rationale: string;
  }) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const decisionId = CoordinatorDecisionId.make(`decision:${yield* random.uuidV4()}`);
    const alternativesJson = yield* encodeAlternatives(input.alternatives).pipe(
      mapPersistenceError("recordUserDecision"),
    );
    const rows = yield* sql`
      INSERT INTO coordinator_decisions (
        decision_id, thread_id, project_id, source_needs_you_id, actor, category,
        title, chosen_option, rationale, alternatives_json, reversible, visual_artifact_json,
        status, version, override_choice, override_note, overridden_at,
        steer_status, steer_delivery, steer_run_id, steer_error,
        created_at, updated_at
      )
      VALUES (
        ${decisionId}, ${input.threadId ?? input.item.threadId}, ${input.item.projectId}, ${input.item.id},
        'user', ${input.category}, ${input.item.title}, ${input.chosenOption},
        ${input.rationale}, ${alternativesJson}, ${input.reversible ? 1 : 0}, NULL,
        'active', 1, NULL, NULL, NULL,
        'none', NULL, NULL, NULL,
        ${now}, ${now}
      )
      ON CONFLICT(source_needs_you_id) DO NOTHING
      RETURNING ${sql.unsafe(DECISION_SELECT_COLUMNS)}
    `.pipe(mapPersistenceError("recordUserDecision"));
    const selected =
      rows.length > 0
        ? rows
        : yield* sql`
            SELECT ${sql.unsafe(DECISION_SELECT_COLUMNS)}
            FROM coordinator_decisions
            WHERE source_needs_you_id = ${input.item.id}
            LIMIT 1
          `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("recordUserDecision"));
    const [decoded] = yield* decodeDecisionRows(selected).pipe(
      mapPersistenceError("recordUserDecision"),
    );
    if (decoded === undefined) {
      return yield* new CoordinatorQueuePersistenceError({
        operation: "recordUserDecision",
      });
    }
    return toDecisionItem(decoded);
  });

  const readProposalCard = Effect.fnUntraced(function* (id: CoordinatorNeedsYouId) {
    const rows = yield* sql`
      SELECT ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)} FROM coordinator_needs_you_items
      WHERE item_id = ${id} AND constitution_proposal_json IS NOT NULL
    `.pipe(mapPersistenceError("readProposalCard"));
    const [row] = yield* decodeNeedsYouRows(rows).pipe(mapPersistenceError("readProposalCard"));
    if (row?.constitutionProposal == null) return undefined;
    return { ...toNeedsYouItem(row), constitutionProposal: row.constitutionProposal };
  });

  const closeEndedHelpers = Effect.fn("CoordinatorQueueService.closeEndedHelpers")(function* (
    endedId?: ThreadId,
  ) {
    const now = yield* DateTime.now;
    const closedCards = yield* sql.withTransaction(
      endTunes(sql, DateTime.formatIso(now), endedId ?? null),
    );
    if (closedCards > 0) yield* notifyChanged;
    yield* settleEndedTunes(sql, threads, now);
  }, mapPersistenceError("closeEndedHelpers"));

  const decideProposal = Effect.fnUntraced(
    function* (id: CoordinatorNeedsYouId, input: AnswerInput, maker: QueueMaker) {
      const answer = yield* readProposalAnswer(input, maker.kind);
      yield* closeEndedHelpers();
      const saved = yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* endTunes(sql, DateTime.formatIso(yield* DateTime.now), null);
          const item = yield* readProposalCard(id);
          if (item === undefined || Option.isNone(constitutions)) {
            return yield* new CoordinatorQueueNotFoundError({ entity: "needs_you", id });
          }
          const result = yield* saveProposalAnswer(sql, constitutions.value, item, input, answer);
          const chosenOption = PROPOSAL_RESULT[result.outcome];
          const decision = yield* recordUserDecision({
            item,
            threadId:
              result.outcome === "apply" ? item.constitutionProposal.targetThreadId : item.threadId,
            category: "other",
            chosenOption,
            alternatives: [],
            reversible: true,
            rationale: `A person decided this. Helper thread ${item.threadId} made the proposal.`,
          });
          return { ...result, item, decision };
        }),
      );
      yield* notifyChanged;
      const { outcome, constitution, decision } = saved;
      if (outcome === "outdated") {
        yield* deliverSteer({
          threadId: saved.item.threadId,
          projectId: saved.item.projectId,
          commandId: needsYouCommandId(id),
          messageId: needsYouMessageId(id),
          text: "The person chose Apply, but the Constitution changed after your proposal. Nothing was saved. Read the Constitution again and propose again.",
          createdBy: "system",
        });
        return yield* new CoordinatorQueueConflictError({
          entity: "needs_you",
          id,
          reason: `The Constitution of "${saved.item.constitutionProposal.targetTitle}" changed after this proposal. Nothing was saved. The helper makes a new proposal.`,
        });
      }
      const item = (yield* readProposalCard(id)) ?? saved.item;
      if (outcome === "change") {
        const [steered] = yield* deliverNeedsYouSteer([item], maker);
        return { item: steered ?? item, decision };
      }
      if (constitution !== undefined) {
        const commandId = CommandId.make(`tune:${id}:summary`);
        yield* publishThreadConstitutionSummary({
          dispatch: threads.dispatch,
          commandId,
          constitution,
        });
      }
      // The choice is saved. The sweep repeats a settlement that fails here.
      yield* closeEndedHelpers().pipe(Effect.ignore({ log: true }));
      return { item, decision };
    },
    mapPersistenceError("decideProposal"),
    Effect.uninterruptible,
  );

  const resolveBatch = Effect.fnUntraced(function* (
    batch: Omit<CoordinatorQueuesAnswerNeedsYouBatchInput, "threadId"> & {
      readonly maker: QueueMaker;
      readonly threadId?: ThreadId;
    },
  ) {
    if (batch.items.some(({ id }) => botReference(id))) return yield* readOnlyBot();
    const first = batch.items[0];
    if (!first) return yield* invalid("items", "Provide at least one answer.");
    for (const input of batch.items) {
      const card = yield* readProposalCard(input.id);
      if (card === undefined) continue;
      if (batch.items.length > 1 || (batch.threadId ?? card.threadId) !== card.threadId) {
        return yield* invalid("items", "Answer a proposed Constitution alone, on its own thread.");
      }
      const { item, decision } = yield* decideProposal(card.id, input, batch.maker);
      return { items: [item], decisions: [decision] };
    }
    const shouldSteer = batch.steerThread !== false;
    const initialSteerStatus: CoordinatorSteerStatus = shouldSteer ? "pending" : "skipped";
    const now = DateTime.formatIso(yield* DateTime.now);

    const indexed = batch.items.map((input, position) => ({
      input,
      position,
      approvalId: parseMergeApprovalNeedsYouId(input.id),
    }));
    const normalEntries = indexed.filter((entry) => entry.approvalId === null);
    const mergeEntries = indexed.filter(
      (entry): entry is typeof entry & { readonly approvalId: string } => entry.approvalId !== null,
    );

    // Validate every merge approval entry before saving normal answers or calling GitHub.
    const validatedMerges: Array<{
      readonly position: number;
      readonly approvalId: string;
      readonly item: CoordinatorNeedsYouItem;
      readonly decision: "approved" | "rejected";
    }> = [];
    if (mergeEntries.length > 0) {
      if (batch.maker === undefined || batch.maker.kind !== "user") {
        return yield* invalid("maker", "Only the user can decide a merge approval.");
      }
      if (Option.isNone(governanceOption)) {
        return yield* new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: mergeEntries[0]!.input.id,
          reason: "Merge rules service is unavailable.",
        });
      }
      const seenMergeIds = new Set<string>();
      for (const entry of mergeEntries) {
        if (seenMergeIds.has(entry.approvalId)) {
          return yield* invalid("items", "Duplicate merge approval item in batch.");
        }
        seenMergeIds.add(entry.approvalId);
        const [approvalItem] = yield* readMergeApprovalNeedsYouRows({
          approvalId: entry.approvalId,
        });
        if (approvalItem === undefined) {
          return yield* new CoordinatorQueueNotFoundError({
            entity: "needs_you",
            id: entry.input.id,
          });
        }
        if (approvalItem.status !== "open") {
          return yield* new CoordinatorQueueConflictError({
            entity: "needs_you",
            id: entry.input.id,
            reason: `Needs-you item is already ${approvalItem.status}.`,
          });
        }
        if (batch.threadId !== undefined && approvalItem.threadId !== batch.threadId) {
          return yield* invalid("threadId", "All items must belong to the specified thread.");
        }
        const decision = yield* parseMergeApprovalDecision(approvalItem, entry.input, batch.maker);
        validatedMerges.push({
          position: entry.position,
          approvalId: entry.approvalId,
          item: approvalItem,
          decision,
        });
      }
    }

    const itemsByPosition = new Map<number, CoordinatorNeedsYouItem>();
    const decisionsByPosition = new Map<number, CoordinatorDecisionItem>();

    if (normalEntries.length > 0) {
      const firstNormalId = normalEntries[0]!.input.id;
      const write = Effect.forEach(normalEntries, ({ input }, normalPosition) =>
        Effect.gen(function* () {
          const existingRows = yield* sql`
            SELECT ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)}
            FROM coordinator_needs_you_items
            WHERE item_id = ${input.id}
          `;
          const [existingDecoded] = yield* decodeNeedsYouRows(existingRows);
          if (existingDecoded === undefined) {
            return yield* new CoordinatorQueueNotFoundError({ entity: "needs_you", id: input.id });
          }
          const existing = toNeedsYouItem(existingDecoded);
          if (existing.status !== "open") {
            return yield* new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: input.id,
              reason: `Needs-you item is already ${existing.status}.`,
            });
          }

          if (batch.threadId !== undefined && existing.threadId !== batch.threadId) {
            return yield* invalid("threadId", "All items must belong to the specified thread.");
          }
          if (
            input.expectedRevision !== undefined &&
            input.expectedRevision !== existing.revision
          ) {
            return yield* new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: input.id,
              reason: `Expected revision ${input.expectedRevision}, but the current revision is ${existing.revision}. Review the revised questions and submit again.`,
            });
          }
          const { chosenOptionId, humanNote } = yield* validateAnswer(
            existing,
            input,
            batch.threadId === undefined,
          );
          const matchedOption = existing.options.find((option) => option.id === chosenOptionId);
          const answersJson = yield* encodeAnswers({
            batchId: firstNormalId,
            position: normalPosition,
            ...(input.answers ? { answers: input.answers } : {}),
          });
          const updatedRows = yield* sql`
            UPDATE coordinator_needs_you_items
            SET status = 'resolved',
              answers_json = ${answersJson},
              chosen_option_id = ${chosenOptionId},
              human_note = ${humanNote},
              steer_status = ${initialSteerStatus},
              steer_delivery = NULL,
              steer_run_id = NULL,
              steer_error = NULL,
              updated_at = ${now},
              resolved_at = ${now}
            WHERE item_id = ${input.id} AND status = 'open'
            RETURNING ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)}
          `;
          if (updatedRows.length === 0) {
            return yield* new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: input.id,
              reason: "Needs-you item was already resolved concurrently.",
            });
          }
          const [updatedDecoded] = yield* decodeNeedsYouRows(updatedRows);
          if (updatedDecoded === undefined) {
            return yield* new CoordinatorQueuePersistenceError({ operation: "resolveNeedsYou" });
          }
          const resolvedItem = toNeedsYouItem(updatedDecoded);

          const decisionId = CoordinatorDecisionId.make(`decision:${yield* random.uuidV4()}`);
          const chosenOptionLabel = existing.questions
            ? formatAnswerLines(resolvedItem).join("\n")
            : (matchedOption?.label ??
              chosenOptionId ??
              (humanNote ?? "Custom answer").slice(0, 200));
          const rationale =
            humanNote ??
            matchedOption?.description ??
            `Resolved by ${batch.maker.kind} from Needs-You queue.`;
          const alternatives = existing.options
            .filter((option) => option.id !== chosenOptionId)
            .map((option) => option.label);
          const alternativesJson = yield* encodeAlternatives(alternatives);
          const visualArtifactJson =
            existing.visualArtifact === null
              ? null
              : yield* encodeVisualArtifact(existing.visualArtifact);

          const insertedDecisions = yield* sql`
            INSERT INTO coordinator_decisions (
              decision_id, thread_id, project_id, source_needs_you_id, actor, category,
              title, chosen_option, rationale, alternatives_json, reversible, visual_artifact_json,
              status, version, override_choice, override_note, overridden_at,
              steer_status, steer_delivery, steer_run_id, steer_error,
              created_at, updated_at
            )
            VALUES (
              ${decisionId}, ${resolvedItem.threadId}, ${resolvedItem.projectId}, ${resolvedItem.id},
              ${batch.maker.kind}, ${resolvedItem.category}, ${resolvedItem.title}, ${chosenOptionLabel},
              ${rationale}, ${alternativesJson}, 1, ${visualArtifactJson},
              'active', 1, NULL, NULL, NULL,
              'none', NULL, NULL, NULL,
              ${now}, ${now}
            )
            RETURNING ${sql.unsafe(DECISION_SELECT_COLUMNS)}
          `;
          const [decisionDecoded] = yield* decodeDecisionRows(insertedDecisions);
          if (decisionDecoded === undefined) {
            return yield* new CoordinatorQueuePersistenceError({
              operation: "resolveNeedsYou.decision",
            });
          }
          return { item: resolvedItem, decision: toDecisionItem(decisionDecoded) };
        }),
      );

      const committed = yield* sql.withTransaction(write).pipe(
        mapPersistenceError("resolveNeedsYou"),
        Effect.tap(() => notifyChanged),
      );
      const committedItems = committed.map((entry) => entry.item);
      const steeredItems = shouldSteer
        ? yield* deliverNeedsYouSteer(committedItems, batch.maker)
        : committedItems;
      for (let index = 0; index < normalEntries.length; index += 1) {
        const position = normalEntries[index]!.position;
        itemsByPosition.set(position, steeredItems[index]!);
        decisionsByPosition.set(position, committed[index]!.decision);
      }
    }

    // Run each merge approval sequentially outside any SQLite transaction.
    let firstMergeFailure: CoordinatorQueueError | null = null;
    if (validatedMerges.length > 0 && Option.isSome(governanceOption)) {
      const governance = governanceOption.value;
      for (const entry of validatedMerges) {
        const outcome = yield* governance
          .decideAndMergeApproval(
            { kind: "user" },
            { approvalId: entry.approvalId, decision: entry.decision },
          )
          .pipe(Effect.result);

        if (Result.isFailure(outcome)) {
          const queueError = governanceErrorToQueueError(entry.item.id, outcome.failure);
          firstMergeFailure ??= queueError;
          const [latestItem] = yield* readMergeApprovalNeedsYouRows({
            approvalId: entry.approvalId,
          });
          itemsByPosition.set(entry.position, latestItem ?? entry.item);
          continue;
        }

        const result = outcome.success;
        if (result.outcome === "merged" || result.outcome === "declined") {
          const fallbackNow = DateTime.formatIso(yield* DateTime.now);
          const fallbackDecision: CoordinatorDecisionItem = {
            id: CoordinatorDecisionId.make(`decision:merge-approval:${entry.approvalId}`),
            threadId: entry.item.threadId,
            projectId: entry.item.projectId,
            sourceNeedsYouId: entry.item.id,
            actor: "user",
            category: "risk",
            title: entry.item.title,
            chosenOption: entry.decision === "approved" ? "Approve once" : "Decline",
            rationale: result.threadMessage,
            alternatives: [entry.decision === "approved" ? "Decline" : "Approve once"],
            reversible: entry.decision !== "approved",
            visualArtifact: null,
            status: "active",
            version: 1,
            overrideChoice: null,
            overrideNote: null,
            overriddenAt: null,
            steerStatus: "none",
            steerDelivery: null,
            steerRunId: null,
            steerError: null,
            createdAt: fallbackNow,
            updatedAt: fallbackNow,
          };
          // Never fail or stop later merges after a merge or decline already succeeded.
          const decisionRecord = yield* recordUserDecision({
            item: entry.item,
            category: "risk",
            chosenOption: fallbackDecision.chosenOption,
            alternatives: fallbackDecision.alternatives,
            reversible: fallbackDecision.reversible,
            rationale: result.threadMessage,
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to persist merge approval decision", {
                approvalId: entry.approvalId,
                cause,
              }).pipe(Effect.as(fallbackDecision)),
            ),
          );
          let steerStatus: CoordinatorSteerStatus = shouldSteer ? "sent" : "skipped";
          let steerDelivery: CoordinatorSteerDelivery | null = null;
          let steerRunId: RunId | null = null;
          let steerError: string | null = null;
          if (shouldSteer) {
            const delivered = yield* deliverMergeResultNotice({
              approvalId: entry.approvalId,
              item: entry.item,
              key: result.outcome,
              text: result.threadMessage,
            });
            steerStatus = delivered.ok ? "sent" : "failed";
            steerDelivery = delivered.ok ? delivered.delivery : null;
            steerRunId = delivered.ok ? delivered.runId : null;
            steerError = delivered.ok ? null : delivered.error;
          }
          yield* notifyChanged;
          const [latestItem] = yield* readMergeApprovalNeedsYouRows({
            approvalId: entry.approvalId,
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to re-read merge approval after completion", {
                approvalId: entry.approvalId,
                cause,
              }).pipe(Effect.as([] as ReadonlyArray<CoordinatorNeedsYouItem>)),
            ),
          );
          const resolvedItem: CoordinatorNeedsYouItem = {
            ...(latestItem ?? entry.item),
            status: result.outcome === "merged" ? "resolved" : "dismissed",
            chosenOptionId:
              result.outcome === "merged"
                ? MERGE_APPROVAL_APPROVE_OPTION_ID
                : MERGE_APPROVAL_DECLINE_OPTION_ID,
            steerStatus,
            steerDelivery,
            steerRunId,
            steerError,
          };
          itemsByPosition.set(entry.position, resolvedItem);
          decisionsByPosition.set(entry.position, decisionRecord);
        } else {
          yield* notifyChanged;
          if (shouldSteer && result.notifyThread) {
            const causeKey = canonicalJsonDigest(result.cause).slice(0, 16);
            yield* deliverMergeResultNotice({
              approvalId: entry.approvalId,
              item: entry.item,
              key: `failed:${causeKey}`,
              text: result.threadMessage,
            });
          }
          const [latestItem] = yield* readMergeApprovalNeedsYouRows({
            approvalId: entry.approvalId,
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to re-read merge approval after failure", {
                approvalId: entry.approvalId,
                cause,
              }).pipe(Effect.as([] as ReadonlyArray<CoordinatorNeedsYouItem>)),
            ),
          );
          itemsByPosition.set(entry.position, latestItem ?? entry.item);
          firstMergeFailure ??= new CoordinatorQueueConflictError({
            entity: "needs_you",
            id: entry.item.id,
            reason: result.cause,
          });
        }
      }
    }

    if (normalEntries.length === 0 && firstMergeFailure !== null) {
      return yield* firstMergeFailure;
    }

    const items: Array<CoordinatorNeedsYouItem> = [];
    const decisions: Array<CoordinatorDecisionItem> = [];
    for (let position = 0; position < batch.items.length; position += 1) {
      const item = itemsByPosition.get(position);
      if (item !== undefined) items.push(item);
      const decision = decisionsByPosition.get(position);
      if (decision !== undefined) decisions.push(decision);
    }
    return { items, decisions };
  }, Effect.uninterruptible);

  const answerNeedsYouBatch: CoordinatorQueueService["Service"]["answerNeedsYouBatch"] = Effect.fn(
    "CoordinatorQueueService.answerNeedsYouBatch",
  )(function* (input) {
    return yield* resolveBatch(input);
  });

  const resolveNeedsYou: CoordinatorQueueService["Service"]["resolveNeedsYou"] = Effect.fn(
    "CoordinatorQueueService.resolveNeedsYou",
  )(function* ({ maker, steerThread, ...item }) {
    const result = yield* resolveBatch({ maker, items: [item], steerThread: steerThread ?? true });
    return { item: result.items[0]!, decision: result.decisions[0]! };
  });

  const dismissNeedsYou: CoordinatorQueueService["Service"]["dismissNeedsYou"] = Effect.fn(
    "CoordinatorQueueService.dismissNeedsYou",
  )(function* (input) {
    if (botReference(input.id)) return yield* readOnlyBot();
    const card = yield* readProposalCard(input.id);
    if (card !== undefined) {
      const discard = { id: input.id, chosenOptionId: CONSTITUTION_PROPOSAL_OPTION.discard };
      const { item } = yield* decideProposal(card.id, discard, input.maker ?? { kind: "agent" });
      return { item };
    }
    const approvalId = parseMergeApprovalNeedsYouId(input.id);
    if (approvalId !== null) {
      if (input.maker === undefined || input.maker.kind !== "user") {
        return yield* invalid("maker", "Only the user can dismiss a merge approval.");
      }
      if (input.humanNote !== undefined && input.humanNote.trim().length > 0) {
        return yield* invalid("humanNote", "Dismissing a merge approval takes no custom note.");
      }
      if (Option.isNone(governanceOption)) {
        return yield* new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: input.id,
          reason: "Merge rules service is unavailable.",
        });
      }
      const [existingItem] = yield* readMergeApprovalNeedsYouRows({ approvalId });
      if (existingItem === undefined) {
        return yield* new CoordinatorQueueNotFoundError({ entity: "needs_you", id: input.id });
      }
      if (existingItem.status !== "open") {
        return yield* new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: input.id,
          reason: `Needs-you item is already ${existingItem.status}.`,
        });
      }
      const result = yield* governanceOption.value
        .decideAndMergeApproval({ kind: "user" }, { approvalId, decision: "rejected" })
        .pipe(Effect.mapError((error) => governanceErrorToQueueError(input.id, error)));
      yield* notifyChanged;
      const delivered = yield* deliverMergeResultNotice({
        approvalId,
        item: existingItem,
        key: "declined",
        text: result.threadMessage,
      });
      const [latestItem] = yield* readMergeApprovalNeedsYouRows({ approvalId }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to re-read merge approval after dismiss", {
            approvalId,
            cause,
          }).pipe(Effect.as([] as ReadonlyArray<CoordinatorNeedsYouItem>)),
        ),
      );
      return {
        item: {
          ...(latestItem ?? existingItem),
          status: "dismissed" as const,
          chosenOptionId: MERGE_APPROVAL_DECLINE_OPTION_ID,
          steerStatus: delivered.ok ? ("sent" as const) : ("failed" as const),
          steerDelivery: delivered.ok ? delivered.delivery : null,
          steerRunId: delivered.ok ? delivered.runId : null,
          steerError: delivered.ok ? null : delivered.error,
        },
      };
    }

    const humanNote = input.maker?.kind === "agent" ? null : trimOrNull(input.humanNote);
    const now = DateTime.formatIso(yield* DateTime.now);

    const write = Effect.gen(function* () {
      const existingRows = yield* sql<{ readonly status: string }>`
        SELECT status FROM coordinator_needs_you_items WHERE item_id = ${input.id}
      `;
      const existing = existingRows[0];
      if (existing === undefined) {
        return yield* new CoordinatorQueueNotFoundError({ entity: "needs_you", id: input.id });
      }
      if (existing.status !== "open") {
        return yield* new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: input.id,
          reason: `Needs-you item is already ${existing.status}.`,
        });
      }
      const updated = yield* sql`
        UPDATE coordinator_needs_you_items
        SET status = 'dismissed',
          human_note = COALESCE(${humanNote}, human_note),
          steer_status = 'none',
          updated_at = ${now},
          resolved_at = ${now}
        WHERE item_id = ${input.id} AND status = 'open'
        RETURNING ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)}
      `;
      if (updated.length === 0) {
        return yield* new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: input.id,
          reason: "Needs-you item was already closed concurrently.",
        });
      }
      const [decoded] = yield* decodeNeedsYouRows(updated);
      if (decoded === undefined) {
        return yield* new CoordinatorQueuePersistenceError({ operation: "dismissNeedsYou" });
      }
      return { item: toNeedsYouItem(decoded) };
    });

    return yield* sql.withTransaction(write).pipe(
      mapPersistenceError("dismissNeedsYou"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
  });

  const recordDecision: CoordinatorQueueService["Service"]["recordDecision"] = Effect.fn(
    "CoordinatorQueueService.recordDecision",
  )(function* (input) {
    const title = input.title.trim();
    const chosenOption = input.chosenOption.trim();
    if (title.length === 0) {
      return yield* new CoordinatorQueueValidationError({
        field: "title",
        reason: "Decision title must not be blank.",
      });
    }
    if (chosenOption.length === 0) {
      return yield* new CoordinatorQueueValidationError({
        field: "chosenOption",
        reason: "Decision chosenOption must not be blank.",
      });
    }
    const visualArtifact = input.visualArtifact ?? null;
    yield* validateVisualArtifact(input.threadId, visualArtifact);

    const alternativesJson = yield* encodeAlternatives(input.alternatives ?? []).pipe(
      mapPersistenceError("recordDecision"),
    );
    const visualArtifactJson =
      visualArtifact === null
        ? null
        : yield* encodeVisualArtifact(visualArtifact).pipe(mapPersistenceError("recordDecision"));
    const now = DateTime.formatIso(yield* DateTime.now);
    const projectId = yield* resolveProjectId(input.threadId, input.projectId);
    const actor = input.actor ?? "agent";
    const category = input.category ?? "other";
    const reversible = input.reversible === false ? 0 : 1;

    const write = Effect.gen(function* () {
      const counted = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS "count"
        FROM coordinator_decisions
        WHERE thread_id = ${input.threadId}
      `;
      if ((counted[0]?.count ?? 0) >= MAX_DECISIONS_PER_THREAD) {
        return yield* new CoordinatorQueueValidationError({
          field: "threadId",
          reason: `Thread already has ${MAX_DECISIONS_PER_THREAD} recorded decisions.`,
        });
      }
      const id = CoordinatorDecisionId.make(`decision:${yield* random.uuidV4()}`);
      const inserted = yield* sql`
        INSERT INTO coordinator_decisions (
          decision_id, thread_id, project_id, source_needs_you_id, actor, category,
          title, chosen_option, rationale, alternatives_json, reversible, visual_artifact_json,
          status, version, override_choice, override_note, overridden_at,
          steer_status, steer_delivery, steer_run_id, steer_error,
          created_at, updated_at
        )
        VALUES (
          ${id}, ${input.threadId}, ${projectId}, NULL, ${actor}, ${category},
          ${title}, ${chosenOption}, ${input.rationale}, ${alternativesJson}, ${reversible}, ${visualArtifactJson},
          'active', 1, NULL, NULL, NULL,
          'none', NULL, NULL, NULL,
          ${now}, ${now}
        )
        RETURNING ${sql.unsafe(DECISION_SELECT_COLUMNS)}
      `;
      const [decoded] = yield* decodeDecisionRows(inserted);
      if (decoded === undefined) {
        return yield* new CoordinatorQueuePersistenceError({ operation: "recordDecision" });
      }
      return toDecisionItem(decoded);
    });

    return yield* sql.withTransaction(write).pipe(
      mapPersistenceError("recordDecision"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
  });

  // Untraced: post-commit steer delivery shared by overrideDecision and retrySteer.
  const deliverDecisionOverrideSteer = Effect.fnUntraced(function* (
    decision: CoordinatorDecisionItem,
    maker: QueueMaker | { readonly kind: "retry" },
  ) {
    const delivered = yield* deliverSteer({
      threadId: decision.threadId,
      projectId: decision.projectId,
      commandId: decisionOverrideCommandId(decision.id, decision.version),
      messageId: decisionOverrideMessageId(decision.id, decision.version),
      text:
        maker.kind === "agent"
          ? `Override by ${maker.threadId === undefined ? "an automated client" : `agent thread ${maker.threadId}`}.\n${formatDecisionOverrideSteerText(decision)}`
          : formatDecisionOverrideSteerText(decision),
      createdBy: maker.kind === "user" ? "user" : "system",
    });
    const now = DateTime.formatIso(yield* DateTime.now);
    const steerStatus: CoordinatorSteerStatus = delivered.ok ? "sent" : "failed";
    const steerDelivery = delivered.ok ? delivered.delivery : null;
    const steerRunId = delivered.ok ? delivered.runId : null;
    const steerError = delivered.ok ? null : delivered.error;
    const rows = yield* sql`
      UPDATE coordinator_decisions
      SET steer_status = ${steerStatus},
        steer_delivery = ${steerDelivery},
        steer_run_id = ${steerRunId},
        steer_error = ${steerError},
        updated_at = ${now}
      WHERE decision_id = ${decision.id} AND version = ${decision.version}
      RETURNING ${sql.unsafe(DECISION_SELECT_COLUMNS)}
    `.pipe(
      mapPersistenceError("deliverDecisionOverrideSteer"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    const [decoded] = yield* decodeDecisionRows(rows).pipe(
      mapPersistenceError("deliverDecisionOverrideSteer"),
    );
    return decoded === undefined
      ? {
          ...decision,
          steerStatus,
          steerDelivery,
          steerRunId,
          steerError,
          updatedAt: now,
        }
      : toDecisionItem(decoded);
  });

  const overrideDecision: CoordinatorQueueService["Service"]["overrideDecision"] = Effect.fn(
    "CoordinatorQueueService.overrideDecision",
  )(function* (input) {
    if (botReference(input.id)) return yield* readOnlyBot();
    const overrideChoice = input.overrideChoice.trim();
    if (overrideChoice.length === 0) {
      return yield* new CoordinatorQueueValidationError({
        field: "overrideChoice",
        reason: "overrideChoice must not be blank.",
      });
    }
    const expectedVersion = input.expectedVersion ?? 1;
    const overrideNote = trimOrNull(input.overrideNote);
    const shouldSteer = input.steerThread !== false;
    const initialSteerStatus: CoordinatorSteerStatus = shouldSteer ? "pending" : "skipped";
    const now = DateTime.formatIso(yield* DateTime.now);

    const write = Effect.gen(function* () {
      const updated = yield* sql`
        UPDATE coordinator_decisions
        SET status = 'overridden',
          version = version + 1,
          override_choice = ${overrideChoice},
          override_note = ${overrideNote},
          overridden_at = ${now},
          steer_status = ${initialSteerStatus},
          steer_delivery = NULL,
          steer_run_id = NULL,
          steer_error = NULL,
          updated_at = ${now}
        WHERE decision_id = ${input.id} AND version = ${expectedVersion}
        RETURNING ${sql.unsafe(DECISION_SELECT_COLUMNS)}
      `;
      if (updated.length === 0) {
        const existingRows = yield* sql<{ readonly version: number }>`
          SELECT version FROM coordinator_decisions WHERE decision_id = ${input.id}
        `;
        const existing = existingRows[0];
        if (existing === undefined) {
          return yield* new CoordinatorQueueNotFoundError({ entity: "decision", id: input.id });
        }
        return yield* new CoordinatorQueueConflictError({
          entity: "decision",
          id: input.id,
          reason: `Version conflict: expected ${expectedVersion}, current version is ${existing.version}.`,
        });
      }
      const [decoded] = yield* decodeDecisionRows(updated);
      if (decoded === undefined) {
        return yield* new CoordinatorQueuePersistenceError({ operation: "overrideDecision" });
      }
      return toDecisionItem(decoded);
    });

    const committed = yield* sql.withTransaction(write).pipe(
      mapPersistenceError("overrideDecision"),
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );
    if (!shouldSteer) {
      return { decision: committed };
    }
    const steered = yield* deliverDecisionOverrideSteer(committed, input.maker);
    return { decision: steered };
  });

  const retrySteer: CoordinatorQueueService["Service"]["retrySteer"] = Effect.fn(
    "CoordinatorQueueService.retrySteer",
  )(function* (input) {
    if (botReference(input.id)) return yield* readOnlyBot();
    if (input.targetKind === "needs_you") {
      return yield* Effect.gen(function* () {
        const claim = Effect.gen(function* () {
          const [target] = yield* sql<{ threadId: ThreadId; batchId: string | null }>`
            SELECT thread_id AS "threadId", json_extract(answers_json,'$.batchId') AS "batchId"
            FROM coordinator_needs_you_items WHERE item_id = ${input.id}
          `;
          if (!target)
            return yield* new CoordinatorQueueNotFoundError({ entity: "needs_you", id: input.id });
          const now = yield* DateTime.now;
          const staleBefore = DateTime.formatIso(
            DateTime.subtract(now, { minutes: PENDING_STEER_TIMEOUT_MINUTES }),
          );
          const rows = yield* sql`
            UPDATE coordinator_needs_you_items SET steer_status='pending', updated_at=${DateTime.formatIso(now)}
            WHERE thread_id=${target.threadId} AND status='resolved'
              AND (steer_status='failed' OR (steer_status='pending' AND updated_at < ${staleBefore}))
              AND ${target.batchId === null ? sql`item_id=${input.id}` : sql`json_extract(answers_json,'$.batchId')=${target.batchId}`}
            RETURNING ${sql.unsafe(NEEDS_YOU_SELECT_COLUMNS)}
          `;
          const claimed = yield* decodeNeedsYouRows(rows);
          if (!claimed.some((row) => row.id === input.id)) {
            return yield* new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: input.id,
              reason: "Only failed or timed-out deliveries can be retried.",
            });
          }
          return claimed
            .toSorted((a, b) => (a.response?.position ?? 0) - (b.response?.position ?? 0))
            .map(toNeedsYouItem);
        });
        const items = yield* sql
          .withTransaction(claim)
          .pipe(mapPersistenceError("retrySteer.needsYou"));
        const delivered = yield* deliverNeedsYouSteer(items, input.maker, true);
        return {
          targetKind: "needs_you" as const,
          item: delivered.find((item) => item.id === input.id)!,
        };
      }).pipe(Effect.uninterruptible);
    }
    if (input.targetKind === "decision") {
      const rows = yield* sql`
        SELECT ${sql.unsafe(DECISION_SELECT_COLUMNS)}
        FROM coordinator_decisions
        WHERE decision_id = ${input.id}
      `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("retrySteer.decision"));
      const [decoded] = yield* decodeDecisionRows(rows).pipe(
        mapPersistenceError("retrySteer.decision"),
      );
      if (decoded === undefined) {
        return yield* new CoordinatorQueueNotFoundError({ entity: "decision", id: input.id });
      }
      const decision = toDecisionItem(decoded);
      if (decision.status !== "overridden" || decision.overrideChoice === null) {
        return yield* new CoordinatorQueueConflictError({
          entity: "decision",
          id: input.id,
          reason: "Cannot retry steer on a decision that has not been overridden.",
        });
      }
      // The stored actor made the initial decision. It cannot prove who overrode it.
      const retried = yield* deliverDecisionOverrideSteer(decision, { kind: "retry" });
      return { targetKind: "decision" as const, decision: retried };
    }

    const rows = yield* sql`
      SELECT ${sql.unsafe(WAIT_SELECT_COLUMNS)}
      FROM coordinator_wait_items
      WHERE item_id = ${input.id}
    `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("retrySteer.wait"));
    const [decoded] = yield* decodeWaitRows(rows).pipe(mapPersistenceError("retrySteer.wait"));
    if (decoded === undefined) {
      return yield* new CoordinatorQueueNotFoundError({ entity: "wait", id: input.id });
    }
    const wait = toWaitItem(decoded);
    if (wait.status !== "resolved") {
      return yield* new CoordinatorQueueConflictError({
        entity: "wait",
        id: input.id,
        reason: `Cannot retry wake while wait item is ${wait.status}.`,
      });
    }
    const retried = yield* deliverWaitWake(wait);
    return { targetKind: "wait" as const, wait: retried };
  });

  const resolveWaitsByTarget: CoordinatorQueueService["Service"]["resolveWaitsByTarget"] =
    Effect.fn("CoordinatorQueueService.resolveWaitsByTarget")(function* (input) {
      const targetKey = input.targetKey.trim();
      if (targetKey.length === 0) return [];
      const resolutionSummary = trimOrNull(input.resolutionSummary);
      const eventId = trimOrNull(input.eventId);
      const wakeOwners = input.wakeOwners !== false ? 1 : 0;
      const now = DateTime.formatIso(yield* DateTime.now);

      const write = Effect.gen(function* () {
        const updated = yield* sql`
          UPDATE coordinator_wait_items
          SET status = 'resolved',
            resolution_summary = COALESCE(${resolutionSummary}, resolution_summary),
            resolved_by_event_id = COALESCE(${eventId}, resolved_by_event_id),
            wake_status = CASE WHEN (${wakeOwners} = 1 AND wake_on_resolve = 1) THEN 'pending' ELSE 'skipped' END,
            pr_check_after = NULL,
            wake_error = NULL,
            updated_at = ${now},
            resolved_at = ${now}
          WHERE kind = ${input.kind}
            AND target_key = ${targetKey}
            AND (${input.waitId ?? null} IS NULL OR item_id = ${input.waitId ?? null})
            AND status = 'open'
          RETURNING ${sql.unsafe(WAIT_SELECT_COLUMNS)}
        `;
        const decoded = yield* decodeWaitRows(updated);
        return decoded.map(toWaitItem);
      });

      const resolved = yield* sql.withTransaction(write).pipe(
        mapPersistenceError("resolveWaitsByTarget"),
        Effect.tap((items) => (items.length === 0 ? Effect.void : notifyChanged)),
        Effect.uninterruptible,
      );
      if (resolved.length === 0) return [];

      const finalized: Array<CoordinatorWaitItem> = [];
      for (const wait of resolved) {
        finalized.push(wait.wakeStatus === "pending" ? yield* deliverWaitWake(wait) : wait);
      }
      return finalized;
    });

  // Check for merges during downtime at startup, but keep the retry delay for unreadable PRs.
  let firstSweep = true;
  const checkPullRequestWaits = Effect.fn("CoordinatorQueueService.checkPullRequestWaits")(
    function* (input: PullRequestCheck) {
      const now = yield* Clock.currentTimeMillis;
      const nowIso = DateTime.formatIso(DateTime.makeUnsafe(now));
      const id = input.type === "add" ? input.id : null;
      const startup = input.type === "sweep" && firstSweep;
      if (input.type === "sweep") {
        // Resume the commit-to-send gap with the original command id. A failed send gets one retry.
        const stale = DateTime.formatIso(DateTime.makeUnsafe(now - PR_WAKE_RETRY_MS));
        const pending = yield* sql`
          SELECT ${sql.unsafe(WAIT_SELECT_COLUMNS)} FROM coordinator_wait_items
          WHERE kind = 'pr' AND status = 'resolved' AND wake_status IN ('pending', 'failed')
            AND pr_armed = 1 AND resolved_by_event_id LIKE 'pr.%'
            AND ((wake_status = 'pending' AND (${startup ? 1 : 0} = 1 OR updated_at <= ${stale}))
              OR (wake_status = 'failed' AND pr_check_after <= ${now}))
        `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("checkPullRequestWaits"));
        const wakes = yield* decodeWaitRows(pending).pipe(
          mapPersistenceError("checkPullRequestWaits"),
        );
        for (const row of wakes) yield* deliverWaitWake(toWaitItem(row));
      }
      const rows = yield* sql<{
        id: CoordinatorWaitId;
        threadId: ThreadId;
        projectId: ProjectId | null;
        targetKey: string;
        targetUrl: string | null;
        armed: number;
        createdAt: string;
        reason: string | null;
      }>`
        SELECT item_id AS id, thread_id AS threadId, project_id AS projectId, target_key AS targetKey,
          target_url AS targetUrl, pr_armed AS armed, created_at AS createdAt, wake_error AS reason
        FROM coordinator_wait_items
        WHERE kind = 'pr' AND status = 'open'
          AND (${id} IS NULL OR item_id = ${id})
          AND (${input.type === "watch" ? 1 : 0} = 1 OR pr_check_after IS NULL OR pr_check_after <= ${now}
            OR (${startup ? 1 : 0} = 1 AND wake_error IS NULL))
      `.pipe(NodeSqliteClient.readOnly, mapPersistenceError("checkPullRequestWaits"));
      if (startup) firstSweep = false;
      const groups = Map.groupBy(
        rows.map((row) => ({ ...row, pr: pullRequestTarget(row.targetKey, row.targetUrl) })),
        ({ projectId, pr }) => `${projectId} github.com/${pr?.key}`,
      );
      yield* Effect.forEach(
        groups,
        ([key, group]) =>
          Effect.gen(function* () {
            const { projectId, pr } = group[0]!;
            if (input.type === "watch" && key !== `${input.projectId} ${input.key.toLowerCase()}`)
              return;
            const notified =
              input.type === "watch"
                ? input.notified
                : input.type === "sweep"
                  ? input.watched?.get(key)
                  : undefined;
            if (
              notified &&
              input.type === "sweep" &&
              group.every((wait) => wait.armed && !wait.reason)
            )
              return;
            const state =
              input.type === "watch"
                ? input.state
                : pr && projectId
                  ? yield* input
                      .read({
                        projectId,
                        host: "github.com",
                        repository: pr.repository,
                        number: pr.number,
                      })
                      .pipe(
                        Effect.map((fp) => fp?.state),
                        Effect.catch((error) => {
                          const cause =
                            error._tag === "PullRequestOperationError" ? error.cause : null;
                          return Effect.succeed(isProviderError(cause) ? cause : null);
                        }),
                      )
                  : null;
            for (const wait of group) {
              if (state === "merged" || state === "closed") {
                if (!pr) continue;
                yield* resolveWaitsByTarget({
                  kind: "pr",
                  targetKey: wait.targetKey,
                  waitId: wait.id,
                  eventId: `pr.${state}:${pr.key}`,
                  resolutionSummary: `Pull request ${pr.key} ${state}.`,
                  wakeOwners:
                    wait.armed === 1 &&
                    !(input.type === "add" && input.own) &&
                    !notified?.has(wait.threadId),
                });
                continue;
              }
              const { reason, retryAt } = nextPullRequestCheck(
                pr ? state : "invalid",
                now,
                wait.createdAt,
              );
              if (!retryAt && wait.reason === reason && (wait.armed || !pr)) continue;
              const changed = yield* sql`
                UPDATE coordinator_wait_items
                SET pr_armed = CASE WHEN ${state === "open" ? 1 : 0} = 1 THEN 1 ELSE pr_armed END,
                    pr_check_after = ${retryAt},
                    wake_error = ${reason},
                    updated_at = CASE WHEN wake_error IS ${reason} THEN updated_at ELSE ${nowIso} END
                WHERE item_id = ${wait.id} AND status = 'open'
                RETURNING item_id
              `.pipe(mapPersistenceError("checkPullRequestWaits"));
              if (changed.length && reason !== wait.reason) yield* notifyChanged;
            }
          }),
        { concurrency: 8, discard: true },
      );
    },
  );

  const onExternalEvent: CoordinatorQueueService["Service"]["onExternalEvent"] = Effect.fn(
    "CoordinatorQueueService.onExternalEvent",
  )(function* (event) {
    switch (event.type) {
      case "thread.settled":
        return yield* resolveWaitsByTarget({
          kind: "thread",
          targetKey: event.threadId,
          resolutionSummary: event.summary ?? `Thread ${event.threadId} settled.`,
          eventId: event.eventId,
        });
      case "thread.run_settled":
        return yield* resolveWaitsByTarget({
          kind: "thread",
          targetKey: event.threadId,
          resolutionSummary:
            event.summary ??
            `Run ${event.runId} on thread ${event.threadId} settled${event.status ? ` (${event.status})` : ""}.`,
          eventId: event.eventId,
        });
      case "pr.merged":
      case "pr.closed":
      case "pr.checks_completed": {
        const defaultSummary =
          event.type === "pr.merged"
            ? `Pull request ${event.prKey} merged.`
            : event.type === "pr.closed"
              ? `Pull request ${event.prKey} closed.`
              : `Pull request ${event.prKey} checks completed${event.conclusion ? ` (${event.conclusion})` : ""}.`;
        const summary = event.summary ?? defaultSummary;
        const primary = yield* resolveWaitsByTarget({
          kind: "pr",
          targetKey: event.prKey,
          resolutionSummary: summary,
          eventId: event.eventId,
        });
        if (event.url === undefined || event.url === event.prKey) return primary;
        const byUrl = yield* resolveWaitsByTarget({
          kind: "pr",
          targetKey: event.url,
          resolutionSummary: summary,
          eventId: event.eventId,
        });
        return [...primary, ...byUrl];
      }
      case "workflow.run_ended":
        return yield* resolveWaitsByTarget({
          kind: "event",
          targetKey: event.workflowRunId,
          resolutionSummary:
            event.summary ??
            `Workflow run ${event.workflowRunId} ended${event.status ? ` (${event.status})` : ""}.`,
          eventId: event.eventId,
        });
      case "custom.event":
        return yield* resolveWaitsByTarget({
          kind: event.kind ?? "event",
          targetKey: event.targetKey,
          resolutionSummary: event.summary ?? `Event ${event.targetKey} occurred.`,
          eventId: event.eventId,
        });
    }
  });

  return CoordinatorQueueService.of({
    getSnapshot,
    subscribe,
    subscribeMutations,
    notifyWaitsChanged: notifyChanged,
    addWait,
    checkPullRequestWaits,
    resolveWait,
    itemOwner,
    listWaits,
    addNeedsYou,
    answerNeedsYouBatch,
    resolveNeedsYou,
    dismissNeedsYou,
    closeEndedHelpers,
    listNeedsYou,
    recordDecision,
    overrideDecision,
    listDecisions,
    retrySteer,
    resolveWaitsByTarget,
    onExternalEvent,
  });
});

export const layer = Layer.effect(CoordinatorQueueService, make);

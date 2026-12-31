import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";

import { AuthEnvironmentScope } from "./auth.ts";
import {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  NonBlankString,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnId,
} from "./baseSchemas.ts";
import { ThreadEnvMode } from "./environment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderFallbackMode } from "./priorityQuotaScheduler.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { utf8ByteLength } from "./threadConstitutionText.ts";

const token = Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(256));
const digest = token;
const instant = Schema.DateTimeUtcFromString;
const boundId = Schema.isMaxLength(256);
const commandId = CommandId.check(boundId);
const projectId = ProjectId.check(boundId);
const environmentId = EnvironmentId.check(boundId);
const threadId = ThreadId.check(boundId);
const text = (bytes: number) =>
  NonBlankString.check(
    Schema.isMaxLength(bytes),
    Schema.makeFilter((value: string) => utf8ByteLength(value) <= bytes),
  );
const message = text(16 * 1024);
const factText = text(2 * 1024);

export const BotId = token.pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;
export const BotInvocationId = token.pipe(Schema.brand("BotInvocationId"));
export type BotInvocationId = typeof BotInvocationId.Type;
export const BotConversationId = token.pipe(Schema.brand("BotConversationId"));
export type BotConversationId = typeof BotConversationId.Type;
export const BotAudienceId = token.pipe(Schema.brand("BotAudienceId"));
export type BotAudienceId = typeof BotAudienceId.Type;
export const BotStoreId = token.pipe(Schema.brand("BotStoreId"));
export type BotStoreId = typeof BotStoreId.Type;
export const BotComputerId = token.pipe(Schema.brand("BotComputerId"));
export type BotComputerId = typeof BotComputerId.Type;
export const BotLinkId = token.pipe(Schema.brand("BotLinkId"));
export type BotLinkId = typeof BotLinkId.Type;
export const BotDirectiveId = token.pipe(Schema.brand("BotDirectiveId"));
export type BotDirectiveId = typeof BotDirectiveId.Type;
export const BotDecisionId = token.pipe(Schema.brand("BotDecisionId"));
export type BotDecisionId = typeof BotDecisionId.Type;
export const BotOptionId = token.pipe(Schema.brand("BotOptionId"));
export type BotOptionId = typeof BotOptionId.Type;
export const BotActionId = token.pipe(Schema.brand("BotActionId"));
export type BotActionId = typeof BotActionId.Type;
export const BotFactId = token.pipe(Schema.brand("BotFactId"));
export type BotFactId = typeof BotFactId.Type;
export const BotOperationId = token.pipe(Schema.brand("BotOperationId"));
export type BotOperationId = typeof BotOperationId.Type;
export const BotBindingId = token.pipe(Schema.brand("BotBindingId"));
export type BotBindingId = typeof BotBindingId.Type;
export const BotPrincipalId = token.pipe(Schema.brand("BotPrincipalId"));
export type BotPrincipalId = typeof BotPrincipalId.Type;

export const BotRef = Schema.Struct({ homeEnvironmentId: environmentId, botId: BotId });
export type BotRef = typeof BotRef.Type;
export const BotState = Schema.Literals(["draft", "active", "paused", "archived"]);
export type BotState = typeof BotState.Type;
export const BotHealth = Schema.Literals(["ready", "blocked", "degraded", "stopping"]);
export type BotHealth = typeof BotHealth.Type;
export const BotInvocationStatus = Schema.Literals([
  "received",
  "queued",
  "held",
  "preparing",
  "submitted",
  "running",
  "waiting_for_human",
  "stopping",
  "succeeded",
  "cancelled",
  "expired",
  "failed",
  "interrupted",
  "uncertain",
]);
export type BotInvocationStatus = typeof BotInvocationStatus.Type;
export const BotDecisionStatus = Schema.Literals([
  "pending",
  "approved",
  "declined",
  "expired",
  "cancelled",
  "superseded",
]);
export type BotDecisionStatus = typeof BotDecisionStatus.Type;
export const BotDeliveryStatus = Schema.Literals([
  "pending_approval",
  "ready",
  "sending",
  "sent",
  "retry_at",
  "denied",
  "expired",
  "cancelled",
  "failed",
  "uncertain",
]);
export type BotDeliveryStatus = typeof BotDeliveryStatus.Type;
export const BotReason = Schema.Literals([
  "revision_conflict",
  "source_denied",
  "capability_missing",
  "computer_offline",
  "memory_unavailable",
  "rate_limited",
  "quota_held",
  "approval_stale",
  "execution_uncertain",
  "not_found",
  "invalid_input",
  "command_conflict",
  "generation_conflict",
  "policy_changed",
  "unavailable",
]);
export type BotReason = typeof BotReason.Type;
export const BotError = Schema.TaggedStruct("BotError", {
  reason: BotReason,
  retryAt: Schema.optionalKey(instant),
});
export type BotError = typeof BotError.Type;

export const BotOwnerRight = Schema.Literals(["status", "direct", "readResult", "cancelOwn"]);
export type BotOwnerRight = typeof BotOwnerRight.Type;
const rights = Schema.Array(BotOwnerRight).check(Schema.isMaxLength(4), Schema.isUnique());
export const BotRoleGrant = Schema.Struct({ kind: Schema.Literal("bot"), rights });
export type BotRoleGrant = typeof BotRoleGrant.Type;
export const BotWorkspace = Schema.Struct({ environmentId, projectId, strategy: ThreadEnvMode });
export type BotWorkspace = typeof BotWorkspace.Type;
const learning = Schema.Literals(["private_auto", "off"]);
const memoryPolicy = {
  recall: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  learning: learning.pipe(Schema.withDecodingDefault(Effect.succeed("private_auto" as const))),
};
const computerChoice = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unassigned") }),
  Schema.Struct({ kind: Schema.Literal("host"), environmentId }),
  Schema.Struct({ kind: Schema.Literal("personal"), computerId: BotComputerId }),
]);
export const BotResources = Schema.Struct({
  memory: Schema.Struct({
    storeId: BotStoreId,
    generation: PositiveInt,
    revision: PositiveInt,
    ...memoryPolicy,
  }),
  computer: computerChoice,
});
export type BotResources = typeof BotResources.Type;

// Use the canonical selection form. Legacy provider and free-form option maps do not belong in Bot commands.
const selection = Schema.Struct({
  instanceId: ProviderInstanceId.check(boundId),
  model: token,
  options: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: token, value: Schema.Union([token, Schema.Boolean]) })).check(
      Schema.isMaxLength(32),
    ),
  ),
}).pipe(Schema.decodeTo(ModelSelection));
const route = Schema.Struct({
  primary: selection,
  mode: ProviderFallbackMode,
  candidates: Schema.Array(selection).check(Schema.isMaxLength(8)),
});
const limits = Schema.Struct({
  queuedPerConversation: PositiveInt.check(Schema.isLessThanOrEqualTo(8)),
  queuedPerBot: PositiveInt.check(Schema.isLessThanOrEqualTo(50)),
  activePerBot: Schema.Literal(1),
  startsPerDay: PositiveInt,
  activeMinutes: PositiveInt,
});
const name = text(128);
const allowedProjects = Schema.Array(projectId).check(Schema.isMaxLength(64), Schema.isUnique());
const settings = {
  name,
  purpose: text(1024),
  instructions: message,
  defaultProjectId: Schema.optionalKey(projectId),
  allowedProjects,
  role: BotRoleGrant,
  route,
  limits,
  triggers: Schema.Tuple([]),
  delivery: Schema.Literal("deva_only"),
};
export const BotDefinition = Schema.Struct({
  ref: BotRef,
  revision: PositiveInt,
  state: BotState,
  ...settings,
  resources: BotResources,
});
export type BotDefinition = typeof BotDefinition.Type;
export const BotSummary = Schema.Struct({
  ref: BotRef,
  revision: PositiveInt,
  state: BotState,
  health: BotHealth,
  name,
  queued: NonNegativeInt,
  pendingDecisions: NonNegativeInt,
  reason: Schema.optionalKey(BotReason),
  updatedAt: instant,
});
export type BotSummary = typeof BotSummary.Type;

const ownerTarget = { environmentId, projectId, ownerThreadId: threadId };
export const BotOwnerLink = Schema.Struct({
  linkId: BotLinkId,
  botId: BotId,
  ...ownerTarget,
  rights,
  revision: PositiveInt,
  incarnation: token,
  epoch: NonNegativeInt,
  constitutionRevision: NonNegativeInt,
  policyDigest: digest,
  state: Schema.Literals(["active", "revoked", "expired"]),
  expiresAt: Schema.optionalKey(instant),
});
export type BotOwnerLink = typeof BotOwnerLink.Type;
export const BotExecutionRef = Schema.Struct({
  environmentId,
  projectId,
  threadId,
  runId: RunId.check(boundId),
  messageId: MessageId.check(boundId),
});
export type BotExecutionRef = typeof BotExecutionRef.Type;
export const BotConversation = Schema.Struct({
  conversationId: BotConversationId,
  generation: PositiveInt,
});
export type BotConversation = typeof BotConversation.Type;
const source = Schema.Literals([
  "web",
  "mobile",
  "agent",
  "directive",
  "channel",
  "schedule",
  "heartbeat",
  "webhook",
  "external",
]);
export const BotInvocationSummary = Schema.Struct({
  ref: BotRef,
  invocationId: BotInvocationId,
  ...BotConversation.fields,
  revision: PositiveInt,
  source,
  status: BotInvocationStatus,
  decisionStatus: Schema.optionalKey(BotDecisionStatus),
  deliveryStatus: Schema.optionalKey(BotDeliveryStatus),
  reason: Schema.optionalKey(BotReason),
  execution: Schema.optionalKey(BotExecutionRef),
  receivedAt: instant,
  finishedAt: Schema.optionalKey(instant),
});
export type BotInvocationSummary = typeof BotInvocationSummary.Type;
const link = { linkId: BotLinkId, linkRevision: PositiveInt };
export const BotDirective = Schema.Struct({
  directiveId: BotDirectiveId,
  invocationId: BotInvocationId,
  sourceInvocationId: BotInvocationId,
  ...link,
  briefDigest: digest,
  deadline: instant,
  commandId,
  messageId: MessageId.check(boundId),
  status: BotInvocationStatus,
  execution: Schema.optionalKey(BotExecutionRef),
});
export type BotDirective = typeof BotDirective.Type;

// The server stores the conversation origin on its own thread and binds Owner work to individual attempts.
export const BotOrigin = Schema.Struct({
  kind: Schema.Literal("bot"),
  ref: BotRef,
  ...BotConversation.fields,
  audienceId: BotAudienceId,
});
export type BotOrigin = typeof BotOrigin.Type;
const generations = {
  memoryGeneration: PositiveInt,
  computerGeneration: Schema.optionalKey(PositiveInt),
};
export const BotExecutionContext = Schema.Struct({
  ...BotOrigin.fields,
  invocationId: BotInvocationId,
  source,
  revision: PositiveInt,
  epoch: NonNegativeInt,
  policyDigest: digest,
  target: BotWorkspace,
  ...generations,
  fence: PositiveInt,
  expiresAt: instant,
});
export type BotExecutionContext = typeof BotExecutionContext.Type;
export const BotDirectiveBinding = Schema.Struct({
  directive: BotDirective,
  target: Schema.Struct(ownerTarget),
  resultRights: rights,
  causalChain: Schema.Array(BotInvocationId).check(Schema.isMaxLength(32), Schema.isUnique()),
  execution: BotExecutionRef,
  attemptId: RunAttemptId.check(boundId),
  context: BotExecutionContext,
});
export type BotDirectiveBinding = typeof BotDirectiveBinding.Type;

const actionClass = Schema.Literals(["owner_brief", "same_dm_release"]);
export const BotAction = Schema.Struct({
  kind: Schema.Literal("action"),
  actionId: BotActionId,
  version: PositiveInt,
  operation: actionClass,
  account: token,
  parametersDigest: digest,
  audienceId: BotAudienceId,
  destination: token,
  payloadDigest: digest,
  renderedParts: Schema.Array(digest).check(Schema.isBetweenLength(1, 32)),
});
export type BotAction = typeof BotAction.Type;
const runtimeTarget = {
  kind: Schema.Literal("runtime"),
  environmentId,
  threadId,
  runId: RunId.check(boundId),
  nodeId: NodeId.check(boundId),
  turnId: TurnId.check(boundId),
  requestId: RuntimeRequestId.check(boundId),
};
export const BotDecisionTarget = Schema.Union([
  BotAction,
  Schema.Struct({ ...runtimeTarget, providerSessionId: ProviderSessionId.check(boundId) }),
]);
export type BotDecisionTarget = typeof BotDecisionTarget.Type;
const option = Schema.Struct({
  optionId: BotOptionId,
  label: text(128),
  decision: Schema.Literals(["accept", "decline", "cancel"]),
});
const decision = {
  decisionId: BotDecisionId,
  revision: PositiveInt,
  digest,
  expiresAt: instant,
  options: Schema.Array(option).check(
    Schema.isBetweenLength(1, 3),
    Schema.makeFilter((items) => new Set(items.map((item) => item.optionId)).size === items.length),
  ),
  consequences: text(1024),
  status: BotDecisionStatus,
};
// A card can name the target without returning the provider session or the frozen routing data.
export const BotDecisionCard = Schema.Struct({
  source: Schema.optionalKey(Schema.Literals(["nativeHuman", "verifiedDm"])),
  deliveryStatus: Schema.optionalKey(BotDeliveryStatus),
  ...decision,
  ref: BotRef,
  target: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("action"), actionId: BotActionId, version: PositiveInt }),
    Schema.Struct(runtimeTarget),
  ]),
  requester: text(128),
  operation: text(256),
  scope: text(256),
  destination: text(256),
});
export type BotDecisionCard = typeof BotDecisionCard.Type;
export const BotDecisionOffer = Schema.Struct({
  ...decision,
  target: BotDecisionTarget,
  ref: BotRef,
  botRevision: PositiveInt,
  policyRevision: NonNegativeInt,
  epoch: NonNegativeInt,
  audienceId: BotAudienceId,
  ...generations,
});
export type BotDecisionOffer = typeof BotDecisionOffer.Type;
export const DmApprovalGrant = Schema.Struct({
  grantor: BotPrincipalId,
  ref: BotRef,
  platform: token,
  installation: token,
  tenant: token,
  bindingId: BotBindingId,
  incarnation: token,
  sender: token,
  chat: token,
  topic: Schema.NullOr(token),
  grantRevision: PositiveInt,
  expiresAt: instant,
  actions: Schema.Array(Schema.Literals([...actionClass.literals, "runtime"])).check(
    Schema.isBetweenLength(1, 3),
    Schema.isUnique(),
  ),
  destinations: Schema.Array(token).check(Schema.isBetweenLength(1, 64), Schema.isUnique()),
});
export type DmApprovalGrant = typeof DmApprovalGrant.Type;
export const BotDecisionPrincipal = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("nativeHuman"),
    principalId: BotPrincipalId,
    sessionId: AuthSessionId.check(boundId),
    issuance: Schema.Literal("interactive"),
    scopes: Schema.Array(AuthEnvironmentScope).check(Schema.isMaxLength(32), Schema.isUnique()),
  }),
  Schema.Struct({
    kind: Schema.Literal("verifiedDm"),
    ...DmApprovalGrant.fields,
    messageId: token,
    eventId: token,
  }),
]);
export type BotDecisionPrincipal = typeof BotDecisionPrincipal.Type;

export const BotFact = Schema.Struct({
  factId: BotFactId,
  generation: PositiveInt,
  revision: PositiveInt,
  sourceRunId: Schema.optionalKey(RunId.check(boundId)),
  sourceRevision: Schema.optionalKey(PositiveInt),
  sourceKind: Schema.Literals(["private_auto", "manual"]),
  audienceId: BotAudienceId,
  projectId: Schema.optionalKey(projectId),
  sensitivity: Schema.Literals(["private", "sensitive"]),
  status: Schema.Literals(["active", "retired", "expired"]),
  expiresAt: Schema.optionalKey(instant),
  updatedAt: instant,
});
export type BotFact = typeof BotFact.Type;
export const BotFactDetail = Schema.Struct({ ...BotFact.fields, text: factText });
export type BotFactDetail = typeof BotFactDetail.Type;
export const BotReceipt = Schema.Struct({
  commandId,
  outcome: Schema.Literals(["accepted", "applied", "rejected", "uncertain"]),
  priorRevision: Schema.optionalKey(PositiveInt),
  resultingRevision: Schema.optionalKey(PositiveInt),
  invocationId: Schema.optionalKey(BotInvocationId),
  operationId: Schema.optionalKey(BotOperationId),
  directiveId: Schema.optionalKey(BotDirectiveId),
  decisionId: Schema.optionalKey(Schema.NullOr(BotDecisionId)),
  outstandingStops: Schema.optionalKey(NonNegativeInt),
  reason: Schema.optionalKey(BotReason),
});
export type BotReceipt = typeof BotReceipt.Type;
// The home keys a receipt by principal, method and command. Only the result crosses the wire.
const method = token.check(Schema.isPattern(/^bots\.(?:memory\.)?[a-zA-Z]+$/));
export const BotReceiptRecord = Schema.Struct({
  homeEnvironmentId: environmentId,
  principalId: BotPrincipalId,
  method,
  inputDigest: digest,
  result: BotReceipt,
});
export type BotReceiptRecord = typeof BotReceiptRecord.Type;

export const BotCounts = Schema.Struct({
  active: NonNegativeInt,
  queued: NonNegativeInt,
  pendingDecisions: NonNegativeInt,
  problems: NonNegativeInt,
});
export type BotCounts = typeof BotCounts.Type;
export const BotChange = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("counts"), sequence: NonNegativeInt, ...BotCounts.fields }),
  Schema.Struct({ kind: Schema.Literal("upsert"), sequence: NonNegativeInt, bot: BotSummary }),
  Schema.Struct({ kind: Schema.Literal("remove"), sequence: NonNegativeInt, botId: BotId }),
  Schema.Struct({
    kind: Schema.Literal("invalidate"),
    sequence: NonNegativeInt,
    botId: BotId,
    area: Schema.Literals(["profile", "owners", "activity", "inbox", "memory"]),
  }),
  Schema.Struct({ kind: Schema.Literal("reset"), sequence: NonNegativeInt }),
]);
export type BotChange = typeof BotChange.Type;

// RPC decoders normally strip excess properties. Enforce strict parsing through nested structs and unions.
function input<Fields extends Schema.Struct.Fields>(fields: Fields) {
  const schema = Schema.Struct(fields);
  return Schema.declareConstructor<typeof schema.Type, typeof schema.Encoded>()(
    [schema],
    ([codec]) => {
      const parse = SchemaParser.decodeUnknownEffect(codec);
      return (value, _ast, options) => parse(value, { ...options, onExcessProperty: "error" });
    },
    { toCodecJson: () => undefined },
  );
}
const initialSettings = Schema.Struct({
  ...settings,
  computer: Schema.optionalKey(computerChoice),
  memory: Schema.optionalKey(Schema.Struct(memoryPolicy)),
});
const patch = Schema.Struct({
  name: Schema.optionalKey(name),
  purpose: Schema.optionalKey(settings.purpose),
  instructions: Schema.optionalKey(message),
  defaultProjectId: Schema.optionalKey(Schema.NullOr(projectId)),
  allowedProjects: Schema.optionalKey(allowedProjects),
  role: Schema.optionalKey(BotRoleGrant),
  route: Schema.optionalKey(route),
  limits: Schema.optionalKey(limits),
  computer: Schema.optionalKey(computerChoice),
}).check(Schema.makeFilter((value) => Object.keys(value).length > 0));
const edit = { botId: BotId, expectedRevision: PositiveInt };
const command = { commandId, botId: BotId };
const existing = { ...command, invocationId: BotInvocationId };
export const BotCreateInput = input({ commandId, settings: initialSettings });
export type BotCreateInput = typeof BotCreateInput.Type;
export const BotUpdateInput = input({ commandId, ...edit, patch });
export type BotUpdateInput = typeof BotUpdateInput.Type;
export const BotPreviewInput = Schema.Union([
  input({ settings: initialSettings }),
  input({ ...edit, patch: Schema.optionalKey(patch) }),
]);
export type BotPreviewInput = typeof BotPreviewInput.Type;
export const BotPreview = Schema.Struct({
  previewDigest: digest,
  health: BotHealth,
  reasons: Schema.Array(BotReason).check(Schema.isMaxLength(16)),
});
export type BotPreview = typeof BotPreview.Type;
export const BotSetStateInput = Schema.Union([
  input({ commandId, ...edit, state: Schema.Literal("active"), previewDigest: digest }),
  input({ commandId, ...edit, state: Schema.Literals(["paused", "archived"]) }),
]);
export type BotSetStateInput = typeof BotSetStateInput.Type;
export const BotPauseAllInput = input({ commandId });
export type BotPauseAllInput = typeof BotPauseAllInput.Type;
export const BotSendInput = input({
  ...command,
  conversation: Schema.Union([Schema.Literal("new"), BotConversation]),
  text: message,
});
export type BotSendInput = typeof BotSendInput.Type;
export const BotResetConversationInput = input({ ...command, conversation: BotConversation });
export type BotResetConversationInput = typeof BotResetConversationInput.Type;
export const BotStopInput = input(existing);
export type BotStopInput = typeof BotStopInput.Type;
export const BotRetryInput = input(existing);
export type BotRetryInput = typeof BotRetryInput.Type;
export const BotLinkOwnerInput = input({
  commandId,
  ...edit,
  ...ownerTarget,
  constitutionRevision: NonNegativeInt,
  rights,
});
export type BotLinkOwnerInput = typeof BotLinkOwnerInput.Type;
export const BotUnlinkOwnerInput = input({ commandId, ...edit, ...link });
export type BotUnlinkOwnerInput = typeof BotUnlinkOwnerInput.Type;
export const BotDirectOwnerInput = input({ ...command, ...link, brief: text(1024) });
export type BotDirectOwnerInput = typeof BotDirectOwnerInput.Type;
export const BotDecideInput = input({
  commandId,
  decisionId: BotDecisionId,
  expectedRevision: PositiveInt,
  digest,
  optionId: BotOptionId,
});
export type BotDecideInput = typeof BotDecideInput.Type;

const cursor = Schema.optionalKey(token);
const page = <Item extends Schema.Top>(item: Item, limit = 25) =>
  Schema.Struct({
    sequence: NonNegativeInt,
    items: Schema.Array(item).check(Schema.isMaxLength(limit)),
    nextCursor: cursor,
  });
export const BotListInput = input({ cursor });
export type BotListInput = typeof BotListInput.Type;
export const BotSubscribeInput = input({
  afterSequence: NonNegativeInt.check(Schema.isLessThan(Number.MAX_SAFE_INTEGER)),
  view: Schema.optionalKey(Schema.Literals(["counts", "changes"])),
});
export type BotSubscribeInput = typeof BotSubscribeInput.Type;
export const BotGetInput = input({ botId: BotId });
export type BotGetInput = typeof BotGetInput.Type;
export const BotPageInput = input({ botId: BotId, cursor });
export type BotPageInput = typeof BotPageInput.Type;
export const BotGetInvocationInput = input({ botId: BotId, invocationId: BotInvocationId });
export type BotGetInvocationInput = typeof BotGetInvocationInput.Type;
export const BotGetActionInput = input({ botId: BotId, decisionId: BotDecisionId });
export type BotGetActionInput = typeof BotGetActionInput.Type;
export const BotReceiptInput = input({ commandId, method });
export type BotReceiptInput = typeof BotReceiptInput.Type;
export const BotProfile = Schema.Struct({
  ...BotDefinition.fields,
  audienceId: BotAudienceId,
  allowedActions: Schema.Array(method),
});
export type BotProfile = typeof BotProfile.Type;
export const BotDirectiveResult = Schema.Struct({
  directive: BotDirective,
  canReadResult: Schema.Boolean,
  result: Schema.optionalKey(message),
});
export const BotDirectiveReceipt = Schema.Struct({
  ...BotReceipt.fields,
  directiveId: BotDirectiveId,
  decisionId: Schema.NullOr(BotDecisionId),
});
export const BotUnlinkReceipt = Schema.Struct({
  ...BotReceipt.fields,
  outstandingStops: NonNegativeInt,
});
export const BotDirectory = page(BotSummary);
export type BotDirectory = typeof BotDirectory.Type;
export const BotOwners = page(BotOwnerLink);
export type BotOwners = typeof BotOwners.Type;
export const BotInvocations = page(BotInvocationSummary);
export type BotInvocations = typeof BotInvocations.Type;
export const BotInvocationDetail = Schema.Struct({
  ...BotInvocationSummary.fields,
  text: message,
  result: Schema.optionalKey(message),
});
export type BotInvocationDetail = typeof BotInvocationDetail.Type;
export const BotInbox = page(
  Schema.Struct({
    ref: BotRef,
    decisionId: BotDecisionId,
    revision: PositiveInt,
    status: BotDecisionStatus,
    expiresAt: instant,
  }),
);
export type BotInbox = typeof BotInbox.Type;
export const BotAudit = page(
  Schema.Struct({
    commandId,
    operation: token,
    source: Schema.Literals(["nativeHuman", "verifiedDm", "system", "agent"]),
    outcome: BotReceipt.fields.outcome,
    reason: Schema.optionalKey(BotReason),
    at: instant,
  }),
);
export type BotAudit = typeof BotAudit.Type;

const memory = { ...edit, generation: PositiveInt };
const memoryCommand = { commandId, ...memory };
const factCommand = { ...memoryCommand, factId: BotFactId, factRevision: PositiveInt };
export const BotMemoryListInput = input({
  ...memory,
  cursor,
  includeRetired: Schema.optionalKey(Schema.Boolean),
  sourceRunId: Schema.optionalKey(RunId.check(boundId)),
});
export type BotMemoryListInput = typeof BotMemoryListInput.Type;
export const BotMemoryGetInput = input({ ...memory, factId: BotFactId });
export type BotMemoryGetInput = typeof BotMemoryGetInput.Type;
export const BotFacts = Schema.Struct({
  ...page(BotFact, 20).fields,
  saveFailed: Schema.optionalKey(Schema.Boolean),
});
export type BotFacts = typeof BotFacts.Type;
export const BotMemorySaveInput = input({
  ...memoryCommand,
  text: factText,
  projectId: Schema.optionalKey(projectId),
});
export type BotMemorySaveInput = typeof BotMemorySaveInput.Type;
export const BotMemoryEditInput = input({ ...factCommand, text: factText });
export type BotMemoryEditInput = typeof BotMemoryEditInput.Type;
export const BotMemoryFactInput = input(factCommand);
export type BotMemoryFactInput = typeof BotMemoryFactInput.Type;
export const BotMemorySetPolicyInput = input({
  ...memoryCommand,
  recall: Schema.Boolean,
  learning,
});
export type BotMemorySetPolicyInput = typeof BotMemorySetPolicyInput.Type;
export const BotMemoryOperationInput = input(memoryCommand);
export type BotMemoryOperationInput = typeof BotMemoryOperationInput.Type;
export const BotMemoryClearInput = input({ ...memoryCommand, confirmationDigest: digest });
export type BotMemoryClearInput = typeof BotMemoryClearInput.Type;
export const BotMemoryPurgeInput = input({
  ...memoryCommand,
  confirmationDigest: digest,
  generations: Schema.Array(PositiveInt).check(Schema.isBetweenLength(1, 64), Schema.isUnique()),
  managedBackups: Schema.Boolean,
});
export type BotMemoryPurgeInput = typeof BotMemoryPurgeInput.Type;
export const BotMemoryConfirmInput = Schema.Union([
  BotMemoryOperationInput,
  input({ ...memoryCommand, archiveId: token }),
  input({
    ...memoryCommand,
    generations: Schema.Array(PositiveInt).check(Schema.isBetweenLength(1, 64), Schema.isUnique()),
    managedBackups: Schema.Boolean,
  }),
]);
export const BotMemoryConfirmation = Schema.Struct({
  confirmationDigest: digest,
  generations: Schema.Array(PositiveInt),
  backups: Schema.Array(token),
});
export const BotMemoryRestoreInput = input({
  ...memoryCommand,
  archiveId: token,
  confirmationDigest: digest,
});
export type BotMemoryRestoreInput = typeof BotMemoryRestoreInput.Type;

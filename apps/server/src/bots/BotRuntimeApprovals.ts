// oxlint-disable effecttsgo/node-builtin-import -- Each private provider process gets a fresh nonce.
import * as NodeCrypto from "node:crypto";

import {
  BotBindingId,
  ProviderApprovalOption,
  type BotDecisionId,
  type RunId,
  BotDecisionCard,
  BotDecisionOffer,
  BotOptionId,
  TurnId,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2TurnItemJson,
  type BotError,
  type BotRef,
  type ProviderSessionId,
  type RuntimeRequestId,
  type BotDecisionTarget,
  type ProviderApprovalDecision,
  type ThreadId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { Attempt, Grant } from "./BotRunAuthority.ts";
import { bounded } from "./BotDecisionDm.ts";
import { digest, failure } from "./botMemoryViews.ts";

type Target = Extract<BotDecisionTarget, { kind: "runtime" }>;
type Session = {
  grant: Grant;
  attempt: Attempt;
  operatorExpiry: number;
  validate: (turn: string, providerThread: string) => Effect.Effect<void, BotError>;
};
const operation = Schema.Struct({
  kind: Schema.Literal("file-read"),
  sensitivity: Schema.Literal("non-sensitive"),
  permission: Schema.Literal("once"),
  options: Schema.Array(ProviderApprovalOption),
  parametersDigest: Schema.NonEmptyString,
  destination: BotDecisionCard.fields.destination,
  requester: BotDecisionCard.fields.requester,
  scope: BotDecisionCard.fields.scope,
  consequences: BotDecisionCard.fields.consequences,
  policyRevision: BotDecisionOffer.fields.policyRevision,
  deadline: Schema.Int,
  bindingId: Schema.optionalKey(BotBindingId),
  dmPreviewAllowed: Schema.Boolean,
});
// A trusted adapter reads its pending operation by identity. No provider prose enters the card.
export type Inspect = (
  target: Target,
) => Effect.Effect<typeof operation.Type | undefined, BotError>;
const readOperation = Schema.decodeUnknownEffect(operation, { onExcessProperty: "error" });
const decodeRequest = Schema.decodeEffect(Schema.fromJsonString(OrchestrationV2RuntimeRequestJson));
const decodeItem = Schema.decodeEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const stale = failure("approval_stale");
export interface Dispatch {
  decisionId: BotDecisionId;
  runId: RunId;
  effectId: string;
  worker: string | null;
  attempt: number;
}
export const dispatch = Context.Reference<Dispatch | undefined>("deva/bots/approval-worker", {
  defaultValue: () => undefined,
});
export const processKey = Symbol("private-provider");
export const delivery = Context.Reference<
  | {
      nonce: string;
      requestId: RuntimeRequestId;
      decision: ProviderApprovalDecision;
      claim: Effect.Effect<void, BotError>;
    }
  | undefined
>("deva/bots/approval-delivery", { defaultValue: () => undefined });

export const make = Effect.fn("BotRuntimeApprovals.make")(function* (inspect?: Inspect) {
  const sql = yield* SqlClient.SqlClient;
  const sessions = new Map<ProviderSessionId, Session & { nonce: string }>();
  const attach = Effect.fn("BotRuntimeApprovals.attach")(function* (
    id: ProviderSessionId,
    session: Session,
  ) {
    const nonce = NodeCrypto.randomUUID();
    sessions.set(id, { ...session, nonce });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (sessions.get(id)?.nonce === nonce) sessions.delete(id);
      }),
    );
    return nonce;
  });

  const read = Effect.fn("BotRuntimeApprovals.read")(function* (
    ref: BotRef,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision?: ProviderApprovalDecision,
  ) {
    if (!inspect) return yield* stale;
    const status = decision ? "resolved" : "pending";
    const rows = yield* sql<{
      request: string;
      item: string;
      providerThread: string;
      principal: string;
      binding: string;
      lease: number;
      expires: number;
      owner: string;
      sessionId: ProviderSessionId;
      generation: number;
      invocation: string;
      run: string;
      attempt: string;
      fence: number;
    }>`SELECT q.payload_json AS request,m.payload_json AS item,t.provider_thread_id AS providerThread,
      i.principal_id AS principal,i.binding_json AS binding,i.lease_until AS lease,i.lease_owner AS owner,
      i.expires_at AS expires,s.provider_session_id AS sessionId,i.generation,i.invocation_id AS invocation,
      a.run_id AS run,a.attempt_id AS attempt,a.fence
      FROM orchestration_v2_projection_runtime_requests q
      JOIN orchestration_v2_projection_nodes n ON n.node_id=q.node_id AND n.thread_id=q.thread_id
        AND json_extract(n.payload_json,'$.runtimeRequestId')=q.runtime_request_id AND json_extract(n.payload_json,'$.providerTurnId')=q.provider_turn_id AND n.kind='approval_request'
        AND n.status=${decision ? (decision === "accept" ? "completed" : "cancelled") : "waiting"}
        AND n.node_id=json_extract(n.payload_json,'$.id') AND n.run_id=json_extract(n.payload_json,'$.runId')
        AND n.thread_id=json_extract(n.payload_json,'$.threadId')
      JOIN orchestration_v2_projection_turn_items m ON m.thread_id=q.thread_id
        AND json_extract(m.payload_json,'$.requestId')=q.runtime_request_id AND m.type IN ('approval_request','user_input_request')
      JOIN orchestration_v2_projection_provider_turns t ON t.provider_turn_id=q.provider_turn_id
        AND t.thread_id=q.thread_id AND t.provider_thread_id=json_extract(n.payload_json,'$.providerThreadId') AND t.status='running' AND t.node_id=n.root_node_id
      JOIN orchestration_v2_projection_provider_threads p ON p.thread_id=q.thread_id AND p.provider_thread_id=t.provider_thread_id
      JOIN orchestration_v2_projection_provider_session_bindings b ON b.thread_id=q.thread_id AND b.provider_session_id=p.provider_session_id
      JOIN orchestration_v2_projection_provider_sessions s ON s.provider_session_id=b.provider_session_id
        AND s.status IN ('ready','running','waiting')
      JOIN bot_private_attempts a ON a.run_id=n.run_id AND a.attempt_id=t.run_attempt_id AND a.terminal IS NULL
      JOIN bot_invocations i ON i.invocation_id=a.invocation_id AND i.fence=a.fence
        AND i.generation=json_extract(i.grant_json,'$.context.generation') AND i.run_id=a.run_id AND i.home_id=${ref.homeEnvironmentId} AND i.bot_id=${ref.botId}
      WHERE q.thread_id=${threadId} AND q.runtime_request_id=${requestId} AND q.status=${status}
        AND q.kind='file-read' AND q.node_id=json_extract(q.payload_json,'$.nodeId')
        AND q.provider_turn_id=json_extract(q.payload_json,'$.providerTurnId')`;
    const row = rows[0];
    if (!row || rows.length !== 1 || !row.lease || !row.owner) return yield* stale;
    const request = yield* decodeRequest(row.request);
    const item = yield* decodeItem(row.item);
    const session = sessions.get(row.sessionId);
    if (
      !session ||
      request.id !== requestId ||
      request.status !== status ||
      request.decision !== decision ||
      request.feedback !== undefined ||
      request.answers ||
      request.kind !== "file-read" ||
      !request.providerTurnId ||
      request.responseCapability.type !== "live" ||
      request.responseCapability.providerSessionId !== row.sessionId ||
      item.type !== "approval_request" ||
      item.requestKind !== request.kind ||
      item.requestId !== request.id ||
      item.threadId !== threadId ||
      item.nodeId !== request.nodeId ||
      item.providerTurnId !== request.providerTurnId ||
      item.providerThreadId !== row.providerThread ||
      item.runId !== row.run ||
      item.pushHooks ||
      item.fullAccessOverride ||
      item.status !==
        (decision ? (decision === "accept" ? "completed" : "cancelled") : "waiting") ||
      !item.options?.length
    )
      return yield* stale;
    const { grant, attempt, nonce } = session;
    const { context } = grant;
    if (
      grant.threadId !== threadId ||
      digest(context.ref) !== digest(ref) ||
      row.invocation !== context.invocationId ||
      row.generation !== context.generation ||
      row.run !== attempt.runId ||
      row.attempt !== attempt.attemptId ||
      row.fence !== attempt.fence
    )
      return yield* stale;
    yield* session.validate(request.providerTurnId, row.providerThread);
    const target: Target = {
      kind: "runtime",
      environmentId: context.target.environmentId,
      threadId,
      runId: attempt.runId,
      nodeId: request.nodeId,
      turnId: TurnId.make(request.providerTurnId),
      requestId,
      providerSessionId: row.sessionId,
    };
    const data = yield* readOperation(yield* inspect(target)).pipe(
      Effect.mapError(() => ({ _tag: "BotError", reason: "source_denied" }) as const),
    );
    if (digest(data.options) !== digest(item.options)) return yield* stale;
    const choices: Array<BotDecisionCard["options"][number]["decision"]> = [];
    for (const option of item.options) {
      const choice = option.decision;
      if (
        option.scope ||
        option.warning ||
        choice === "acceptAlways" ||
        choice === "acceptForSession" ||
        choices.includes(choice)
      )
        return yield* stale;
      choices.push(choice);
    }
    if (!choices.includes("accept") || !choices.includes("decline")) return yield* stale;
    const { status: _status, resolvedAt: _resolved, decision: _decision, ...identity } = request;
    const { status: _state, completedAt: _end, updatedAt: _update, ...description } = item;
    return {
      target,
      data,
      context,
      nonce,
      choices,
      deadline: Math.min(
        data.deadline,
        session.operatorExpiry,
        row.lease,
        row.expires,
        DateTime.toEpochMillis(context.expiresAt),
      ),
      evidence: digest([
        target,
        identity,
        description,
        nonce,
        grant,
        attempt,
        row.principal,
        row.binding,
        row.owner,
        data,
      ]),
    };
  }, Effect.mapError(bounded));
  return { attach, read };
});

export function options(choices: readonly BotDecisionCard["options"][number]["decision"][]) {
  return choices.map((decision) => ({
    decision,
    optionId: BotOptionId.make(NodeCrypto.randomUUID()),
    label: decision === "accept" ? "Allow once" : decision === "decline" ? "Decline" : "Cancel",
  }));
}

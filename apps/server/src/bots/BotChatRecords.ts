import {
  AuthSessionId,
  type BotInvocationId,
  type BotPrincipalId,
  type OrchestrationV2RunStatus,
  type RunId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { BotAdmission } from "./BotAdmission.ts";
import * as BotRunAuthority from "./BotRunAuthority.ts";
import { BotStore } from "./BotStore.ts";
import { bounded, digest } from "./botMemoryViews.ts";

export type Invocation = Effect.Success<ReturnType<BotAdmission["Service"]["read"]>>;
const decode = Schema.decodeEffect(BotRunAuthority.grantJson);

const make = Effect.fn("BotChatRecords.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* BotAdmission;
  const store = yield* BotStore;
  const home = store.home;

  // EventSink commits the command, grant and both projections in one local transaction.
  const inspect = Effect.fn("BotChatRecords.inspect")(function* (row: Invocation) {
    const { invocationId, commandId, threadId, messageId } = row;
    const receipts = yield* sql<{
      status: string;
      kind: string;
      id: string;
      command: string;
      type: string;
    }>`
      SELECT status, aggregate_kind AS kind, aggregate_id AS id, command_id AS command, command_type AS type
      FROM orchestration_command_receipts WHERE command_id IN (${commandId},${commandId + ":initial-message"})`;
    const [receipt] = receipts;
    if (
      receipts.length > 1 ||
      (receipt &&
        (receipt.kind !== "thread" ||
          receipt.id !== threadId ||
          receipt.command !== commandId ||
          !["thread.create", "message.dispatch"].includes(receipt.type)))
    )
      return { kind: "uncertain" } as const;
    const now = DateTime.formatIso(yield* DateTime.now);
    const [execution] = yield* sql<{
      runId: RunId;
      status: OrchestrationV2RunStatus;
      text: string;
      verified: number;
      capturing: number;
      live: number;
    }>`SELECT r.run_id AS runId,r.status,json_extract(m.payload_json,'$.text') AS text,
        EXISTS(SELECT 1 FROM orchestration_v2_effect_outbox e WHERE e.effect_id='effect:checkpoint.capture:'||r.run_id
          AND e.status IN ('pending','running')) AS capturing,
        EXISTS(SELECT 1 FROM bot_private_attempts x WHERE x.invocation_id=i.invocation_id
          AND x.terminal='completed' AND x.memory_used_json IS NOT NULL
          AND x.run_id=r.run_id AND x.fence=i.fence AND x.attempt_id=b.attempt_id
          AND NOT EXISTS(SELECT 1 FROM json_each(x.memory_used_json) fact WHERE NOT EXISTS(
            SELECT 1 FROM bot_fact_data f WHERE f.fact_id=json_extract(fact.value,'$.factId')
              AND f.revision=json_extract(fact.value,'$.revision') AND f.bot_id=i.bot_id AND f.home_id=i.home_id
              AND f.audience_id=json_extract(i.binding_json,'$.audienceId') AND f.sensitivity='private'
              AND f.generation=json_extract(i.grant_json,'$.context.memoryGeneration')
              AND (f.project_id IS NULL OR f.project_id=json_extract(i.binding_json,'$.target.projectId'))
              AND (f.expires_at IS NULL OR julianday(f.expires_at)>julianday(${now}))))) AS verified,
        COALESCE((SELECT x.terminal IS NULL FROM bot_private_attempts x WHERE x.invocation_id=i.invocation_id
          AND x.run_id=r.run_id AND x.fence=i.fence AND x.attempt_id=b.attempt_id),
          EXISTS(SELECT 1 FROM orchestration_v2_projection_provider_turns p WHERE p.thread_id=i.thread_id
            AND p.run_attempt_id=b.attempt_id AND p.status='running')) AS live
      FROM (SELECT v.*,c.thread_id FROM bot_invocations v JOIN bot_conversations c USING(home_id,bot_id,conversation_id,generation)
        WHERE v.home_id=${home} AND v.invocation_id=${invocationId} AND c.kind IN ('private','directive')) i
      JOIN bot_run_grants g ON g.home_id=i.home_id AND g.invocation_id=i.invocation_id AND g.grant_json=i.grant_json
      JOIN bot_run_origins b ON b.run_id=g.run_id AND b.command_id=i.command_id AND b.message_id=i.message_id
        AND b.thread_id=i.thread_id AND b.directive=${row.kind === "directive" ? 1 : 0}
      JOIN orchestration_v2_projection_runs r ON r.run_id=b.run_id AND r.thread_id=b.thread_id
        AND json_extract(r.payload_json,'$.userMessageId')=b.message_id
        AND json_extract(r.payload_json,'$.activeAttemptId')=b.attempt_id
      JOIN orchestration_v2_projection_messages m ON m.message_id=b.message_id AND m.role='user'
        AND m.thread_id=b.thread_id AND m.run_id=r.run_id
      LEFT JOIN bot_directives d ON d.invocation_id=i.invocation_id
      WHERE (b.directive=0 AND json_extract(m.payload_json,'$.createdBy')='user'
        AND json_extract(m.payload_json,'$.creationSource')=json_extract(i.binding_json,'$.source')
        AND json_extract(m.payload_json,'$.envelope.origin')='human'
        AND json_extract(m.payload_json,'$.envelope.channel')=json_extract(i.binding_json,'$.source')
        AND json_extract(m.payload_json,'$.envelope.mergeOverride') IS NULL)
        OR (b.directive=1 AND d.invocation_id IS NOT NULL AND json_extract(m.payload_json,'$.creationSource')='server'
          AND ((d.source_thread_id IS NULL AND json_extract(m.payload_json,'$.createdBy')='system'
            AND json_extract(m.payload_json,'$.envelope.origin')='system_event'
            AND json_extract(m.payload_json,'$.envelope.eventType')='bot.directive'
            AND json_extract(m.payload_json,'$.envelope.sourceId')=i.invocation_id)
          OR (json_extract(m.payload_json,'$.createdBy')='agent'
            AND json_extract(m.payload_json,'$.envelope.origin')='inter_thread'
            AND json_extract(m.payload_json,'$.envelope.senderThreadId')=d.source_thread_id
            AND json_extract(m.payload_json,'$.envelope.relation')='peer')))`;
    if (
      execution &&
      receipt?.status === "accepted" &&
      (!row.runId || execution.runId === row.runId) &&
      (row.kind === "directive"
        ? receipt.type === "message.dispatch" &&
          !!row.grant &&
          (yield* decode(row.grant)).ownerLink?.messageDigest === digest(execution.text)
        : !row.input || row.input === execution.text)
    )
      return { kind: "exact", ...execution } as const;
    if (
      execution ||
      row.runId ||
      (receipt && receipt.status !== "rejected") ||
      (yield* sql`SELECT 1 FROM bot_run_origins WHERE command_id=${commandId} OR message_id=${messageId}
          UNION ALL SELECT 1 FROM bot_run_grants WHERE home_id=${home} AND invocation_id=${invocationId}
          UNION ALL SELECT 1 FROM orchestration_v2_projection_messages WHERE message_id=${messageId}
          UNION ALL SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${threadId}
            AND json_extract(payload_json,'$.userMessageId')=${messageId} LIMIT 1`).length
    )
      return { kind: "uncertain" } as const;
    return { kind: "absent", rejected: !!receipt } as const;
  }, Effect.mapError(bounded));

  const invocation = Effect.fn("BotChatRecords.invocation")(function* (
    principal: BotPrincipalId,
    id: BotInvocationId,
  ) {
    const row = yield* admission.read(id);
    if (
      row.principalId !== principal ||
      !row.grant ||
      !row.leaseOwner ||
      row.kind !== "private" ||
      row.closed
    )
      return;
    const { context } = yield* decode(row.grant);
    const { definition, data } = yield* admission.validate(row);
    if (!data.grantRevision || context.fence !== row.fence) return;
    return {
      context,
      storeId: definition.resources.memory.storeId,
      grantRevision: data.grantRevision,
    };
  }, Effect.mapError(bounded));

  const turn = Effect.fn("BotChatRecords.turn")(function* (runId: RunId, ordinal: number) {
    if (ordinal !== 0) return;
    const [id] = yield* sql<{
      invocationId: BotInvocationId;
    }>`SELECT invocation_id AS invocationId FROM bot_invocations
      WHERE home_id=${home} AND run_id=${runId} AND status='succeeded' AND retry_of IS NULL`;
    if (!id) return;
    const row = yield* admission.read(id.invocationId);
    if (row.kind !== "private") return;
    const result = yield* inspect(row);
    if (result.kind !== "exact" || !result.verified || result.status !== "completed" || row.closed)
      return;
    const { definition, data } = yield* admission.validate(row);
    const { text } = result;
    if (!data.grantRevision || !text || (data.source !== "web" && data.source !== "mobile")) return;
    const send = {
      botId: row.botId,
      commandId: row.sourceKey,
      conversation: { conversationId: row.conversationId, generation: row.generation },
      text,
    };
    const receipt = yield* store.receipt({
      principalId: row.principalId,
      method: "bots.send",
      commandId: row.sourceKey,
    });
    if (
      receipt?.result.invocationId !== id.invocationId ||
      (receipt.inputDigest !== digest({ source: data.source, input: send }) &&
        receipt.inputDigest !==
          digest({ source: data.source, input: { ...send, conversation: "new" } }))
    )
      return;
    return {
      evidence: {
        runId,
        runRevision: 1,
        messageId: row.messageId,
        messageRevision: 1,
        ordinal,
        start: 0,
        end: text.length,
      },
      sessionId: AuthSessionId.make(row.principalId),
      send,
      audienceId: data.audienceId,
      projectId: data.target.projectId,
      origin: data.source,
      status: row.status,
      author: "nativeHuman",
      provenance: "direct_private",
      sensitivity: "private",
      revision: row.revision,
      epoch: row.epoch,
      generation: definition.resources.memory.generation,
      policyRevision: definition.resources.memory.revision,
      grantRevision: data.grantRevision,
    };
  }, Effect.mapError(bounded));
  const answer = Effect.fn("BotChatRecords.answer")(function* (row: Invocation) {
    const [item] = yield* sql<{ text: string | null }>`
      SELECT COALESCE(json_extract(m.payload_json,'$.text'),json_extract(t.payload_json,'$.text')) AS text
      FROM orchestration_v2_projection_turn_items t
      JOIN orchestration_v2_projection_runs r ON r.run_id=t.run_id AND r.thread_id=t.thread_id
        AND json_extract(r.payload_json,'$.rootNodeId')=t.node_id
      LEFT JOIN orchestration_v2_projection_messages m ON m.message_id=json_extract(t.payload_json,'$.messageId')
        AND m.run_id=t.run_id AND m.thread_id=t.thread_id AND m.role='assistant' AND m.streaming=0
      WHERE t.run_id=${row.runId} AND t.thread_id=${row.threadId} AND t.type='assistant_message'
        AND t.status='completed' AND json_extract(t.payload_json,'$.streaming')=0
        AND json_extract(t.payload_json,'$.delivery') IS NULL
        AND COALESCE(json_extract(t.payload_json,'$.phase'),'final_answer')='final_answer'
      ORDER BY t.ordinal DESC LIMIT 1`;
    return item?.text;
  }, Effect.mapError(bounded));
  return { inspect, invocation, turn, answer };
});
export class BotChatRecords extends Context.Service<
  BotChatRecords,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotChatRecords") {}
export const layer = Layer.effect(BotChatRecords, make());

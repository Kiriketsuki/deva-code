import {
  BotInvocationDetail,
  type BotGetInvocationInput,
  CommandId,
  WS_METHODS,
  type BotId,
  type BotInvocationId,
  type BotSendInput,
  type BotStopInput,
  type BotResetConversationInput,
  type BotRetryInput,
  type BotSetStateInput,
  type BotUnlinkOwnerInput,
  type RunId,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { randomUuidV4 } from "@deva/provider-core/server/randomUuid";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import { forkParked } from "../serverActivation.ts";
import { BotExecutionPolicy } from "./BotPolicy.ts";
import { BotAdmission } from "./BotAdmission.ts";
import { ChatWakes } from "./BotChatHome.ts";
import { BotDecisions } from "./BotDecisions.ts";
import { BotChatRecords } from "./BotChatRecords.ts";
import { BotLearning } from "./BotLearning.ts";
import type { Grant } from "./BotRunAuthority.ts";
import { BotDirectives } from "./BotDirectives.ts";
import { render } from "./BotDirectiveGuard.ts";
import { BotService } from "./BotService.ts";
import { BotStore } from "./BotStore.ts";
import { bounded, digest, failure } from "./botMemoryViews.ts";

const decodeDetail = Schema.decodeEffect(BotInvocationDetail);
const isResult = Schema.is(BotInvocationDetail.fields.text);
type Channel = "web" | "mobile";

// Channel adapters can pass data only. They do not inherit the paired operator's provenance.
export function chatMessage(
  source: Channel | "channel",
  invocationId: BotInvocationId,
  text: string,
) {
  if (source === "channel")
    return {
      createdBy: "system",
      creationSource: "server",
      envelope: { origin: "system_event", eventType: "bot.channel", sourceId: invocationId },
      text: JSON.stringify({ text }).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e"),
    } as const;
  return {
    createdBy: "user",
    creationSource: source,
    envelope: { origin: "human", channel: source },
    text,
  } as const;
}

const make = Effect.fn("BotChatRuntime.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* BotAdmission;
  const store = yield* BotStore;
  const service = yield* BotService;
  const threads = yield* ThreadManagementService;
  const records = yield* BotChatRecords;
  const decisions = yield* BotDecisions;
  const directives = yield* BotDirectives;
  const learning = yield* BotLearning;
  const queue = yield* ChatWakes;
  const home = store.home;
  const target = (botId: BotId) => ({ homeEnvironmentId: home, botId });

  const submit = Effect.fn("BotChatRuntime.submit")(function* (grant: Grant, text: string) {
    const { context, commandId, threadId, messageId, limit } = grant;
    if (context.source === "directive") {
      const senderThreadId = limit.callerThreadId;
      const sender = senderThreadId
        ? ({
            createdBy: "agent",
            senderThreadId,
            envelope: { origin: "inter_thread", senderThreadId, relation: "peer" },
          } as const)
        : ({
            createdBy: "system",
            envelope: {
              origin: "system_event",
              eventType: "bot.directive",
              sourceId: context.invocationId,
            },
          } as const);
      const sent = yield* threads.sendToThread({
        commandId,
        threadId,
        messageId,
        projectId: context.target.projectId,
        ...sender,
        creationSource: "server",
        mode: "queue",
        freshContext: true,
        attachments: [],
        text: render(text),
      });
      if (
        sent.run.userMessageId !== messageId ||
        sent.message.id !== messageId ||
        sent.run.threadId !== threadId
      )
        return yield* failure("execution_uncertain");
      return sent.run.id;
    }
    if (
      (context.source !== "web" && context.source !== "mobile") ||
      text.trimStart().startsWith("/")
    )
      return yield* failure("source_denied");
    const { definition } = yield* store.get(context.ref.botId, context.revision);
    const { createdBy, creationSource, ...message } = chatMessage(
      context.source,
      context.invocationId,
      text,
    );
    const common = {
      commandId,
      threadId,
      projectId: context.target.projectId,
      modelSelection: definition.route.primary,
      createdBy,
      creationSource,
    };
    const initialMessage = { ...message, messageId, attachments: [] };
    const [existing] = yield* sql`SELECT 1 FROM bot_thread_origins WHERE thread_id=${threadId}`;
    if (existing) {
      const sent = yield* threads.sendToThread({ ...common, ...initialMessage, mode: "queue" });
      if (
        sent.run.userMessageId !== messageId ||
        sent.message.id !== messageId ||
        sent.run.threadId !== threadId
      )
        return yield* failure("execution_uncertain");
      return sent.run.id;
    }
    const launched = yield* ThreadMessageIntake.launchThread({
      ...common,
      ...limit,
      title: "Bot",
      generateTitle: false,
      workspaceStrategy: { type: "root" },
      constitution: { standingAuthority: "ask-first", threadRole: "none" },
      initialMessage,
    });
    const matches = launched.projection.runs.filter(
      (r) => r.userMessageId === messageId && r.threadId === threadId,
    );
    if (launched.threadId !== threadId || matches.length !== 1)
      return yield* failure("execution_uncertain");
    return matches[0]!.id;
  });

  const observe = Effect.fn("BotChatRuntime.observe")(
    function* (id: BotInvocationId, expected?: RunId) {
      const row = yield* admission.read(id);
      if (!row.leaseOwner || (row.kind !== "private" && row.kind !== "directive")) return;
      const result = yield* records.inspect(row);
      const now = yield* Clock.currentTimeMillis;
      if (
        result.kind === "absent" &&
        !expected &&
        !row.runId &&
        (row.status === "preparing" || row.status === "stopping")
      ) {
        // Revoking this fence in the same writer transaction rules out a late v2 commit.
        if (
          row.status === "stopping" ||
          result.rejected ||
          (row.leaseUntil !== null && row.leaseUntil <= now)
        ) {
          yield* admission.reconcile(row, {
            outcome: "not_started",
            retry: !result.rejected,
            retryAfterMs:
              1000 * 2 ** Math.min(row.fence, 3) + (yield* Random.nextIntBetween(0, 1000)),
          });
        }
        return;
      }
      if (result.kind !== "exact" || (expected && result.runId !== expected)) {
        yield* admission.reconcile(row, { outcome: "uncertain" });
        return;
      }
      const { status, runId } = result;
      if (status === "completed" && result.capturing) {
        yield* admission.reconcile(row, { outcome: "submitted", runId });
        return;
      }
      const terminal =
        status === "completed" ||
        status === "failed" ||
        status === "interrupted" ||
        status === "cancelled";
      if (status === "rolled_back" || (terminal && result.live)) {
        yield* admission.reconcile(row, { outcome: "uncertain" });
        return;
      }
      const revoked =
        row.closed ||
        row.status === "stopping" ||
        now >= row.expiresAt ||
        !(yield* Effect.isSuccess(admission.validateExecution(row)));
      if (terminal) {
        if (status === "completed" && !result.verified && !revoked) {
          yield* admission.reconcile(row, { outcome: "uncertain" });
          return;
        }
        const outcome = revoked
          ? "interrupted"
          : status === "completed"
            ? "succeeded"
            : status === "failed"
              ? "failed"
              : "interrupted";
        yield* admission.reconcile(row, { outcome, runId });
        if (outcome === "succeeded" && row.kind === "directive") {
          yield* directives.correlate(yield* admission.read(id));
        } else if (outcome === "succeeded" && !row.retryOf) {
          const turn = yield* records.turn(runId, 0).pipe(Effect.orElseSucceed(() => undefined));
          if (turn) yield* learning.completed(turn.evidence).pipe(Effect.ignore);
        }
        return;
      }
      if (revoked && row.status !== "stopping") yield* admission.stop(row);
      yield* admission.reconcile(row, {
        outcome:
          status === "running"
            ? "running"
            : status === "waiting"
              ? "waiting_for_human"
              : "submitted",
        runId,
      });
      if (revoked) return { threadId: row.threadId, runId, projectId: row.projectId };
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const recover = Effect.fn("BotChatRuntime.recover")(function* (
    id: BotInvocationId,
    expected?: RunId,
  ) {
    const interrupt = yield* observe(id, expected);
    if (!interrupt) return;
    yield* threads
      .interruptThread({
        ...interrupt,
        commandId: CommandId.make("bot-stop-" + id + "-" + interrupt.runId),
        followRestart: false,
      })
      .pipe(Effect.ignore);
    yield* observe(id, interrupt.runId);
  });

  const process = Effect.fn("BotChatRuntime.process")(function* (id: BotInvocationId) {
    const row = yield* admission.read(id);
    if (row.kind !== "private" && row.kind !== "directive") return;
    if (row.leaseOwner) return yield* recover(id);
    if (row.status !== "queued" && row.status !== "held") return;
    const grant = yield* admission.claim(
      id,
      row.kind === "directive" ? "owner-directive" : "private-chat",
    );
    const result = yield* admission.withClaim(grant.context, submit).pipe(Effect.result);
    yield* recover(id, result._tag === "Success" ? result.success : undefined);
  });
  const start = Effect.fn("BotChatRuntime.start")(function* () {
    if (!threads.botAuthority.enforces(yield* BotExecutionPolicy)) return;
    yield* admission.register();
    yield* decisions.register();
    yield* forkParked(
      Queue.take(queue).pipe(
        Effect.flatMap((id) => process(id).pipe(Effect.ignore)),
        Effect.forever,
      ),
    );
  });

  const send = Effect.fn("BotChatRuntime.send")(function* (
    session: AuthenticatedSession,
    source: Channel,
    input: BotSendInput,
  ) {
    if ((source !== "web" && source !== "mobile") || input.text.trimStart().startsWith("/"))
      return yield* failure("invalid_input");
    return yield* admission.admit(session, { source, input });
  });
  const getInvocation = Effect.fn("BotChatRuntime.getInvocation")(
    function* (session: AuthenticatedSession, input: BotGetInvocationInput) {
      const ref = target(input.botId);
      const { principalId } = yield* admission.policy.authorize(session, {
        method: WS_METHODS.botsGetInvocation,
        input,
        target: ref,
      });
      const row = yield* admission.read(input.invocationId);
      if (row.principalId !== principalId || row.botId !== input.botId || row.kind !== "private")
        return yield* failure("source_denied");
      const { data } = yield* admission.validate(row);
      if (data.source !== "web" && data.source !== "mobile") return yield* failure("source_denied");
      const match = yield* records.inspect(row);
      const text = match.kind === "exact" ? match.text : row.input;
      if (!text) return yield* failure("not_found");
      const result =
        match.kind === "exact" &&
        match.status === "completed" &&
        match.verified &&
        !match.live &&
        row.status === "succeeded" &&
        row.runId === match.runId
          ? yield* records.answer(row)
          : undefined;
      return yield* decodeDetail({
        ref,
        invocationId: row.invocationId,
        revision: row.revision,
        conversationId: row.conversationId,
        generation: row.generation,
        source: data.source,
        status: row.status,
        receivedAt: DateTime.formatIso(DateTime.makeUnsafe(row.receivedAt)),
        text,
        ...(row.reason ? { reason: row.reason } : {}),
        ...(match.kind === "exact"
          ? {
              execution: {
                environmentId: home,
                projectId: row.projectId,
                threadId: row.threadId,
                messageId: row.messageId,
                runId: match.runId,
              },
            }
          : {}),
        ...(result && isResult(result) ? { result } : {}),
      });
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const retry = Effect.fn("BotChatRuntime.retry")(function* (
    session: AuthenticatedSession,
    source: Channel,
    input: BotRetryInput,
  ) {
    if (source !== "web" && source !== "mobile") return yield* failure("invalid_input");
    const { principalId } = yield* admission.policy.authorize(session, {
      method: WS_METHODS.botsRetry,
      input,
      target: target(input.botId),
    });
    const row = yield* admission.read(input.invocationId);
    if (row.botId !== input.botId || row.principalId !== principalId || row.kind !== "private")
      return yield* failure("source_denied");
    const result = yield* records.inspect(row);
    if (
      result.kind !== "exact" ||
      result.live ||
      !["failed", "interrupted", "cancelled"].includes(result.status)
    )
      return yield* failure("revision_conflict");
    return yield* admission.admit(
      session,
      {
        source,
        input: {
          botId: input.botId,
          commandId: input.commandId,
          conversation: { conversationId: row.conversationId, generation: row.generation },
          text: result.text,
        },
      },
      input,
    );
  });

  const control = Effect.fn("BotChatRuntime.control")(function* (
    session: AuthenticatedSession,
    input: BotStopInput | BotResetConversationInput,
    source: Channel,
  ) {
    const { botId, commandId } = input;
    const method = "invocationId" in input ? WS_METHODS.botsStop : WS_METHODS.botsResetConversation;
    const result = yield* admission.policy.commit(
      session,
      { method, input, target: target(botId) },
      ({ principalId, scopes }) =>
        Effect.gen(function* () {
          const key = { principalId, method, commandId };
          const prior = yield* store.receipt(key);
          if (prior) {
            if (prior.inputDigest !== digest(input)) return yield* failure("command_conflict");
            return prior.result;
          }
          const head = yield* store.get(botId);
          if ("invocationId" in input) {
            const row = yield* admission.read(input.invocationId);
            if (row.botId !== botId || row.kind !== "private" || row.principalId !== principalId)
              return yield* failure("source_denied");
            if (row.leaseOwner) {
              const execution = yield* records.inspect(row);
              if (
                execution.kind === "exact" &&
                !execution.live &&
                ["completed", "cancelled", "failed", "interrupted"].includes(execution.status)
              )
                return yield* failure("revision_conflict");
            }
            yield* admission.stop(row);
          } else {
            const data = yield* admission.privateBinding(botId, principalId, scopes, source);
            const { conversationId, generation } = input.conversation;
            const chat = sql`home_id=${home} AND bot_id=${botId} AND conversation_id=${conversationId} AND generation=${generation}`;
            const closed =
              yield* sql`UPDATE bot_conversations SET closed=1 WHERE ${chat} AND closed=0 AND kind='private'
          AND project_id=${data.target.projectId} AND audience_id=${data.audienceId} RETURNING thread_id`;
            if (!closed.length) return yield* failure("revision_conflict");
            const active = yield* sql<{
              invocationId: BotInvocationId;
              fence: number;
            }>`SELECT invocation_id AS invocationId,fence
          FROM bot_invocations WHERE ${chat} AND (lease_owner IS NOT NULL OR status IN ('queued','held'))`;
            for (const ticket of active) yield* admission.stop(ticket);
            yield* sql`INSERT INTO bot_conversations(home_id,bot_id,conversation_id,generation,audience_id,thread_id,project_id,kind)
          VALUES(${home},${botId},${conversationId},${generation + 1},${data.audienceId},${yield* randomUuidV4},${data.target.projectId},'private')`;
          }
          const receipt = {
            commandId,
            outcome: "applied",
            ...("invocationId" in input ? { invocationId: input.invocationId } : {}),
          } as const;
          yield* store.record(botId, {
            homeEnvironmentId: home,
            principalId,
            method,
            inputDigest: digest(input),
            result: receipt,
          });
          yield* sql`INSERT INTO bot_audit(home_id,bot_id,revision,epoch,principal_id,method,command_id,at)
        VALUES(${home},${botId},${head.revision},${head.epoch},${principalId},${method},${commandId},${DateTime.formatIso(yield* DateTime.now)})`;
          return receipt;
        }),
    );
    if ("invocationId" in input) yield* recover(input.invocationId).pipe(Effect.ignore);
    else yield* interruptStopping(botId);
    return result;
  }, Effect.mapError(bounded));

  const interruptStopping = Effect.fn("BotChatRuntime.interruptStopping")(function* (
    botId: BotId,
    linkId?: BotUnlinkOwnerInput["linkId"],
  ) {
    const active = yield* sql<{
      id: BotInvocationId;
    }>`SELECT invocation_id AS id FROM bot_invocations
      WHERE home_id=${home} AND bot_id=${botId} AND lease_owner IS NOT NULL AND status='stopping'
      ${
        linkId
          ? sql`AND invocation_id IN (SELECT invocation_id FROM bot_directives WHERE home_id=${home}
          AND bot_id=${botId} AND link_id=${linkId})`
          : sql``
      }`;
    for (const { id } of active) yield* recover(id).pipe(Effect.ignore);
  }, Effect.mapError(bounded));
  const unlinkOwner = Effect.fn("BotChatRuntime.unlinkOwner")(function* (
    session: AuthenticatedSession,
    input: BotUnlinkOwnerInput,
  ) {
    const receipt = yield* service.unlinkOwner(session, input);
    yield* interruptStopping(input.botId, input.linkId);
    const [pending] = yield* sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM bot_directives d JOIN bot_invocations i USING(invocation_id)
      WHERE d.home_id=${home} AND d.bot_id=${input.botId} AND d.link_id=${input.linkId} AND i.status='stopping'`;
    return { ...receipt, outstandingStops: pending?.count ?? 0 };
  }, Effect.mapError(bounded));
  const pause = Effect.fn("BotChatRuntime.pause")(function* (
    session: AuthenticatedSession,
    input: BotSetStateInput,
  ) {
    if (input.state !== "paused") return yield* failure("invalid_input");
    const receipt = yield* service.setState(session, input);
    yield* interruptStopping(input.botId);
    return receipt;
  });
  const resume = Effect.fn("BotChatRuntime.resume")(function* (
    session: AuthenticatedSession,
    input: BotSetStateInput,
  ) {
    if (input.state !== "active") return yield* failure("invalid_input");
    return yield* service.setState(session, input);
  });
  return {
    start,
    process,
    recover,
    getInvocation,
    unlinkOwner,
    directOwner: directives.directOwner,
    getDirective: directives.get,
    send,
    retry,
    pause,
    resume,
    stop: (session: AuthenticatedSession, input: BotStopInput) => control(session, input, "web"),
    resetConversation: (
      session: AuthenticatedSession,
      source: Channel,
      input: BotResetConversationInput,
    ) => control(session, input, source),
  };
});
export class BotChatRuntime extends Context.Service<
  BotChatRuntime,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotChatRuntime") {}
export const layer = Layer.effect(BotChatRuntime, make());
export const layerStarted = Layer.effectDiscard(
  BotChatRuntime.use((runtime) => runtime.start()),
).pipe(Layer.provideMerge(layer));

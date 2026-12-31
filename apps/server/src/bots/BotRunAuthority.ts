import {
  BotExecutionContext,
  BotOwnerLink,
  type BotDecisionId,
  type BotError,
  type ProviderSessionId,
  isCompactionCommandMessage,
  ModelSelection,
  type MessageEnvelope,
  type CheckpointId,
  BotOrigin,
  CommandId,
  MessageId,
  ThreadId,
  NO_GOVERNANCE_AUTHORITY,
  ProviderInteractionMode,
  RuntimeMode,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type RunAttemptId,
  type RunId,
  type RuntimeRequestId,
  type ProjectId,
} from "@deva/contracts";
import { modelSelectionsEqual } from "@deva/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
  type DispatchModes,
} from "../orchestration-v2/DispatchModeLimit.ts";
import { digest } from "./botMemoryViews.ts";
import * as BotOwnerLinks from "./BotOwnerLinks.ts";
import { BotExecutionPolicy } from "./BotPolicy.ts";
import * as BotStore from "./BotStore.ts";

const ceiling = {
  ...NO_GOVERNANCE_AUTHORITY,
  standingAuthority: "ask-first",
  runtimeMode: "approval-required",
} as const;

const grantSchema = Schema.Struct({
  context: BotExecutionContext,
  ownerLink: Schema.optionalKey(
    Schema.Struct({
      linkId: BotOwnerLink.fields.linkId,
      linkRevision: BotOwnerLink.fields.revision,
      incarnation: BotOwnerLink.fields.incarnation,
      right: Schema.optionalKey(Schema.Literals(["direct", "status"])),
      messageDigest: Schema.optionalKey(Schema.String),
    }),
  ),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  limit: Schema.Struct({
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    callerThreadId: Schema.optionalKey(ThreadId),
  }),
});
export type Grant = typeof grantSchema.Type;
export const grantJson = Schema.fromJsonString(grantSchema);
const decodeSelection = Schema.decodeEffect(Schema.fromJsonString(ModelSelection));
const originJson = Schema.fromJsonString(BotOrigin);
const denied = { _tag: "BotError", reason: "source_denied" } as const;
const refuse = Effect.fail(denied);

export interface Approval {
  readonly commandId: CommandId;
  readonly decisionId: BotDecisionId;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly providerSessionId: ProviderSessionId;
  readonly decision: "accept" | "decline" | "cancel";
  readonly runId: RunId;
  readonly consume: (effectId: string) => Effect.Effect<void, BotError>;
}

export const approval = Context.Reference<Approval | undefined>("deva/bots/approval", {
  defaultValue: () => undefined,
});

export const admission = Context.Reference<Grant | undefined>("deva/bots/admission", {
  defaultValue: () => undefined,
});

export const withAdmission = Effect.fn("BotRunAuthority.withAdmission")(function* <A, E, R>(
  grant: Grant,
  effect: Effect.Effect<A, E, R>,
) {
  const inherited = yield* DispatchModeLimit;
  if (
    grant.limit.runtimeMode !== ceiling.runtimeMode ||
    (inherited &&
      (exceededDispatchModeLimit(inherited, grant.limit) ||
        (inherited.callerThreadId && inherited.callerThreadId !== grant.limit.callerThreadId)))
  )
    return yield* refuse;
  return yield* effect.pipe(
    Effect.provideService(admission, grant),
    Effect.provideService(DispatchModeLimit, grant.limit),
  );
});

export interface Attempt {
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly fence: number;
}

export const sessionAttempt = Context.Reference<
  (Attempt & { readonly threadId: ThreadId }) | undefined
>("deva/bots/BotRunAuthority/sessionAttempt", { defaultValue: () => undefined });

export const restricted = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql`
  SELECT 1 FROM bot_thread_origins WHERE thread_id = ${threadId}
  UNION ALL SELECT 1 FROM bot_run_origins b JOIN orchestration_v2_projection_runs r ON r.run_id=b.run_id
  WHERE b.thread_id = ${threadId} AND r.status IN ('starting','running','waiting','preparing')
  LIMIT 1
`.pipe(Effect.map((rows) => rows.length > 0));

type Target = DispatchModes & {
  readonly projectId: ProjectId;
  readonly modelSelection?: ModelSelection | undefined;
};

function validSource(
  grant: Grant,
  actor: string,
  source: string,
  message: {
    readonly envelope?: MessageEnvelope | undefined;
    readonly senderThreadId?: ThreadId | undefined;
  },
) {
  const { envelope, senderThreadId } = message;
  const origin = grant.context.source;
  if (origin === "web" || origin === "mobile")
    return (
      actor === "user" &&
      source === origin &&
      !senderThreadId &&
      (!envelope ||
        (envelope.origin === "human" && envelope.channel === origin && !envelope.mergeOverride))
    );
  if (source !== "server") return false;
  if (origin === "directive" && actor === "agent")
    return (
      envelope?.origin === "inter_thread" &&
      !!senderThreadId &&
      senderThreadId === grant.limit.callerThreadId &&
      senderThreadId === envelope.senderThreadId &&
      envelope.relation === "peer"
    );
  return (
    actor === "system" &&
    !senderThreadId &&
    envelope?.origin === "system_event" &&
    envelope.eventType === "bot." + origin &&
    envelope.sourceId === grant.context.invocationId
  );
}
type Run = {
  readonly id: RunId;
  readonly userMessageId: MessageId;
  readonly activeAttemptId: RunAttemptId | null;
};

export const make = Effect.fn("BotRunAuthority.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owners = yield* BotOwnerLinks.make();
  const policy = Option.getOrUndefined(yield* Effect.serviceOption(BotExecutionPolicy));
  const check = Effect.fn("BotRunAuthority.check")(function* (grant: Grant, target: Target) {
    const { context, threadId, limit } = grant;
    const { ref, revision, epoch, expiresAt } = context;
    if (
      !policy ||
      !target.runtimeMode ||
      !target.interactionMode ||
      !DateTime.isGreaterThan(expiresAt, yield* DateTime.now) ||
      context.target.environmentId !== ref.homeEnvironmentId ||
      context.target.projectId !== target.projectId ||
      limit.runtimeMode !== ceiling.runtimeMode ||
      exceededDispatchModeLimit(limit, target)
    )
      return yield* refuse;
    const store = yield* BotStore.make(ref.homeEnvironmentId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );
    const head = yield* store.get(ref.botId, revision);
    if (
      head.state !== "active" ||
      (target.modelSelection &&
        !modelSelectionsEqual(head.definition.route.primary, target.modelSelection)) ||
      head.epoch !== epoch ||
      head.activeRevision !== revision ||
      !head.definition.allowedProjects.includes(target.projectId) ||
      head.definition.resources.memory.generation !== context.memoryGeneration
    )
      return yield* refuse;
    let owner: BotOwnerLink | undefined;
    if (context.source === "directive") {
      if (!grant.ownerLink) return yield* refuse;
      owner = yield* owners.requireRight(
        head,
        { ...grant.ownerLink, botId: ref.botId },
        grant.ownerLink.right ?? "direct",
      );
      if (
        owner.incarnation !== grant.ownerLink.incarnation ||
        owner.ownerThreadId !== threadId ||
        owner.projectId !== target.projectId ||
        owner.policyDigest !== context.policyDigest
      )
        return yield* refuse;
    } else if (grant.ownerLink) return yield* refuse;
    if (!(yield* policy.permits(context, threadId, owner))) return yield* refuse;
  });

  const isRestricted = (id: ThreadId) => restricted(sql, id);
  const protectedRun = (id: RunId) =>
    sql`SELECT 1 FROM bot_run_origins WHERE run_id=${id}`.pipe(
      Effect.map((rows) => rows.length > 0),
    );
  const queued = (id: ThreadId) =>
    sql<{ runId: RunId }>`
    SELECT b.run_id AS runId FROM bot_run_origins b JOIN orchestration_v2_projection_runs r ON b.run_id=r.run_id
    WHERE b.thread_id=${id} AND r.status='queued'
  `.pipe(Effect.map((rows) => new Set(rows.map((row) => row.runId))));
  const ordinary = Effect.fn("BotRunAuthority.ordinary")(function* (
    id: ThreadId,
    runId?: RunId | null,
  ) {
    if ((yield* isRestricted(id)) || (runId && (yield* protectedRun(runId)))) return yield* refuse;
  });
  const answer = Effect.fn("BotRunAuthority.answer")(function* (
    id: ThreadId,
    requestId: RuntimeRequestId,
  ) {
    yield* ordinary(id);
    const rows = yield* sql`SELECT 1 FROM orchestration_v2_projection_runtime_requests q
      JOIN orchestration_v2_projection_nodes n ON q.node_id=n.node_id
      JOIN bot_run_origins b ON b.run_id=n.run_id WHERE q.runtime_request_id=${requestId}`;
    if (rows.length) return yield* refuse;
  });
  const preflight = Effect.fn("BotRunAuthority.preflight")(function* (
    threadId: ThreadId,
    commandId: CommandId,
    messageId: MessageId | undefined,
    target: Target,
    create: boolean,
  ) {
    const grant = yield* admission;
    if (!grant) {
      yield* ordinary(threadId);
      return false;
    }
    if (
      grant.commandId !== commandId ||
      grant.threadId !== threadId ||
      grant.messageId !== messageId
    )
      return yield* refuse;
    yield* check(grant, target);
    const [row] = yield* sql<{
      origin: string;
    }>`SELECT origin_json AS origin FROM bot_thread_origins WHERE thread_id=${threadId}`;
    const directive = grant.context.source === "directive";
    if (
      create
        ? directive || row
        : directive
          ? row
          : row?.origin !== (yield* Schema.encodeEffect(originJson)(grant.context))
    )
      return yield* refuse;
    return true;
  });

  const checkCheckpoint = Effect.fn("BotRunAuthority.checkCheckpoint")(function* (
    id: CheckpointId,
  ) {
    const rows = yield* sql`SELECT 1 FROM orchestration_v2_projection_checkpoints c
      JOIN bot_run_origins b ON b.run_id=c.run_id WHERE c.checkpoint_id=${id}`;
    if (rows.length) return yield* refuse;
  });
  const guard = Effect.fn("BotRunAuthority.guard")(function* (
    id: ThreadId,
    command: OrchestrationV2ServerCommand,
    target: Target | null,
  ) {
    const grant = yield* admission;
    if (
      grant &&
      grant.commandId !== command.commandId &&
      (command.type === "message.dispatch" || command.type === "thread.create")
    )
      return yield* refuse;
    if (grant && grant.commandId === command.commandId) {
      if (command.type === "thread.create") {
        const c = command.constitution;
        if (
          !command.initialMessage ||
          isCompactionCommandMessage({ role: "user", ...command.initialMessage }) ||
          !validSource(grant, command.createdBy, command.creationSource, command.initialMessage) ||
          command.hierarchyParentThreadId ||
          command.hierarchyRole ||
          command.launchedByThreadId ||
          command.importedNativeThread ||
          command.workflowRun ||
          command.delegatedFrom ||
          command.toolOverrides ||
          command.reviewPullRequest ||
          c?.customRoleId ||
          c?.mainMergeGrant ||
          (c?.threadRole && c.threadRole !== "none") ||
          (c?.standingAuthority && c.standingAuthority !== "ask-first") ||
          c?.pairedOwnerThreadId ||
          c?.ownerScope ||
          c?.stakeholders?.length ||
          command.initialMessage?.scheduledTaskId
        )
          return yield* refuse;
        return yield* preflight(
          id,
          command.commandId,
          command.initialMessage?.messageId,
          command,
          true,
        );
      }
      if (
        command.type !== "message.dispatch" ||
        !target ||
        isCompactionCommandMessage({ role: "user", ...command }) ||
        command.requiresIdleAfterRunId ||
        !validSource(grant, command.createdBy, command.creationSource, command) ||
        command.allowMergeOverride ||
        command.scheduledTaskId ||
        command.idleCompaction ||
        command.bypassCompactionPause ||
        command.dispatchMode.type !== "queue_after_active" ||
        command.restartContinuationOfRunId ||
        command.steerFollowUpOfRunId ||
        command.manualContinuationOfRunId ||
        command.usageLimitContinuationOfRunId ||
        command.delegatedCompletion ||
        (grant.context.source === "directive" &&
          (command.createdBy === "user" ||
            command.creationSource !== "server" ||
            !command.freshContext ||
            command.attachments.length ||
            command.linkedSender ||
            (grant.ownerLink?.messageDigest &&
              digest(command.text) !== grant.ownerLink.messageDigest) ||
            (grant.limit.callerThreadId
              ? command.createdBy !== "agent"
              : command.createdBy !== "system")))
      )
        return yield* refuse;
      return yield* preflight(
        id,
        command.commandId,
        command.messageId,
        { ...target, modelSelection: command.modelSelection ?? target.modelSelection },
        false,
      );
    }
    switch (command.type) {
      case "thread.visit":
      case "thread.stop":
      case "run.interrupt":
      case "queued-run.cancel":
      case "prepared-run.fail":
      case "provider-session.detach":
      case "thread.interrupt.unresponsive":
        return false;
      case "thread.fork":
      case "thread.merge_back":
        yield* ordinary(
          command.sourceThreadId,
          command.sourcePoint.type === "run" ? command.sourcePoint.runId : undefined,
        );
        if (command.sourcePoint.type === "checkpoint")
          yield* checkCheckpoint(command.sourcePoint.checkpointId);
        if (command.sourcePoint.type === "latest_stable") {
          const [row] = yield* sql<{
            runId: RunId;
          }>`SELECT run_id AS runId FROM orchestration_v2_projection_runs
            WHERE thread_id=${command.sourceThreadId} AND status='completed' AND json_extract(payload_json,'$.checkpointId') IS NOT NULL
            ORDER BY ordinal DESC LIMIT 1`;
          if (row && (yield* protectedRun(row.runId))) return yield* refuse;
        }
        break;
      case "checkpoint.rollback":
        yield* checkCheckpoint(command.checkpointId);
        break;
      case "thread.create":
        if (
          command.initialMessage?.envelope?.origin === "system_event" &&
          command.initialMessage.envelope.eventType.startsWith("bot.")
        )
          return yield* refuse;
        if (command.hierarchyParentThreadId) yield* ordinary(command.hierarchyParentThreadId);
        if (command.launchedByThreadId) yield* ordinary(command.launchedByThreadId);
        if (command.initialMessage?.senderThreadId)
          yield* ordinary(command.initialMessage.senderThreadId);
        break;
      case "runtime-request.respond": {
        const offer = yield* approval;
        if (!offer) {
          yield* answer(id, command.requestId);
          return false;
        }
        if (
          offer.threadId !== id ||
          offer.commandId !== command.commandId ||
          offer.requestId !== command.requestId ||
          offer.decision !== command.decision ||
          command.answers ||
          command.feedback !== undefined ||
          command.attachmentsByQuestionId ||
          command.modelSelection ||
          command.createdBy ||
          command.creationSource
        )
          return yield* refuse;
        return false;
      }
      case "message.dispatch":
        if (command.senderThreadId) yield* ordinary(command.senderThreadId);
        for (const run of [
          command.restartContinuationOfRunId,
          command.steerFollowUpOfRunId,
          command.manualContinuationOfRunId,
          command.usageLimitContinuationOfRunId,
          command.requiresIdleAfterRunId,
          command.delegatedCompletion?.parentRunId,
        ]) {
          if (run && (yield* protectedRun(run))) return yield* refuse;
        }
        if (
          command.envelope?.origin === "system_event" &&
          command.envelope.eventType.startsWith("bot.")
        )
          return yield* refuse;
        break;
    }
    if (
      "parentRunId" in command &&
      command.parentRunId &&
      (yield* protectedRun(command.parentRunId))
    )
      return yield* refuse;
    if (
      "beforeRunId" in command &&
      command.beforeRunId &&
      (yield* protectedRun(command.beforeRunId))
    )
      return yield* refuse;
    if (
      "targetRunId" in command &&
      command.targetRunId &&
      (yield* protectedRun(command.targetRunId))
    )
      return yield* refuse;
    if ("queuedRunId" in command && (yield* protectedRun(command.queuedRunId)))
      return yield* refuse;
    yield* ordinary(id, "runId" in command ? command.runId : undefined);
    return false;
  });

  const record = Effect.fn("BotRunAuthority.record")(function* (
    commandId: CommandId,
    id: ThreadId,
    events: readonly OrchestrationV2DomainEvent[],
    target: Target | null,
  ) {
    const grant = yield* admission;
    if (!grant || grant.commandId !== commandId) return;
    const runs = events.filter((event) => event.type === "run.created");
    const run = runs[0]?.payload;
    const created = events.find((event) => event.type === "thread.created");
    const thread = created?.payload ?? target;
    if (
      !thread ||
      !run ||
      runs.length !== 1 ||
      !run.activeAttemptId ||
      run.threadId !== id ||
      !events.some(
        (e) =>
          e.type === "run-attempt.created" &&
          e.payload.id === run.activeAttemptId &&
          e.payload.runId === run.id &&
          e.threadId === id,
      )
    )
      return yield* refuse;
    yield* preflight(
      id,
      commandId,
      run.userMessageId,
      { ...thread, modelSelection: run.modelSelection },
      !!created,
    );
    if (created) {
      const origin = yield* Schema.encodeEffect(originJson)(grant.context);
      yield* sql`INSERT INTO bot_thread_origins VALUES (${id},${origin})`;
    }
    const json = yield* Schema.encodeEffect(grantJson)(grant);
    yield* sql`INSERT INTO bot_run_origins VALUES (${run.id},${id},${commandId},${run.userMessageId},${run.activeAttemptId},${grant.context.source === "directive" ? 1 : 0})`;
    yield* sql`INSERT INTO bot_run_grants VALUES (${run.id},${grant.context.ref.homeEnvironmentId},${grant.context.invocationId},${json})`;
  });

  const restore = Effect.fn("BotRunAuthority.restore")(function* (
    id: ThreadId,
    run: Run,
    target: Target,
  ) {
    const [row] = yield* sql<{
      homeId: string;
      invocationId: string;
      runId: string;
      threadId: string;
      messageId: string;
      attemptId: string;
      commandId: string;
      directive: number;
      json: string | null;
    }>`
      SELECT g.home_id AS homeId,g.invocation_id AS invocationId,b.run_id AS runId,b.thread_id AS threadId,b.message_id AS messageId,b.attempt_id AS attemptId,b.command_id AS commandId,b.directive,g.grant_json AS json
      FROM bot_run_origins b LEFT JOIN bot_run_grants g ON b.run_id=g.run_id WHERE b.run_id=${run.id} OR b.message_id=${run.userMessageId}`;
    if (!row) {
      yield* ordinary(id);
      return undefined;
    }
    if (
      !row.json ||
      row.runId !== run.id ||
      row.threadId !== id ||
      row.messageId !== run.userMessageId ||
      row.attemptId !== run.activeAttemptId
    )
      return yield* refuse;
    const grant = yield* Schema.decodeEffect(grantJson)(row.json);
    if (
      grant.commandId !== row.commandId ||
      grant.context.invocationId !== row.invocationId ||
      grant.context.ref.homeEnvironmentId !== row.homeId ||
      (grant.context.source === "directive") !== Boolean(row.directive)
    )
      return yield* refuse;
    yield* withAdmission(grant, preflight(id, grant.commandId, run.userMessageId, target, false));
    return grant;
  });
  const checkAttempt = Effect.fn("BotRunAuthority.checkAttempt")(function* (
    id: ThreadId,
    attempt: Attempt,
    phase: "live" | "launch" = "live",
  ) {
    const [row] = yield* sql<{
      messageId: MessageId;
      projectId: ProjectId;
      runtimeMode: RuntimeMode;
      interactionMode: ProviderInteractionMode;
      selection: string;
    }>`
      SELECT b.message_id AS messageId,t.project_id AS projectId,
        t.runtime_mode AS runtimeMode,t.interaction_mode AS interactionMode,
        json_extract(r.payload_json,'$.modelSelection') AS selection
      FROM bot_run_origins b JOIN orchestration_v2_projection_runs r ON b.run_id=r.run_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id=b.thread_id
      WHERE b.thread_id=${id} AND r.thread_id=b.thread_id AND b.run_id=${attempt.runId}
      AND b.attempt_id=${attempt.attemptId}
      AND (r.status IN ('running','waiting') OR (${phase}='launch' AND r.status='starting'))
      AND r.provider_instance_id=json_extract(r.payload_json,'$.modelSelection.instanceId')
      AND json_extract(r.payload_json,'$.activeAttemptId')=b.attempt_id
      AND json_extract(r.payload_json,'$.userMessageId')=b.message_id
      AND t.deleted_at IS NULL AND t.archived_at IS NULL`;
    if (!row) return yield* refuse;
    const grant = yield* restore(
      id,
      { id: attempt.runId, activeAttemptId: attempt.attemptId, userMessageId: row.messageId },
      {
        ...row,
        modelSelection: yield* decodeSelection(row.selection),
      },
    );
    if (!grant || grant.context.fence !== attempt.fence) return yield* refuse;
    return grant;
  });
  const withAttempt = Effect.fn("BotRunAuthority.withAttempt")(function* <A, E, R>(
    threadId: ThreadId,
    attempt: Attempt,
    effect: Effect.Effect<A, E, R>,
    phase: "live" | "launch" = "live",
  ) {
    const grant = yield* checkAttempt(threadId, attempt, phase);
    return yield* withAdmission(
      grant,
      effect.pipe(Effect.provideService(sessionAttempt, { threadId, ...attempt })),
    );
  });
  // No generic MCP tool, including a legacy alias, is a Bot coordination method.
  const genericTools = Effect.fn("BotRunAuthority.genericTools")(function* (caller: {
    readonly threadId: ThreadId;
    readonly botAttempt?: Attempt;
  }) {
    if (caller.botAttempt) {
      yield* checkAttempt(caller.threadId, caller.botAttempt);
      return yield* refuse;
    }
    yield* ordinary(caller.threadId);
  });
  return {
    enforces: (expected: BotExecutionPolicy["Service"]) => !!policy && policy === expected,
    withAttempt,
    genericTools,
    checkAttempt,
    queued,
    guard,
    record,
    preflight,
    ordinary,
    restore,
    answer,
    isRestricted,
    protectedRun,
  };
});
export type Authority = Effect.Success<ReturnType<typeof make>>;

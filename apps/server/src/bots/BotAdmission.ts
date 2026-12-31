// oxlint-disable effecttsgo/node-builtin-import -- synchronous command digests and opaque identifiers
import * as NodeCrypto from "node:crypto";

import {
  AuthSessionId,
  AuthOrchestrationOperateScope,
  BotAudienceId,
  BotConversationId,
  BotInvocationId,
  BotLinkId,
  BotSendInput,
  BotDirectOwnerInput,
  BotWorkspace,
  CommandId,
  MessageId,
  ThreadId,
  WS_METHODS,
  type BotOwnerLink,
  type BotError,
  type BotRetryInput,
  type BotId,
  type BotReason,
  type BotReceipt,
  type BotPrincipalId,
  type BotExecutionContext,
  type BotInvocationStatus,
  type RunId,
  type AuthEnvironmentScope,
} from "@deva/contracts";
import { stableStringify } from "@deva/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { sessionIssuance } from "../auth/SessionStore.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as BotCapacity from "./BotCapacity.ts";
import * as BotPolicy from "./BotPolicy.ts";
import * as BotRunAuthority from "./BotRunAuthority.ts";
import * as BotStore from "./BotStore.ts";

const minute = 60_000;
const digest = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(stableStringify(value)).digest("hex");
const fail = (reason: BotReason) => Effect.fail({ _tag: "BotError", reason } as const);
const bounded = (e: BotError | { readonly _tag: "SqlError" | "SchemaError" }): BotError =>
  e._tag === "BotError" ? e : { _tag: "BotError", reason: "unavailable" };

type Request =
  | { source: "web" | "mobile" | "memory"; input: BotSendInput }
  | { source: "directive"; input: BotDirectOwnerInput };

const binding = Schema.Struct({
  source: Schema.Literals(["web", "mobile", "directive", "memory"]),
  link: Schema.optionalKey(Schema.Struct({ linkId: BotLinkId, linkRevision: Schema.Int })),
  audienceId: BotAudienceId,
  target: BotWorkspace,
  policyDigest: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  grantRevision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  computerGeneration: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  ownerThreadId: Schema.optionalKey(ThreadId),
  incarnation: Schema.optionalKey(Schema.String),
  right: Schema.optionalKey(Schema.Literals(["status", "direct"])),
});
type Binding = typeof binding.Type;
const bindingJson = Schema.fromJsonString(binding);
const isSend = Schema.is(BotSendInput);
const isDirective = Schema.is(BotDirectOwnerInput);
const encodeGrant = Schema.encodeEffect(BotRunAuthority.grantJson);
const decodeGrant = Schema.decodeEffect(BotRunAuthority.grantJson);
const encodeBinding = Schema.encodeEffect(bindingJson);
const decodeBinding = Schema.decodeEffect(bindingJson);
type Source = Pick<Binding, "source" | "link" | "right"> & {
  botId: BotId;
  principalId: BotPrincipalId;
};
interface Checks {
  readonly resolve: Parameters<typeof BotPolicy.make>[0]["resolve"];
  // Home database reads only. Check current operator, audience, resources and exact link incarnation.
  readonly binding: (
    source: Source,
    scopes: readonly AuthEnvironmentScope[],
  ) => Effect.Effect<Omit<Binding, "source" | "link"> | undefined, BotError>;
  // Signal a worker after commit. The scheduler recovers missed signals.
  readonly privateWorker?: boolean;
  readonly intake?: IntakeGate;
  readonly intakeDisabled?: Effect.Effect<boolean>;
  readonly directive?: (
    row: Row,
    data: Binding,
    owner?: BotOwnerLink,
  ) => Effect.Effect<
    { ownerLink: NonNullable<BotRunAuthority.Grant["ownerLink"]>; callerThreadId: ThreadId | null },
    BotError
  >;
  readonly wake: (id: BotInvocationId) => Effect.Effect<void>;
}

interface Row {
  invocationId: BotInvocationId;
  botId: BotId;
  principalId: BotPrincipalId;
  sourceKey: CommandId;
  retryOf: BotInvocationId | null;
  kind: string;
  projectId: BotWorkspace["projectId"];
  sequence: number;
  conversationId: BotConversationId;
  generation: number;
  threadId: ThreadId;
  commandId: CommandId;
  messageId: MessageId;
  revision: number;
  epoch: number;
  binding: string;
  status: BotInvocationStatus;
  reason: BotReason | null;
  receivedAt: number;
  dueAt: number;
  expiresAt: number;
  leaseUntil: number | null;
  leaseOwner: string | null;
  fence: number;
  grant: string | null;
  runId: RunId | null;
  closed: number;
  input: string | null;
}
type Ticket = Pick<Row, "invocationId" | "fence">;
type Evidence =
  | { outcome: "unknown" | "uncertain" }
  | { outcome: "not_started"; retry?: boolean; retryAfterMs?: number }
  | {
      outcome:
        | "submitted"
        | "running"
        | "waiting_for_human"
        | "succeeded"
        | "failed"
        | "interrupted";
      runId: RunId;
    };

export interface IntakeGate {
  readonly check: () => Effect.Effect<void, BotError>;
  readonly require: Effect.Effect<void, BotError>;
  readonly disable: () => Effect.Effect<void, BotError>;
}

export const makeIntakeGate = Effect.fn("BotAdmission.makeIntakeGate")(function* (
  intakeDisabled?: Effect.Effect<boolean>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { home } = yield* BotStore.BotStore;
  // Closing the gate precedes the writer lock. The transaction retires any work that won the race.
  let closed = false;
  let retired = false;
  const require = Effect.suspend(() => (closed ? fail("source_denied") : Effect.void));
  const disable = Effect.fn("BotAdmission.disable")(function* () {
    closed = true;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`UPDATE bot_usage SET state='refunded' WHERE state='reserved' AND invocation_id IN
        (SELECT invocation_id FROM bot_invocations WHERE home_id=${home} AND status IN ('queued','held'))`;
        yield* sql`UPDATE bot_invocations SET
        status=CASE WHEN lease_owner IS NULL THEN 'cancelled' ELSE 'stopping' END,
        reason=NULL,input=NULL,due_at=0 WHERE home_id=${home}
        AND (status IN ('queued','held') OR lease_owner IS NOT NULL)`;
        yield* sql`UPDATE bot_decision_offers SET status='cancelled'
        WHERE home_id=${home} AND status='pending'`;
        yield* sql`UPDATE bot_decision_offers SET delivery='failed'
        WHERE home_id=${home} AND delivery='ready'`;
        yield* sql`UPDATE bot_deliveries SET status='cancelled' WHERE status='ready' AND decision_id IN
        (SELECT decision_id FROM bot_decision_offers WHERE home_id=${home})`;
        yield* sql.afterCommit(
          Effect.sync(() => {
            retired = true;
          }),
        );
      }),
    );
  }, Effect.mapError(bounded));
  const disabled = intakeDisabled ?? Effect.succeed(false);
  const check = Effect.fn("BotAdmission.checkIntake")(function* () {
    if (retired || (!closed && !(yield* disabled))) return;
    yield* disable();
  });
  yield* check().pipe(Effect.ignore);
  return { check, require, disable } satisfies IntakeGate;
});

const make = Effect.fn("BotAdmission.make")(function* (checks: Checks) {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BotStore.BotStore;
  const home = store.home;
  const policy = yield* BotPolicy.make({ resolve: checks.resolve });
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const intake = checks.intake ?? (yield* makeIntakeGate(checks.intakeDisabled));
  const { check: checkIntake, require: requireIntake, disable } = intake;
  const read = Effect.fn("BotAdmission.read")(function* (id: BotInvocationId) {
    const [row] = yield* sql<Row>`
      SELECT i.invocation_id AS invocationId,i.bot_id AS botId,i.principal_id AS principalId,i.source_key AS sourceKey,i.retry_of AS retryOf,c.kind,i.sequence,
        i.conversation_id AS conversationId,i.generation,c.thread_id AS threadId,c.project_id AS projectId,c.closed,
        i.command_id AS commandId,i.message_id AS messageId,i.revision,i.epoch,i.binding_json AS binding,
        i.status,i.reason,i.received_at AS receivedAt,i.due_at AS dueAt,i.expires_at AS expiresAt,i.lease_until AS leaseUntil,
        i.lease_owner AS leaseOwner,i.fence,i.grant_json AS grant,i.run_id AS runId,i.input
      FROM bot_invocations i JOIN bot_conversations c USING(home_id,bot_id,conversation_id,generation)
      WHERE i.home_id=${home} AND i.invocation_id=${id}`;
    if (!row) return yield* fail("not_found");
    return row;
  }, Effect.mapError(bounded));

  const resolve = Effect.fn("BotAdmission.resolve")(function* (
    source: Source,
    scopes: readonly AuthEnvironmentScope[],
  ) {
    const current = yield* checks.binding(source, scopes);
    if (
      !current ||
      current.target.environmentId !== home ||
      (source.source === "directive") !== !!current.ownerThreadId
    )
      return yield* fail("source_denied");
    return yield* encodeBinding({
      ...current,
      source: source.source,
      ...(source.right ? { right: source.right } : {}),
      ...(source.link ? { link: source.link } : {}),
    });
  });

  const active = Effect.fn("BotAdmission.active")(function* (
    botId: BotId,
    data: Binding,
    expected?: Row,
  ) {
    const head = yield* store.get(botId);
    if (head.state !== "active" || !head.activeRevision || expected?.closed)
      return yield* fail("source_denied");
    if (expected && (head.activeRevision !== expected.revision || head.epoch !== expected.epoch))
      return yield* fail("revision_conflict");
    const { definition } = yield* store.get(botId, head.activeRevision);
    const { route, allowedProjects, resources } = definition;
    if (
      route.mode !== "off" ||
      route.candidates.length ||
      definition.triggers.length ||
      !allowedProjects.includes(data.target.projectId) ||
      resources.computer.kind === "unassigned" ||
      (resources.computer.kind === "host" && resources.computer.environmentId !== home) ||
      (resources.computer.kind === "personal" && !data.computerGeneration) ||
      (data.source === "directive" && !definition.role.rights.includes(data.right ?? "direct"))
    )
      return yield* fail("source_denied");
    return { definition, epoch: head.epoch };
  });

  const validate = Effect.fn("BotAdmission.validate")(function* (row: Row) {
    const session = yield* sessions
      .getById({ sessionId: AuthSessionId.make(row.principalId) })
      .pipe(Effect.mapError(() => ({ _tag: "BotError", reason: "unavailable" }) as const));
    if (
      Option.isNone(session) ||
      sessionIssuance(session.value.sessionId) !== "interactive" ||
      session.value.revokedAt !== null ||
      !session.value.scopes.includes(AuthOrchestrationOperateScope) ||
      !DateTime.isGreaterThan(session.value.expiresAt, yield* DateTime.now)
    )
      return yield* fail("source_denied");
    const data = yield* decodeBinding(row.binding);
    const { definition } = yield* active(row.botId, data, row);
    const key = { botId: row.botId, commandId: row.sourceKey, invocationId: row.invocationId };
    const target = data.link
      ? { ...key, ...data.link }
      : {
          ...key,
          conversation: {
            conversationId: row.conversationId,
            generation: row.generation,
          },
        };
    yield* policy.checkGrant(
      row.principalId,
      session.value.scopes,
      data.link ? WS_METHODS.botsDirectOwner : WS_METHODS.botsSend,
      target,
      definition.ref,
    );
    if (
      row.binding !==
      (yield* resolve(
        { ...data, botId: row.botId, principalId: row.principalId },
        session.value.scopes,
      ))
    )
      return yield* fail("source_denied");
    return { definition, data };
  }, Effect.mapError(bounded));

  const directive = Effect.fn("BotAdmission.directive")(function* (
    row: Row,
    data: Binding,
    owner?: BotOwnerLink,
  ) {
    if (data.source !== "directive") return;
    if (!checks.directive) return yield* fail("source_denied");
    const proof = yield* checks.directive(row, data, owner);
    if (proof.callerThreadId) {
      const [source] = yield* sql<{
        id: BotInvocationId;
      }>`SELECT source_invocation_id AS id FROM bot_directives WHERE invocation_id=${row.invocationId}`;
      if (!source) return yield* fail("source_denied");
      const prior = yield* read(source.id);
      if (
        prior.kind !== "private" ||
        prior.botId !== row.botId ||
        prior.threadId !== proof.callerThreadId ||
        prior.principalId !== row.principalId ||
        prior.status !== "succeeded" ||
        prior.epoch !== row.epoch ||
        prior.revision !== row.revision ||
        (yield* validate(prior)).data.audienceId !== data.audienceId
      )
        return yield* fail("source_denied");
    }
    return proof;
  }, Effect.mapError(bounded));

  const admit = Effect.fn("BotAdmission.admit")(function* (
    session: AuthenticatedSession,
    request: Request,
    retry?: BotRetryInput,
  ) {
    const { input, source } = request;
    if (
      source === "directive"
        ? !isDirective(input)
        : !isSend(input) || (source === "memory" && input.conversation !== "new")
    )
      return yield* fail("invalid_input");
    yield* checkIntake();
    const { botId, commandId } = input;
    const method = retry
      ? WS_METHODS.botsRetry
      : source === "directive"
        ? WS_METHODS.botsDirectOwner
        : WS_METHODS.botsSend;
    const target = { homeEnvironmentId: home, botId };
    const committed = yield* policy.commit(
      session,
      { method, input: retry ?? input, target },
      ({ principalId, scopes }) =>
        Effect.gen(function* () {
          const key = { principalId, method, commandId };
          const inputDigest = digest(retry ? { retry, source } : request);
          const prior = yield* store.receipt(key);
          if (prior) {
            if (prior.inputDigest !== inputDigest) return yield* fail("command_conflict");
            return { result: prior.result };
          }
          yield* requireIntake;
          if (retry) {
            const previous = yield* read(retry.invocationId);
            if (
              previous.botId !== botId ||
              previous.principalId !== principalId ||
              previous.kind !== "private" ||
              previous.closed ||
              previous.leaseOwner ||
              !["failed", "interrupted"].includes(previous.status) ||
              !previous.runId ||
              !("conversation" in input) ||
              input.conversation === "new" ||
              input.conversation.conversationId !== previous.conversationId ||
              input.conversation.generation !== previous.generation ||
              retry.commandId !== commandId ||
              retry.botId !== botId ||
              (source !== "web" && source !== "mobile") ||
              !(yield* sql`SELECT 1 FROM orchestration_v2_projection_messages
               WHERE thread_id=${previous.threadId} AND message_id=${previous.messageId}
                 AND run_id=${previous.runId} AND role='user' AND json_extract(payload_json,'$.text')=${input.text}`)
                .length ||
              (yield* sql`SELECT 1 FROM bot_invocations WHERE retry_of=${retry.invocationId}`)
                .length
            )
              return yield* fail("revision_conflict");
            yield* policy.authorize(session, { method: WS_METHODS.botsSend, input, target });
          }
          const encoded = yield* resolve(
            {
              botId,
              principalId,
              source,
              ...("linkId" in input
                ? {
                    link: { linkId: input.linkId, linkRevision: input.linkRevision },
                    right: input.brief === "status" ? ("status" as const) : ("direct" as const),
                  }
                : {}),
            },
            scopes,
          );
          const data = yield* decodeBinding(encoded);
          const { definition, epoch } = yield* active(botId, data);
          const { revision, limits, route } = definition;
          const now = yield* Clock.currentTimeMillis;
          const ref = "conversation" in input ? input.conversation : "new";
          const conversationId =
            ref === "new"
              ? BotConversationId.make(
                  data.ownerThreadId
                    ? digest([botId, data.link, data.ownerThreadId, data.audienceId])
                    : NodeCrypto.randomUUID(),
                )
              : ref.conversationId;
          const generation = ref === "new" ? 1 : ref.generation;
          const kind = source === "directive" || source === "memory" ? source : "private";
          const [counts] = yield* sql<{
            queued: number;
            chat: number;
            starts: number;
            recent: number;
            sender: number;
            burst: number;
          }>`
          SELECT COUNT(*) AS queued,COUNT(*) FILTER (WHERE conversation_id=${conversationId} AND generation=${generation}) AS chat,
          (SELECT COUNT(*) FROM bot_usage WHERE home_id=${home} AND bot_id=${botId}
            AND (state='reserved' OR (state='used' AND charged_at>${now - 1440 * minute}))) AS starts,
          (SELECT COUNT(*) FROM bot_invocations WHERE home_id=${home} AND bot_id=${botId} AND received_at>${now - minute}) AS recent,
          (SELECT COUNT(*) FROM bot_invocations WHERE home_id=${home} AND bot_id=${botId} AND principal_id=${principalId} AND received_at>${now - minute}) AS sender,
          (SELECT COUNT(*) FROM bot_invocations WHERE home_id=${home} AND bot_id=${botId} AND principal_id=${principalId} AND received_at>${now - 10_000}) AS burst
          FROM bot_invocations WHERE home_id=${home} AND bot_id=${botId} AND status IN ('queued','held')`;
          if (
            !counts ||
            counts.queued >= limits.queuedPerBot ||
            counts.chat >= limits.queuedPerConversation ||
            counts.starts >= limits.startsPerDay ||
            counts.recent >= 30 ||
            counts.sender >= 6 ||
            counts.burst >= 3
          )
            return yield* fail("rate_limited");
          if (ref === "new") {
            yield* sql`INSERT INTO bot_conversations
            (home_id,bot_id,conversation_id,generation,audience_id,thread_id,project_id,kind)
            VALUES (${home},${botId},${conversationId},${generation},${data.audienceId},
              ${data.ownerThreadId ?? NodeCrypto.randomUUID()},${data.target.projectId},${kind})
            ON CONFLICT(home_id,bot_id,conversation_id,generation) DO NOTHING`;
          }
          const [chat] = yield* sql<{
            sequence: number;
          }>`UPDATE bot_conversations SET sequence=sequence+1
          WHERE home_id=${home} AND bot_id=${botId} AND conversation_id=${conversationId} AND generation=${generation}
            AND audience_id=${data.audienceId} AND project_id=${data.target.projectId} AND kind=${kind} AND closed=0
            AND (${data.ownerThreadId ?? null} IS NULL OR thread_id=${data.ownerThreadId ?? null}) RETURNING sequence`;
          if (!chat) return yield* fail("source_denied");
          const invocationId = BotInvocationId.make(NodeCrypto.randomUUID());
          const result = {
            commandId,
            invocationId,
            outcome: "accepted",
          } as const satisfies BotReceipt;
          yield* store.record(botId, {
            homeEnvironmentId: home,
            principalId,
            method,
            inputDigest,
            result,
          });
          yield* sql`INSERT INTO bot_invocations
          (invocation_id,home_id,bot_id,conversation_id,generation,sequence,principal_id,method,source_key,
           revision,epoch,binding_json,command_id,message_id,input,status,received_at,due_at,expires_at,retry_of)
          VALUES (${invocationId},${home},${botId},${conversationId},${generation},${chat.sequence},
            ${principalId},${method},${commandId},${revision},${epoch},${encoded},
            ${NodeCrypto.randomUUID()},${NodeCrypto.randomUUID()},${"brief" in input ? input.brief : input.text},
            'queued',${now},${now},${now + 15 * minute},${retry?.invocationId ?? null})`;
          yield* sql`INSERT INTO bot_usage
          (invocation_id,home_id,bot_id,instance_id,model,state,charged_at) VALUES
          (${invocationId},${home},${botId},${route.primary.instanceId},${route.primary.model},'reserved',${now})`;
          yield* sql`INSERT INTO bot_audit(home_id,bot_id,revision,epoch,principal_id,method,command_id,at)
          VALUES (${home},${botId},${revision},${epoch},${principalId},${method},${commandId},${DateTime.formatIso(yield* DateTime.now)})`;
          return { result, wake: invocationId };
        }),
    );
    if (committed.wake) yield* checks.wake(committed.wake);
    return committed.result;
  }, Effect.mapError(bounded));

  const finish = Effect.fn("BotAdmission.finish")(function* (
    row: Row,
    state: BotInvocationStatus,
    reason: BotReason | null = null,
  ) {
    yield* sql`UPDATE bot_invocations SET status=${state},reason=${reason},input=NULL,
      lease_owner=NULL,lease_until=NULL WHERE invocation_id=${row.invocationId} AND fence=${row.fence}`;
    yield* sql`UPDATE bot_usage SET state='refunded'
      WHERE invocation_id=${row.invocationId} AND state='reserved'`;
  });

  const claim = Effect.fn("BotAdmission.claim")(function* (id: BotInvocationId, owner: string) {
    if (!owner.trim() || owner.length > 256) return yield* fail("invalid_input");
    yield* checkIntake();
    yield* requireIntake;
    const candidate = yield* read(id);
    if (candidate.status !== "queued" && candidate.status !== "held")
      return yield* fail("revision_conflict");
    const { definition } = yield* store.get(candidate.botId, candidate.revision);
    const { source, target } = yield* decodeBinding(candidate.binding);
    const hold = yield* BotCapacity.check(
      candidate.threadId,
      target.projectId,
      definition.route.primary,
      source === "directive" || source === "memory",
    );
    const result = yield* sql.withTransaction(
      Effect.gen(function* () {
        const row = yield* read(id);
        const now = yield* Clock.currentTimeMillis;
        if ((row.status !== "queued" && row.status !== "held") || row.fence !== candidate.fence)
          return yield* fail("revision_conflict");
        if (row.expiresAt <= now) {
          yield* finish(row, "expired");
          return { reason: "revision_conflict" } as const;
        }
        yield* requireIntake;
        const access = yield* Effect.result(validate(row));
        if (access._tag === "Failure") {
          if (
            access.failure.reason === "source_denied" ||
            access.failure.reason === "revision_conflict"
          )
            yield* finish(row, "cancelled", access.failure.reason);
          else if (row.kind === "directive")
            yield* sql`UPDATE bot_invocations SET status='held',reason=${access.failure.reason},due_at=MIN(expires_at,${now + minute}) WHERE invocation_id=${id}`;
          return { reason: access.failure.reason } as const;
        }
        const { data } = access.success;
        const blockers = yield* sql`SELECT 1 FROM bot_invocations
        WHERE home_id=${home} AND bot_id=${row.botId} AND (lease_owner IS NOT NULL OR
          (conversation_id=${row.conversationId} AND generation=${row.generation}
          AND status IN ('queued','held') AND ordinal < (SELECT ordinal FROM bot_invocations WHERE invocation_id=${id})))
        LIMIT 1`;
        const live =
          yield* sql`SELECT bot_id FROM bot_invocations WHERE home_id=${home} AND lease_owner IS NOT NULL LIMIT 2`;
        if (blockers.length || live.length >= 2) return { reason: "rate_limited" } as const;
        if (row.dueAt > now) return { reason: row.reason ?? "rate_limited" } as const;
        const proof = yield* Effect.result(directive(row, data));
        if (
          proof._tag === "Failure" &&
          ["source_denied", "revision_conflict"].includes(proof.failure.reason)
        ) {
          yield* finish(row, "cancelled", proof.failure.reason);
          return { reason: proof.failure.reason } as const;
        }
        if (hold || proof._tag === "Failure") {
          const reason = proof._tag === "Failure" ? proof.failure.reason : hold!;
          yield* sql`UPDATE bot_invocations SET status='held',reason=${reason},due_at=MIN(expires_at,${now + minute})
          WHERE invocation_id=${id}`;
          return { reason } as const;
        }
        const untilLimit = now + Math.min(10, definition.limits.activeMinutes) * minute;
        const expires = proof.success ? Math.min(row.expiresAt, untilLimit) : untilLimit;
        const grant: BotRunAuthority.Grant = {
          threadId: row.threadId,
          commandId: row.commandId,
          messageId: row.messageId,
          ...(proof.success ? { ownerLink: proof.success.ownerLink } : {}),
          limit: {
            runtimeMode: "approval-required",
            interactionMode: "plan",
            ...(proof.success?.callerThreadId
              ? { callerThreadId: proof.success.callerThreadId }
              : {}),
          },
          context: {
            kind: "bot",
            ref: definition.ref,
            invocationId: id,
            conversationId: row.conversationId,
            generation: row.generation,
            audienceId: data.audienceId,
            source: source === "memory" ? "agent" : source,
            revision: row.revision,
            epoch: row.epoch,
            policyDigest: data.policyDigest,
            target: data.target,
            memoryGeneration: definition.resources.memory.generation,
            ...(data.computerGeneration ? { computerGeneration: data.computerGeneration } : {}),
            fence: row.fence + 1,
            expiresAt: DateTime.makeUnsafe(expires),
          },
        };
        const json = yield* encodeGrant(grant);
        const until = Math.min(now + minute, expires);
        yield* sql`UPDATE bot_invocations SET status='preparing',reason=NULL,lease_owner=${owner},
        lease_until=${until},due_at=${until},expires_at=${expires},grant_json=${json},fence=fence+1
        WHERE invocation_id=${id} AND fence=${row.fence}`;
        return { grant } as const;
      }),
    );
    if (result.reason) return yield* fail(result.reason);
    return result.grant;
  }, Effect.mapError(bounded));

  const validateExecution = Effect.fn("BotAdmission.validateExecution")(function* (
    row: Row,
    owner?: BotOwnerLink,
  ) {
    yield* requireIntake;
    const { data } = yield* validate(row);
    if (row.kind !== "directive") return;
    const proof = yield* directive(row, data, owner);
    if (!proof || !row.grant) return yield* fail("source_denied");
    const grant = yield* decodeGrant(row.grant);
    if (
      !grant.ownerLink ||
      digest(proof.ownerLink) !== digest(grant.ownerLink) ||
      (proof.callerThreadId ?? undefined) !== grant.limit.callerThreadId
    )
      return yield* fail("source_denied");
  }, Effect.mapError(bounded));

  const permits = Effect.fn("BotAdmission.permits")(
    function* (context: BotExecutionContext, threadId: ThreadId, owner?: BotOwnerLink) {
      const grant = yield* BotRunAuthority.admission;
      if (!grant || grant.context !== context || grant.threadId !== threadId) return false;
      const row = yield* read(context.invocationId);
      const now = yield* Clock.currentTimeMillis;
      if (
        !row.leaseOwner ||
        !row.leaseUntil ||
        row.leaseUntil <= now ||
        row.expiresAt <= now ||
        !["preparing", "submitted", "running", "waiting_for_human"].includes(row.status) ||
        row.threadId !== threadId ||
        row.fence !== context.fence ||
        row.grant !== (yield* encodeGrant(grant))
      )
        return false;
      yield* validateExecution(row, owner);
      return true;
    },
    Effect.orElseSucceed(() => false),
  );

  const withClaim = Effect.fn("BotAdmission.withClaim")(function* <A, E, R>(
    ticket: Ticket,
    run: (grant: BotRunAuthority.Grant, input: string) => Effect.Effect<A, E, R>,
  ) {
    const row = yield* read(ticket.invocationId);
    if (row.status !== "preparing" || !row.input || !row.grant || row.fence !== ticket.fence)
      return yield* fail("source_denied");
    const grant = yield* decodeGrant(row.grant).pipe(Effect.mapError(bounded));
    const { definition, data } = yield* validate(row);
    const reason = yield* BotCapacity.check(
      row.threadId,
      data.target.projectId,
      definition.route.primary,
      data.source === "directive" || data.source === "memory",
    );
    if (reason) return yield* fail(reason);
    const input = row.input;
    return yield* BotRunAuthority.withAdmission(
      grant,
      Effect.gen(function* () {
        if (!(yield* permits(grant.context, grant.threadId))) return yield* fail("source_denied");
        return yield* run(grant, input);
      }),
    );
  });

  // Only the execution adapter can supply affirmative non-start or terminal evidence.
  const reconcile = Effect.fn("BotAdmission.reconcile")(
    function* (ticket: Ticket, evidence: Evidence) {
      const row = yield* read(ticket.invocationId);
      const id = row.invocationId;
      if (ticket.fence !== row.fence || !row.leaseOwner) return yield* fail("revision_conflict");
      const now = yield* Clock.currentTimeMillis;
      const associations = yield* sql<{
        runId: RunId;
        json: string;
        homeId: string;
        invocationId: string;
        threadId: ThreadId;
        messageId: MessageId;
        commandId: CommandId;
      }>`
      SELECT b.run_id AS runId,g.home_id AS homeId,g.invocation_id AS invocationId,g.grant_json AS json,b.thread_id AS threadId,
        b.message_id AS messageId,b.command_id AS commandId
      FROM bot_run_origins b LEFT JOIN bot_run_grants g USING(run_id)
      WHERE b.run_id=(SELECT run_id FROM bot_run_grants WHERE home_id=${home} AND invocation_id=${id})
        OR b.command_id=${row.commandId} OR b.message_id=${row.messageId}`;
      const [accepted] = associations;
      if (evidence.outcome === "not_started") {
        const receipts = yield* sql`SELECT 1 FROM orchestration_command_receipts
          WHERE command_id IN (${row.commandId},${row.commandId + ":initial-message"})
            AND (status!='rejected' OR aggregate_kind!='thread' OR aggregate_id!=${row.threadId}) LIMIT 1`;
        if (
          row.runId ||
          accepted ||
          receipts.length ||
          !["preparing", "uncertain", "stopping"].includes(row.status)
        )
          return yield* fail("execution_uncertain");
        if (evidence.retry && row.fence <= 3 && row.status !== "stopping" && row.expiresAt > now) {
          const access = yield* Effect.result(validate(row));
          if (access._tag === "Failure") {
            const { reason } = access.failure;
            if (reason === "source_denied" || reason === "revision_conflict")
              return yield* finish(row, "cancelled", reason);
            return yield* Effect.fail(access.failure);
          }
          yield* sql`UPDATE bot_invocations SET status='queued',reason=NULL,lease_owner=NULL,lease_until=NULL,
          grant_json=NULL,due_at=${now + (evidence.retryAfterMs ?? 0)},expires_at=MIN(expires_at,received_at+${15 * minute})
          WHERE invocation_id=${id} AND fence=${row.fence}`;
        } else yield* finish(row, row.expiresAt <= now ? "expired" : "cancelled");
        return;
      }
      const exact =
        associations.length === 1 &&
        accepted &&
        accepted.homeId === home &&
        accepted.invocationId === id &&
        accepted.json === row.grant &&
        accepted.threadId === row.threadId &&
        accepted.messageId === row.messageId &&
        accepted.commandId === row.commandId &&
        (!row.runId || row.runId === accepted.runId);
      if ("runId" in evidence && (!exact || accepted.runId !== evidence.runId))
        return yield* fail("revision_conflict");
      if (!exact || evidence.outcome === "uncertain") {
        yield* sql`UPDATE bot_invocations SET status=CASE WHEN status='stopping' THEN status ELSE 'uncertain' END,reason='execution_uncertain',due_at=${now + minute}
        WHERE invocation_id=${id} AND fence=${row.fence}`;
        return;
      }
      if ("runId" in evidence) {
        yield* sql`UPDATE bot_usage SET state='used',charged_at=${now}
        WHERE invocation_id=${id} AND state='reserved'`;
      }
      const state =
        evidence.outcome === "unknown"
          ? row.status === "running" || row.status === "waiting_for_human"
            ? row.status
            : "submitted"
          : evidence.outcome;
      yield* sql`UPDATE bot_invocations SET run_id=${accepted.runId},input=NULL
      WHERE invocation_id=${id} AND fence=${row.fence}`;
      if (state === "succeeded" || state === "failed" || state === "interrupted") {
        yield* finish(row, state);
        return;
      }
      const next = row.status === "stopping" || now >= row.expiresAt ? "stopping" : state;
      yield* sql`UPDATE bot_invocations SET status=${next},reason=NULL,lease_until=expires_at,
      due_at=${checks.privateWorker && row.kind !== "memory" ? Math.min(row.expiresAt, now + 5000) : next === "stopping" ? now + minute : row.expiresAt} WHERE invocation_id=${id} AND fence=${row.fence}`;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const stop = Effect.fn("BotAdmission.stop")(
    function* (ticket: Ticket) {
      const row = yield* read(ticket.invocationId);
      if (row.fence !== ticket.fence) return yield* fail("revision_conflict");
      if (row.leaseOwner) {
        yield* sql`UPDATE bot_invocations SET status='stopping',due_at=${yield* Clock.currentTimeMillis}
        WHERE invocation_id=${row.invocationId} AND fence=${row.fence}`;
      } else if (row.status === "queued" || row.status === "held") yield* finish(row, "cancelled");
      else return yield* fail("revision_conflict");
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const sweep = Effect.fn("BotAdmission.sweep")(function* () {
    yield* checkIntake();
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql<{ invocationId: BotInvocationId; fence: number }>`
      SELECT invocation_id AS invocationId,fence FROM bot_invocations
      WHERE home_id=${home} AND lease_owner IS NOT NULL AND due_at<=${now} LIMIT 2`;
    for (const ticket of rows) {
      if (checks.privateWorker && (yield* read(ticket.invocationId)).kind !== "memory") {
        yield* checks.wake(ticket.invocationId);
        continue;
      }
      yield* reconcile(ticket, { outcome: "unknown" }).pipe(
        Effect.catchIf(
          (error) => error.reason === "revision_conflict",
          () => Effect.void,
        ),
      );
      yield* checks.wake(ticket.invocationId);
    }
    if (!(yield* Effect.isSuccess(requireIntake))) return;
    const queued = yield* sql<{ invocationId: BotInvocationId; expiresAt: number }>`
      SELECT i.invocation_id AS invocationId,i.expires_at AS expiresAt FROM bot_invocations i
      WHERE i.home_id=${home} AND i.status IN ('queued','held') AND i.due_at<=${now}
      AND (i.expires_at<=${now} OR (
        NOT EXISTS (SELECT 1 FROM bot_invocations b WHERE b.home_id=i.home_id AND b.bot_id=i.bot_id
          AND b.lease_owner IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM bot_invocations b WHERE b.home_id=i.home_id AND b.bot_id=i.bot_id
          AND b.conversation_id=i.conversation_id AND b.generation=i.generation AND b.sequence<i.sequence
          AND b.status IN ('queued','held'))))
      ORDER BY i.due_at,i.ordinal LIMIT 32`;
    for (const row of queued) {
      if (row.expiresAt <= now) {
        yield* sql.withTransaction(
          Effect.gen(function* () {
            const current = yield* read(row.invocationId);
            if (
              !current.leaseOwner &&
              current.expiresAt <= now &&
              (current.status === "queued" || current.status === "held")
            )
              yield* finish(current, "expired");
          }),
        );
        continue;
      }
      yield* checks.wake(row.invocationId);
    }
  }, Effect.mapError(bounded));

  const register = Effect.fn("BotAdmission.register")(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("bot-admission", sweep());
  });
  const privateBinding = Effect.fn("BotAdmission.privateBinding")(function* (
    botId: BotId,
    principalId: BotPrincipalId,
    scopes: readonly AuthEnvironmentScope[],
    source: "web" | "mobile",
  ) {
    const data = yield* decodeBinding(yield* resolve({ botId, principalId, source }, scopes));
    yield* active(botId, data);
    return data;
  }, Effect.mapError(bounded));
  return {
    admit,
    disable,
    checkIntake,
    requireIntake,
    read,
    claim,
    permits,
    withClaim,
    reconcile,
    stop,
    register,
    policy,
    validate,
    validateExecution,
    privateBinding,
  };
});

export class BotAdmission extends Context.Service<
  BotAdmission,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotAdmission") {}

export const layer = (checks: Checks) =>
  Layer.effect(
    BotPolicy.BotExecutionPolicy,
    Effect.map(BotAdmission, ({ permits }) => ({ permits })),
  ).pipe(Layer.provideMerge(Layer.effect(BotAdmission, make(checks))));

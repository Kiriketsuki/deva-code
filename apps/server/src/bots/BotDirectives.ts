import {
  CommandId,
  BotLinkId,
  BotActionId,
  BotDirectiveId,
  BotInvocationId,
  BotDirectOwnerInput,
  BotInvocationDetail,
  BotDecisionCard,
  WS_METHODS,
  type BotDecisionId,
  type BotDirective,
  BotOwnerLink,
  type BotId,
} from "@deva/contracts";
import { randomUuidV4 } from "@deva/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { BotAdmission } from "./BotAdmission.ts";
import { BotChatRecords, type Invocation } from "./BotChatRecords.ts";
import { BotService } from "./BotService.ts";
import { BotStore } from "./BotStore.ts";
import { BotDecisions } from "./BotDecisions.ts";
import * as BotRunAuthority from "./BotRunAuthority.ts";
import * as BotDirectiveGuard from "./BotDirectiveGuard.ts";
import { bounded, digest, failure } from "./botMemoryViews.ts";

const validResult = Schema.is(BotInvocationDetail.fields.text);
const validReview = Schema.is(BotDecisionCard.fields.consequences);
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const validBrief = Schema.is(BotDirectOwnerInput);
const decodeRights = Schema.decodeEffect(Schema.fromJsonString(BotOwnerLink.fields.rights));
const make = Effect.fn("BotDirectives.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* BotAdmission;
  const records = yield* BotChatRecords;
  const service = yield* BotService;
  const store = yield* BotStore;
  const decisions = yield* BotDecisions;
  const guard = yield* BotDirectiveGuard.make();
  const authority = yield* BotRunAuthority.make();
  const home = store.home;
  const read = Effect.fn("BotDirectives.read")(function* (id: BotInvocationId) {
    const [d] = yield* sql<{
      directiveId: BotDirectiveId;
      sourceInvocationId: BotInvocationId;
      linkId: BotOwnerLink["linkId"];
      linkRevision: number;
      briefDigest: string;
      deadline: number;
      decisionId: BotDecisionId | null;
      resultRunId: string | null;
      resultDigest: string | null;
      rights: string;
      incarnation: string;
    }>`SELECT directive_id AS directiveId,source_invocation_id AS sourceInvocationId,link_id AS linkId,
       link_revision AS linkRevision,brief_digest AS briefDigest,deadline,decision_id AS decisionId,
       result_run_id AS resultRunId,result_digest AS resultDigest,result_rights AS rights,incarnation
     FROM bot_directives WHERE home_id=${home} AND invocation_id=${id}`;
    if (!d) return yield* failure("source_denied");
    return d;
  });
  const directOwner = Effect.fn("BotDirectives.directOwner")(function* (
    session: AuthenticatedSession,
    input: BotDirectOwnerInput,
  ) {
    if (!validBrief(input) || !validReview(input.brief)) return yield* failure("invalid_input");
    yield* admission.checkIntake();
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const { botId, linkId, linkRevision, brief } = input;
        const owner = yield* service.resolveOwner(session, input);
        yield* guard.modes(owner);
        const attempt = yield* BotRunAuthority.sessionAttempt;
        const inherited = yield* BotRunAuthority.admission;
        if (!!attempt !== !!inherited) return yield* failure("source_denied");
        const source = attempt
          ? yield* authority.checkAttempt(attempt.threadId, attempt)
          : undefined;
        if (
          source &&
          (source.context.ref.botId !== botId ||
            source.context.ref.homeEnvironmentId !== home ||
            source.context.source === "directive" ||
            source.threadId === owner.ownerThreadId ||
            source.context.invocationId !== inherited?.context.invocationId)
        )
          return yield* failure("source_denied");
        const receipt = yield* admission.admit(session, { source: "directive", input });
        if (!receipt.invocationId) return yield* failure("execution_uncertain");
        const id = receipt.invocationId;
        const row = yield* admission.read(id);
        // A native request has a command origin but no conversation or synthetic thread.
        const origin =
          source?.context.invocationId ??
          BotInvocationId.make(digest([home, botId, row.principalId, input.commandId]));
        if (source) {
          const prior = yield* admission.read(origin);
          const { data } = yield* admission.validate(row);
          if (
            prior.kind !== "private" ||
            prior.principalId !== row.principalId ||
            prior.threadId !== source.threadId ||
            data.audienceId !== source.context.audienceId ||
            prior.revision !== row.revision ||
            prior.epoch !== row.epoch
          )
            return yield* failure("source_denied");
        }
        const [previous] = yield* sql<{
          id: BotInvocationId;
        }>`SELECT invocation_id AS id FROM bot_directives
     WHERE home_id=${home} AND bot_id=${botId} AND link_id=${linkId} AND source_invocation_id=${origin}`;
        if (previous) {
          if (previous.id !== id) return yield* failure("command_conflict");
          const d = yield* read(id);
          return {
            ...receipt,
            invocationId: id,
            directiveId: d.directiveId,
            decisionId: d.decisionId,
          };
        }
        if ((yield* sql`SELECT 1 FROM bot_directives WHERE invocation_id=${id}`).length)
          return yield* failure("command_conflict");
        const directiveId = BotDirectiveId.make("directive:" + (yield* randomUuidV4));
        const deadline = Math.min(
          row.expiresAt,
          owner.expiresAt ? DateTime.toEpochMillis(owner.expiresAt) : row.expiresAt,
        );
        yield* sql`INSERT INTO bot_directives(directive_id,invocation_id,source_invocation_id,source_thread_id,causal_chain,
       home_id,bot_id,link_id,link_revision,incarnation,brief_digest,deadline,result_rights)
       VALUES(${directiveId},${id},${origin},${source?.threadId ?? null},json_array(${origin}),
         ${home},${botId},${linkId},${linkRevision},${owner.incarnation},${digest(brief)},${deadline},${yield* encode(owner.rights)})`;
        yield* sql`UPDATE bot_invocations SET expires_at=${deadline} WHERE invocation_id=${id}`;
        let decisionId: BotDecisionId | null = null;
        if (brief !== "status") {
          const card = yield* decisions.open(
            { homeEnvironmentId: home, botId },
            BotActionId.make(directiveId),
          );
          decisionId = card.decisionId;
          yield* sql`UPDATE bot_directives SET decision_id=${decisionId} WHERE invocation_id=${id}`;
          yield* sql`UPDATE bot_invocations SET status='held',reason='approval_stale',due_at=${deadline} WHERE invocation_id=${id}`;
        }
        return { ...receipt, invocationId: id, directiveId, decisionId };
      }),
    );
  }, Effect.mapError(bounded));

  const correlate = Effect.fn("BotDirectives.correlate")(function* (row: Invocation) {
    const d = yield* read(row.invocationId);
    if (!row.runId || row.status !== "succeeded") return yield* failure("execution_uncertain");
    const answer = (yield* decodeRights(d.rights)).includes("readResult")
      ? yield* records.answer(row)
      : null;
    yield* sql`UPDATE bot_directives SET result_run_id=${row.runId},result_digest=${answer && validResult(answer) ? digest(answer) : null}
     WHERE directive_id=${d.directiveId} AND result_run_id IS NULL`;
  }, Effect.mapError(bounded));

  const get = Effect.fn("BotDirectives.get")(
    function* (session: AuthenticatedSession, botId: BotId, id: BotInvocationId) {
      const row = yield* admission.read(id);
      const d = yield* read(id);
      const principal = yield* admission.policy.authorize(session, {
        method: WS_METHODS.botsGetInvocation,
        input: { botId, invocationId: id },
        target: { homeEnvironmentId: home, botId },
      });
      if (
        row.kind !== "directive" ||
        row.botId !== botId ||
        row.principalId !== principal.principalId
      )
        return yield* failure("source_denied");
      const { definition, data } = yield* admission.validate(row);
      const caller = yield* BotRunAuthority.admission;
      if (caller) {
        const attempt = yield* BotRunAuthority.sessionAttempt;
        if (
          !attempt ||
          caller.context.source === "directive" ||
          caller.context.ref.botId !== botId ||
          caller.context.audienceId !== data.audienceId
        )
          return yield* failure("source_denied");
        yield* authority.checkAttempt(attempt.threadId, attempt);
        const source = yield* admission.read(d.sourceInvocationId);
        if (
          source.kind !== "private" ||
          source.threadId !== caller.threadId ||
          source.closed ||
          source.conversationId !== caller.context.conversationId ||
          source.generation !== caller.context.generation
        )
          return yield* failure("source_denied");
      }
      const [link] = yield* guard.owners.read(home, botId, d.linkId);
      const rights = yield* decodeRights(d.rights);
      if (
        !link ||
        link.incarnation !== d.incarnation ||
        link.revision !== d.linkRevision ||
        link.state !== "active" ||
        link.epoch !== row.epoch ||
        link.policyDigest !== data.policyDigest ||
        link.ownerThreadId !== row.threadId ||
        (link.expiresAt && !DateTime.isGreaterThan(link.expiresAt, yield* DateTime.now))
      )
        return yield* failure("source_denied");
      const canRead =
        rights.includes("readResult") &&
        (yield* guard.owners.current({ definition, epoch: row.epoch }, link, "readResult"));
      if (
        !canRead &&
        !(
          rights.includes("status") &&
          link.rights.includes("status") &&
          definition.role.rights.includes("status")
        )
      )
        return yield* failure("source_denied");
      const directive: BotDirective = {
        directiveId: d.directiveId,
        invocationId: id,
        sourceInvocationId: d.sourceInvocationId,
        linkId: d.linkId,
        linkRevision: d.linkRevision,
        briefDigest: d.briefDigest,
        deadline: DateTime.makeUnsafe(d.deadline),
        commandId: row.commandId,
        messageId: row.messageId,
        status: row.status,
        ...(canRead && row.runId
          ? {
              execution: {
                environmentId: home,
                projectId: row.projectId,
                threadId: row.threadId,
                messageId: row.messageId,
                runId: row.runId,
              },
            }
          : {}),
      };
      if (
        canRead &&
        row.runId &&
        row.status === "succeeded" &&
        row.runId === d.resultRunId &&
        d.resultDigest
      ) {
        const match = yield* records.inspect(row);
        if (
          match.kind === "exact" &&
          match.verified &&
          !match.live &&
          match.status === "completed"
        ) {
          const text = yield* records.answer(row);
          if (text && validResult(text) && digest(text) === d.resultDigest)
            return { directive, canReadResult: canRead, result: text };
        }
      }
      return { directive, canReadResult: canRead };
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );
  return { directOwner, get, correlate };
});
export class BotDirectives extends Context.Service<
  BotDirectives,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotDirectives") {}
export const layer = Layer.effect(BotDirectives, make());

const commandId = CommandId,
  linkId = BotLinkId,
  linkRevision = Schema.Int,
  brief = BotDecisionCard.fields.consequences;
const actions = Schema.Union([
  Schema.Struct({ action: Schema.Literal("directOwner"), commandId, linkId, linkRevision, brief }),
  Schema.Struct({ action: Schema.Literal("getDirective"), invocationId: BotInvocationId }),
]);
const decodeAction = Schema.decodeUnknownEffect(actions, { onExcessProperty: "error" });
export const coordination = (
  service: BotDirectives["Service"],
  session: AuthenticatedSession,
  botId: BotId,
) =>
  Effect.fn("BotDirectives.coordinate")(function* (input: unknown) {
    const command = yield* decodeAction(input).pipe(
      Effect.mapError(() => ({ _tag: "BotError", reason: "invalid_input" }) as const),
    );
    if (command.action === "directOwner") {
      const { action: _action, ...fields } = command;
      const receipt = yield* service.directOwner(session, { ...fields, botId });
      return yield* encode({
        directiveId: receipt.directiveId,
        invocationId: receipt.invocationId,
      });
    }
    const { directive, result } = yield* service.get(session, botId, command.invocationId);
    return yield* encode({ directiveId: directive.directiveId, status: directive.status, result });
  }, Effect.mapError(bounded));

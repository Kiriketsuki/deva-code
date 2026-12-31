// oxlint-disable effecttsgo/node-builtin-import -- Generate single-use callback handles with platform-safe lengths.
import * as NodeCrypto from "node:crypto";

import {
  AuthSessionId,
  BotBindingId,
  BotDecisionPrincipal,
  BotPrincipalId,
  CommandId,
  DmApprovalGrant,
  WS_METHODS,
  type BotDecisionCard,
  type BotError,
  type BotRef,
  type BotDecisionId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { sessionIssuance } from "../auth/SessionStore.ts";
import { AuthSessionRepository } from "../persistence/AuthSessions.ts";
import * as BotPolicy from "./BotPolicy.ts";
import { BotStore } from "./BotStore.ts";
import { digest, failure } from "./botMemoryViews.ts";

const isPrincipal = Schema.is(BotDecisionPrincipal);
const token = Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(256));
const identity = Schema.Struct({
  platform: token,
  installation: token,
  tenant: token,
  bindingId: BotBindingId,
  incarnation: token,
  sender: token,
  chat: token,
  topic: Schema.NullOr(token),
  credentialRevision: Schema.Int.check(Schema.isGreaterThan(0)),
});
const tap = Schema.Struct({
  ...identity.fields,
  eventId: token,
  messageId: token,
  handle: token,
  kind: Schema.Literal("button"),
  conversation: Schema.Literal("private"),
  forwarded: Schema.Literal(false),
  verified: Schema.Literal(true),
});
const grantJson = Schema.fromJsonString(DmApprovalGrant);
const encode = Schema.encodeEffect(grantJson);
const decode = Schema.decodeEffect(grantJson);
const pickIdentity = Schema.decodeUnknownEffect(identity);
const decodeTap = Schema.decodeUnknownEffect(tap, { onExcessProperty: "error" });

export interface DmAdapter {
  // The home only returns a private pairing after the manager confirms the observed identity.
  confirmed: (
    ref: BotRef,
    binding: BotBindingId,
  ) => Effect.Effect<typeof identity.Type | undefined, BotError>;
  verify: (callback: unknown) => Effect.Effect<unknown, BotError>;
  post: (
    binding: typeof identity.Type,
    card: BotDecisionCard,
    handles: readonly string[],
  ) => Effect.Effect<string, BotError>;
  edit: (
    binding: typeof identity.Type,
    messageId: string,
    result: Pick<BotDecisionCard, "decisionId" | "source" | "status" | "deliveryStatus">,
  ) => Effect.Effect<void, BotError>;
}

export const bounded = (error: { readonly _tag: string }): BotError =>
  error._tag === "BotError" ? (error as BotError) : { _tag: "BotError", reason: "unavailable" };

export const make = Effect.fn("BotDecisionDm.make")(function* (
  resolve: Parameters<typeof BotPolicy.make>[0]["resolve"],
  adapter?: DmAdapter,
  runtimeEnabled = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BotStore;
  const { home } = store;
  const sessions = yield* AuthSessionRepository;
  const manager = yield* BotPolicy.make({ resolve });
  const operator = Effect.fn("BotDecisionDm.operator")(function* (principal: BotPrincipalId) {
    const sessionId = AuthSessionId.make(principal);
    const user = yield* sessions.getById({ sessionId });
    if (
      Option.isNone(user) ||
      sessionIssuance(sessionId) !== "interactive" ||
      user.value.revokedAt !== null ||
      !DateTime.isGreaterThan(user.value.expiresAt, yield* DateTime.now)
    )
      return yield* failure("source_denied");
    return user.value;
  }, Effect.mapError(bounded));

  const authorizeManager = Effect.fn("BotDecisionDm.authorizeManager")(function* (
    session: AuthenticatedSession,
    ref: BotRef,
  ) {
    if (ref.homeEnvironmentId !== home) return yield* failure("source_denied");
    const head = yield* store.get(ref.botId);
    const actor = yield* manager.authorize(session, {
      method: WS_METHODS.botsPreview,
      target: ref,
      input: { botId: ref.botId, expectedRevision: head.revision },
    });
    if (actor.kind !== "nativeHuman") return yield* failure("source_denied");
    return { head, grantor: actor.principalId };
  });
  const revoke = Effect.fn("BotDecisionDm.revoke")(
    function* (
      session: AuthenticatedSession,
      ref: BotRef,
      bindingId: BotBindingId,
      revision: number,
    ) {
      yield* authorizeManager(session, ref);
      const rows =
        yield* sql`UPDATE dm_approval_grants SET revoked=1 WHERE home_id=${home} AND bot_id=${ref.botId}
      AND binding_id=${bindingId} AND revision=${revision} AND revoked=0 RETURNING revision`;
      if (!rows.length) return yield* failure("revision_conflict");
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const grant = Effect.fn("BotDecisionDm.grant")(
    function* (
      session: AuthenticatedSession,
      ref: BotRef,
      input: Pick<
        DmApprovalGrant,
        "bindingId" | "grantRevision" | "actions" | "destinations" | "expiresAt"
      >,
    ) {
      const { head, grantor } = yield* authorizeManager(session, ref);
      const observed = adapter ? yield* adapter.confirmed(ref, input.bindingId) : undefined;
      if (
        !observed ||
        observed.bindingId !== input.bindingId ||
        head.state !== "active" ||
        (!runtimeEnabled && input.actions.includes("runtime")) ||
        !DateTime.isGreaterThan(input.expiresAt, yield* DateTime.now)
      )
        return yield* failure("source_denied");
      const { credentialRevision, ...binding } = yield* pickIdentity(observed);
      const value = {
        ...binding,
        ref,
        grantor,
        actions: input.actions,
        destinations: input.destinations,
        expiresAt: input.expiresAt,
        grantRevision: input.grantRevision,
      };
      const json = yield* encode(value);
      const [row] = yield* sql<{
        last: number;
      }>`SELECT COALESCE(MAX(revision),0) AS last FROM dm_approval_grants
      WHERE home_id=${home} AND bot_id=${ref.botId} AND binding_id=${binding.bindingId}`;
      if (!row || row.last + 1 !== input.grantRevision) return yield* failure("revision_conflict");
      yield* sql`UPDATE dm_approval_grants SET revoked=1 WHERE home_id=${home} AND bot_id=${ref.botId}
      AND binding_id=${binding.bindingId} AND revoked=0`;
      yield* sql`INSERT INTO dm_approval_grants(home_id,bot_id,binding_id,revision,grant_json,credential_revision)
      VALUES(${home},${ref.botId},${binding.bindingId},${input.grantRevision},${json},${credentialRevision})`;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const current = Effect.fn("BotDecisionDm.current")(function* (
    ref: BotRef,
    bindingId: BotBindingId,
  ) {
    const [row] = yield* sql<{
      json: string;
      revision: number;
      credentialRevision: number;
    }>`SELECT grant_json AS json,revision,
      credential_revision AS credentialRevision FROM dm_approval_grants WHERE home_id=${home} AND bot_id=${ref.botId}
      AND binding_id=${bindingId} AND revoked=0`;
    if (!adapter || !row) return yield* failure("source_denied");
    const delegation = yield* decode(row.json);
    const observed = yield* adapter.confirmed(ref, bindingId);
    const binding = yield* pickIdentity({
      ...delegation,
      credentialRevision: row.credentialRevision,
    });
    if (
      !observed ||
      digest(binding) !== digest(observed) ||
      digest(ref) !== digest(delegation.ref) ||
      delegation.grantRevision !== row.revision ||
      !DateTime.isGreaterThan(delegation.expiresAt, yield* DateTime.now)
    )
      return yield* failure("source_denied");
    const user = yield* operator(delegation.grantor);
    const head = yield* store.get(ref.botId);
    yield* manager.checkGrant(
      delegation.grantor,
      user.scopes,
      WS_METHODS.botsPreview,
      { botId: ref.botId, expectedRevision: head.revision },
      ref,
    );
    return { delegation, binding, user, stamp: digest([row.json, binding]) };
  }, Effect.mapError(bounded));

  const verifyDm = Effect.fn("BotDecisionDm.verifyDm")(function* (callback: unknown) {
    if (!adapter) return yield* failure("source_denied");
    const event = yield* decodeTap(yield* adapter.verify(callback)).pipe(
      Effect.mapError(() => ({ _tag: "BotError", reason: "source_denied" }) as const),
    );
    const [row] = yield* sql<{
      botId: BotRef["botId"];
      decisionId: BotDecisionId;
      expectedRevision: number;
      digest: string;
      optionId: BotDecisionCard["options"][number]["optionId"];
      stamp: string;
    }>`
      SELECT o.bot_id AS botId,o.decision_id AS decisionId,o.revision AS expectedRevision,o.digest,h.option_id AS optionId,h.grant_digest AS stamp
      FROM bot_dm_handles h JOIN bot_decision_offers o USING(decision_id,revision)
      WHERE o.home_id=${home} AND h.handle_digest=${digest(event.handle)} AND h.message_id=${event.messageId}
        AND o.binding_id=${event.bindingId}`;
    if (!row) return yield* failure("source_denied");
    const { delegation, binding, user, stamp } = yield* current(
      { homeEnvironmentId: home, botId: row.botId },
      event.bindingId,
    );
    if (
      row.stamp !==
        digest([
          stamp,
          row.decisionId,
          row.expectedRevision,
          row.digest,
          row.optionId,
          event.handle,
        ]) ||
      digest(yield* pickIdentity(event)) !== digest(binding)
    )
      return yield* failure("source_denied");
    const principal = {
      ...delegation,
      kind: "verifiedDm",
      eventId: event.eventId,
      messageId: event.messageId,
    } as const;
    if (!isPrincipal(principal)) return yield* failure("source_denied");
    const commandId = CommandId.make(
      digest([event.platform, event.installation, event.tenant, event.eventId]),
    );
    return {
      principal,
      scopes: user.scopes,
      input: {
        commandId,
        decisionId: row.decisionId,
        expectedRevision: row.expectedRevision,
        digest: row.digest,
        optionId: row.optionId,
      },
    };
  }, Effect.mapError(bounded));

  const prepare = Effect.fn("BotDecisionDm.prepare")(function* (
    card: BotDecisionCard,
    stamp: string,
  ) {
    return yield* Effect.forEach(card.options, ({ optionId }) =>
      Effect.gen(function* () {
        const handle = NodeCrypto.randomBytes(32).toString("base64url");
        yield* sql`INSERT INTO bot_dm_handles(handle_digest,decision_id,revision,option_id,grant_digest)
        VALUES(${digest(handle)},${card.decisionId},${card.revision},${optionId},${digest([stamp, card.decisionId, card.revision, card.digest, optionId, handle])})`;
        return handle;
      }),
    );
  });
  return { grant, revoke, current, verifyDm, operator, prepare };
});

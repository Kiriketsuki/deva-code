// oxlint-disable effecttsgo/node-builtin-import -- Opaque decision and option identifiers.
import * as NodeCrypto from "node:crypto";

import {
  BotAction,
  BotBindingId,
  BotDecisionCard,
  BotDecisionId,
  BotDecisionOffer,
  BotOptionId,
  BotPrincipalId,
  CommandId,
  WS_METHODS,
  type BotActionId,
  type BotDecisionPrincipal,
  type BotDecideInput,
  type BotError,
  type BotGetActionInput,
  type BotInbox,
  type BotListInput,
  type BotReceipt,
  type BotRef,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { Scheduler } from "../scheduling/Scheduler.ts";
import * as Dm from "./BotDecisionDm.ts";
import * as Delivery from "./BotDelivery.ts";
import type * as BotLearning from "./BotLearning.ts";
import * as BotPolicy from "./BotPolicy.ts";
import { BotStore } from "./BotStore.ts";
import { digest, failure } from "./botMemoryViews.ts";

const material = Schema.Struct({
  action: BotAction,
  policyRevision: BotDecisionOffer.fields.policyRevision,
  computerGeneration: BotDecisionOffer.fields.computerGeneration,
  deadline: Schema.Int,
  requester: BotDecisionCard.fields.requester,
  scope: BotDecisionCard.fields.scope,
  consequences: BotDecisionCard.fields.consequences,
  bindingId: Schema.optionalKey(BotBindingId),
  dmPreviewAllowed: Schema.Boolean,
});
type Source = Pick<Parameters<typeof BotLearning.layer>[0], "scope" | "resolve"> & {
  readonly decisions?: {
    // A home snapshot classifies the operation and supplies display-safe fields only.
    // The deadline includes every request, lease and resource grant.
    inspect: (
      ref: BotRef,
      id: BotActionId,
    ) => Effect.Effect<typeof material.Type | undefined, BotError>;
    dm?: Dm.DmAdapter;
    delivery?: Delivery.Adapter;
  };
};
const frozen = Schema.Struct({
  ...BotDecisionOffer.fields,
  target: BotAction,
  requester: material.fields.requester,
  scope: material.fields.scope,
  evidence: Schema.NonEmptyString,
  grantDigest: Schema.NullOr(Schema.NonEmptyString),
  dmPreviewAllowed: Schema.Boolean,
});
type Frozen = typeof frozen.Type;
const encodeAction = Schema.encodeEffect(Schema.fromJsonString(BotAction));
const encodeAudit = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encode = Schema.encodeEffect(Schema.fromJsonString(frozen));
const decode = Schema.decodeEffect(Schema.fromJsonString(frozen));
const readMaterial = Schema.decodeUnknownEffect(material, { onExcessProperty: "error" });
const method = WS_METHODS.botsDecide;
const stale = failure("approval_stale");
const denied = failure("source_denied");
const { bounded } = Dm;
const fingerprint = (value: Omit<Frozen, "digest">) =>
  digest({ ...value, expiresAt: DateTime.toEpochMillis(value.expiresAt) });
const makeCard = (
  offer: Frozen,
  status: BotDecisionCard["status"],
  source: BotDecisionCard["source"],
  deliveryStatus: BotDecisionCard["deliveryStatus"],
): BotDecisionCard => ({
  ref: offer.ref,
  decisionId: offer.decisionId,
  revision: offer.revision,
  digest: offer.digest,
  expiresAt: offer.expiresAt,
  status,
  options: offer.options,
  consequences: offer.consequences,
  target: { kind: "action", actionId: offer.target.actionId, version: offer.target.version },
  requester: offer.requester,
  scope: offer.scope,
  operation: offer.target.operation,
  destination: offer.target.destination,
  ...(source ? { source } : {}),
  ...(deliveryStatus ? { deliveryStatus } : {}),
});

const make = Effect.fn("BotDecisions.make")(function* (source: Source) {
  const store = yield* BotStore;
  const { home } = store;
  const sql = yield* SqlClient.SqlClient;
  const adapter = source.decisions?.dm;
  const dm = yield* Dm.make(source.resolve, adapter);
  const load = Effect.fn("BotDecisions.load")(function* (id: BotDecisionId) {
    const [row] = yield* sql<{
      json: string;
      action: string;
      digest: string;
      botId: BotRef["botId"];
      actionId: BotActionId;
      revision: number;
      expires: number;
      status: BotDecisionCard["status"];
      source: BotDecisionCard["source"] | null;
      operator: BotPrincipalId | null;
      commandId: CommandId | null;
      optionId: BotOptionId | null;
      bindingId: BotBindingId | null;
      grantRevision: number | null;
    }>`SELECT o.offer_json AS json,a.action_json AS action,o.digest,o.bot_id AS botId,o.action_id AS actionId,
      o.revision,o.expires_at AS expires,o.status,o.source,o.operator_id AS operator,o.command_id AS commandId,
      o.option_id AS optionId,o.binding_id AS bindingId,o.grant_revision AS grantRevision
      FROM bot_decision_offers o JOIN bot_actions a USING(home_id,bot_id,action_id)
      WHERE o.home_id=${home} AND o.decision_id=${id} AND a.version=o.revision`;
    if (!row) return yield* stale;
    const offer = yield* decode(row.json);
    const { digest: hash, ...body } = offer;
    if (
      hash !== row.digest ||
      fingerprint(body) !== hash ||
      offer.decisionId !== id ||
      offer.ref.homeEnvironmentId !== home ||
      offer.ref.botId !== row.botId ||
      offer.target.actionId !== row.actionId ||
      offer.revision !== row.revision ||
      offer.target.version !== row.revision ||
      (yield* encodeAction(offer.target)) !== row.action ||
      DateTime.toEpochMillis(offer.expiresAt) !== row.expires
    )
      return yield* stale;
    return { row, offer };
  }, Effect.mapError(bounded));
  type Record = Effect.Success<ReturnType<typeof load>>;

  const resolve: Source["resolve"] = Effect.fn("BotDecisions.resolve")(
    function* (principal, operation, input, target) {
      if (operation !== method || !("decisionId" in input))
        return yield* source.resolve(principal, operation, input, target);
      const { offer } = yield* load(input.decisionId);
      const grant = yield* source.resolve(principal, operation, input, offer.ref);
      const access = yield* source.scope(offer.ref, principal);
      if (
        !grant?.ref ||
        digest(grant.ref) !== digest(offer.ref) ||
        grant.decision?.kind !== "action" ||
        access?.audienceId !== offer.audienceId
      )
        return;
      const route = grant.decision.dm;
      if (
        route &&
        (route.action !== offer.target.operation || route.destination !== offer.target.destination)
      ) {
        return {
          ...grant,
          decision: { kind: "action" as const, originalRights: grant.decision.originalRights },
        };
      }
      return grant;
    },
  );
  const policy = yield* BotPolicy.make({ resolve, verifyDm: dm.verifyDm });

  const inspect = Effect.fn("BotDecisions.inspect")(function* (ref: BotRef, id: BotActionId) {
    if (!source.decisions || ref.homeEnvironmentId !== home) return yield* denied;
    const head = yield* store.get(ref.botId);
    if (head.state !== "active" || head.activeRevision !== head.revision) return yield* stale;
    const data = yield* readMaterial(yield* source.decisions.inspect(ref, id)).pipe(
      Effect.mapError(() => ({ _tag: "BotError", reason: "approval_stale" }) as const),
    );
    const { action, bindingId } = data;
    if (action.actionId !== id || (action.operation === "same_dm_release" && !bindingId))
      return yield* denied;
    const link = bindingId ? yield* dm.current(ref, bindingId) : undefined;
    if (
      link &&
      (!link.delegation.actions.includes(action.operation) ||
        !link.delegation.destinations.includes(action.destination) ||
        (action.operation === "same_dm_release" &&
          (action.destination !== link.binding.chat ||
            action.account !== link.binding.installation)))
    )
      return yield* denied;
    const grantorScope = link ? yield* source.scope(ref, link.delegation.grantor) : undefined;
    if (link && grantorScope?.audienceId !== action.audienceId) return yield* denied;
    const deadline = link
      ? Math.min(
          data.deadline,
          DateTime.toEpochMillis(link.delegation.expiresAt),
          DateTime.toEpochMillis(link.user.expiresAt),
        )
      : data.deadline;
    return {
      head,
      data,
      link,
      deadline,
      evidence: digest([
        data,
        head.revision,
        head.epoch,
        head.definition.resources,
        link?.stamp ?? null,
        grantorScope?.grantRevision ?? null,
      ]),
    };
  });
  const live = Effect.fn("BotDecisions.live")(function* ({ offer, row }: Record) {
    const current = yield* inspect(offer.ref, offer.target.actionId);
    if (
      row.expires <= (yield* Clock.currentTimeMillis) ||
      current.deadline < row.expires ||
      current.evidence !== offer.evidence ||
      (current.link?.stamp ?? null) !== offer.grantDigest ||
      (current.data.bindingId ?? null) !== row.bindingId ||
      (current.link?.delegation.grantRevision ?? null) !== row.grantRevision ||
      digest(current.data.action) !== digest(offer.target)
    )
      return yield* stale;
    return current.link;
  });
  const open = Effect.fn("BotDecisions.open")(
    function* (ref: BotRef, id: BotActionId) {
      const { data, head, link, evidence, deadline } = yield* inspect(ref, id);
      const {
        action,
        requester,
        scope,
        consequences,
        policyRevision,
        computerGeneration,
        dmPreviewAllowed,
      } = data;
      const now = yield* Clock.currentTimeMillis;
      const expires = Math.min(deadline, now + 15 * 60_000);
      if (expires <= now) return yield* stale;
      const [latest] = yield* sql<{
        version: number;
      }>`SELECT MAX(version) AS version FROM bot_actions
      WHERE home_id=${home} AND bot_id=${ref.botId} AND action_id=${id}`;
      if ((latest?.version ?? 0) >= action.version) return yield* stale;
      const body: Omit<Frozen, "digest"> = {
        decisionId: BotDecisionId.make("bot-decision:" + NodeCrypto.randomUUID()),
        ref,
        revision: action.version,
        target: action,
        requester,
        scope,
        consequences,
        policyRevision,
        dmPreviewAllowed,
        evidence,
        grantDigest: link?.stamp ?? null,
        botRevision: head.revision,
        epoch: head.epoch,
        audienceId: action.audienceId,
        memoryGeneration: head.definition.resources.memory.generation,
        ...(computerGeneration ? { computerGeneration } : {}),
        expiresAt: DateTime.makeUnsafe(expires),
        status: "pending",
        options: [
          {
            optionId: BotOptionId.make(NodeCrypto.randomUUID()),
            decision: "accept",
            label: "Allow once",
          },
          {
            optionId: BotOptionId.make(NodeCrypto.randomUUID()),
            decision: "decline",
            label: "Decline",
          },
        ],
      };
      const offer = { ...body, digest: fingerprint(body) };
      const json = yield* encode(offer);
      yield* sql`UPDATE bot_decision_offers SET status='superseded' WHERE home_id=${home} AND bot_id=${ref.botId}
      AND action_id=${id} AND status='pending'`;
      yield* sql`UPDATE bot_deliveries SET status='cancelled' WHERE status='ready' AND decision_id IN
      (SELECT decision_id FROM bot_decision_offers WHERE home_id=${home} AND bot_id=${ref.botId} AND action_id=${id})`;
      yield* sql`INSERT INTO bot_actions VALUES(${home},${ref.botId},${id},${action.version},${yield* encodeAction(action)})`;
      yield* sql`INSERT INTO bot_decision_offers(decision_id,home_id,bot_id,action_id,revision,digest,offer_json,expires_at,binding_id,grant_revision,status)
      VALUES(${offer.decisionId},${home},${ref.botId},${id},${action.version},${offer.digest},${json},${expires},
        ${data.bindingId ?? null},${link?.delegation.grantRevision ?? null},'pending')`;
      return makeCard(offer, "pending", undefined, undefined);
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const consume = Effect.fn("BotDecisions.consume")(function* (
    principal: BotDecisionPrincipal,
    input: BotDecideInput,
  ) {
    const record = yield* load(input.decisionId);
    const { offer, row } = record;
    const native = principal.kind === "nativeHuman";
    const operator = native ? principal.principalId : principal.grantor;
    const principalRef = digest(
      native ? [principal.kind, operator] : [principal.kind, offer.grantDigest],
    );
    const principalId = native ? operator : BotPrincipalId.make(principalRef);
    const inputDigest = digest([input, principalRef, native ? null : principal.messageId]);
    const prior = yield* store.receipt({ principalId, method, commandId: input.commandId });
    if (prior) {
      if (prior.inputDigest !== inputDigest) return yield* failure("command_conflict");
      return { result: prior.result, replay: true, id: offer.decisionId };
    }
    const option = offer.options.find((o) => o.optionId === input.optionId);
    if (
      !option ||
      row.status !== "pending" ||
      input.expectedRevision !== offer.revision ||
      input.digest !== offer.digest
    )
      return yield* stale;
    const link = yield* live(record);
    if (!native && (!link || !offer.dmPreviewAllowed || link.delegation.grantor !== operator))
      return yield* denied;
    const outcome = option.decision === "accept" ? "approved" : "declined";
    const now = yield* Clock.currentTimeMillis;
    const changed =
      yield* sql`UPDATE bot_decision_offers SET status=${outcome},option_id=${option.optionId},
      source=${principal.kind},principal_ref=${principalRef},command_id=${input.commandId},operator_id=${operator},resolved_at=${now}
      WHERE decision_id=${input.decisionId} AND revision=${input.expectedRevision} AND digest=${input.digest}
        AND status='pending' AND expires_at>${now} RETURNING decision_id`;
    if (!changed.length) return yield* stale;
    const result: BotReceipt = {
      commandId: input.commandId,
      outcome: "applied",
      resultingRevision: offer.revision,
    };
    yield* store.record(row.botId, {
      principalId,
      method,
      homeEnvironmentId: home,
      inputDigest,
      result,
    });
    const audit = {
      source: principal.kind,
      grantRevision: row.grantRevision,
      action: digest(offer.target),
      option: digest(option),
      outcome,
    };
    yield* sql`INSERT INTO bot_audit(home_id,bot_id,revision,epoch,principal_id,method,command_id,at,decision_json)
      VALUES(${home},${row.botId},${offer.botRevision},${offer.epoch},${principalRef},${method},${digest(input.commandId)},
        ${DateTime.formatIso(DateTime.makeUnsafe(now))},${yield* encodeAudit(audit)})`;
    if (outcome === "approved") {
      for (const part of offer.target.renderedParts.keys()) {
        yield* sql`INSERT INTO bot_deliveries(decision_id,destination,part,status)
          VALUES(${input.decisionId},${offer.target.destination},${part},'ready')`;
      }
    }
    return { result, replay: false, id: offer.decisionId };
  });

  const card = Effect.fn("BotDecisions.card")(function* ({ row, offer }: Record) {
    const delivery =
      row.status === "approved" ? yield* Delivery.status(sql, offer.decisionId) : undefined;
    return makeCard(offer, row.status, row.source ?? undefined, delivery);
  });
  const refresh = Effect.fn("BotDecisions.refresh")(function* (id: BotDecisionId) {
    if (!adapter) return;
    const record = yield* load(id);
    const { row, offer } = record;
    if (!row.bindingId || row.status === "pending") return;
    const [message] = yield* sql<{
      id: string;
      last: string | null;
    }>`SELECT message_id AS id,last_status AS last FROM bot_dm_handles
      WHERE decision_id=${id} AND message_id IS NOT NULL LIMIT 1`;
    if (!message) return;
    const view = yield* card(record);
    const stamp = digest([view.status, view.deliveryStatus ?? null]);
    if (message.last === stamp) return;
    yield* sql`UPDATE bot_dm_handles SET edit_attempts=edit_attempts+1 WHERE decision_id=${id}`;
    const link = yield* dm.current(offer.ref, row.bindingId);
    if (link.stamp !== offer.grantDigest) return;
    yield* adapter.edit(link.binding, message.id, {
      decisionId: id,
      status: view.status,
      ...(view.deliveryStatus ? { deliveryStatus: view.deliveryStatus } : {}),
      ...(view.source ? { source: view.source } : {}),
    });
    yield* sql`UPDATE bot_dm_handles SET last_status=${stamp} WHERE decision_id=${id}`;
  }, Effect.ignore());

  const attempt = Effect.fn("BotDecisions.attempt")(function* (
    kind: BotDecisionPrincipal["kind"],
    outcome: string,
  ) {
    yield* sql`INSERT INTO bot_decision_attempts VALUES(${home},${kind},${outcome},${yield* Clock.currentTimeMillis})`;
  }, Effect.ignore());
  const finish = Effect.fn("BotDecisions.finish")(function* <E extends { readonly _tag: string }>(
    kind: BotDecisionPrincipal["kind"],
    write: Effect.Effect<Effect.Success<ReturnType<typeof consume>>, E>,
  ) {
    const committed = yield* write.pipe(
      Effect.mapError(bounded),
      Effect.tapError((error) => attempt(kind, error.reason)),
    );
    if (committed.replay) yield* attempt(kind, "replay");
    else yield* refresh(committed.id);
    return committed.result;
  });
  const decide = Effect.fn("BotDecisions.decide")(function* (
    session: AuthenticatedSession,
    input: BotDecideInput,
  ) {
    return yield* finish(
      "nativeHuman",
      policy.commit(session, { method, input }, (principal) => consume(principal, input)),
    );
  });
  const decideFromDm = Effect.fn("BotDecisions.decideFromDm")(function* (callback: unknown) {
    return yield* finish("verifiedDm", policy.decideFromDm(callback, consume));
  });

  const prepare = Effect.fn("BotDecisions.prepare")(function* (id: BotDecisionId) {
    const record = yield* load(id);
    const { row, offer } = record;
    const link = yield* live(record);
    if (!link || row.status !== "pending" || !offer.dmPreviewAllowed) return yield* denied;
    const test = {
      commandId: CommandId.make("preview"),
      decisionId: id,
      expectedRevision: offer.revision,
      digest: offer.digest,
      optionId: offer.options[0]!.optionId,
    };
    const access = yield* resolve(link.delegation.grantor, method, test, offer.ref);
    if (!access?.decision?.dm) return yield* denied;
    yield* policy.checkGrant(link.delegation.grantor, link.user.scopes, method, test, offer.ref);
    const view = yield* card(record);
    const handles = yield* dm.prepare(view, link.stamp);
    return { binding: link.binding, view, handles };
  }, sql.withTransaction);
  const publish = Effect.fn("BotDecisions.publish")(function* (id: BotDecisionId) {
    if (!adapter) return yield* denied;
    const { binding, view, handles } = yield* prepare(id);
    const message = yield* adapter.post(binding, view, handles);
    if (!message.trim() || message.length > 256) return yield* denied;
    yield* sql`UPDATE bot_dm_handles SET message_id=${message} WHERE decision_id=${id} AND message_id IS NULL`;
    yield* refresh(id);
  }, Effect.mapError(bounded));

  const authorizeDelivery = Effect.fn("BotDecisions.authorizeDelivery")(function* (
    id: BotDecisionId,
  ) {
    const record = yield* load(id);
    const { offer, row } = record;
    if (
      row.status !== "approved" ||
      !row.operator ||
      !row.commandId ||
      !row.optionId ||
      !offer.options.some(
        (option) => option.optionId === row.optionId && option.decision === "accept",
      )
    )
      return yield* denied;
    yield* live(record);
    const user = yield* dm.operator(row.operator);
    const input = {
      commandId: row.commandId,
      decisionId: id,
      digest: offer.digest,
      expectedRevision: offer.revision,
      optionId: row.optionId,
    };
    yield* policy.checkGrant(row.operator, user.scopes, method, input, offer.ref);
    if (
      row.source === "verifiedDm" &&
      !(yield* resolve(row.operator, method, input, offer.ref))?.decision?.dm
    )
      return yield* denied;
    return offer.target;
  }, Effect.mapError(bounded));
  const deliver = yield* Delivery.make(source.decisions?.delivery, authorizeDelivery, refresh);

  const invalidation = Effect.fn("BotDecisions.invalidation")(function* (record: Record) {
    if (record.row.expires <= (yield* Clock.currentTimeMillis)) return "expired" as const;
    const result = yield* Effect.result(live(record));
    if (result._tag === "Success") return;
    if (result.failure.reason === "unavailable") return yield* Effect.fail(result.failure);
    return "cancelled" as const;
  });
  const reconcile = Effect.fn("BotDecisions.reconcile")(
    function* (id: BotDecisionId) {
      const record = yield* load(id);
      if (record.row.status !== "pending" && record.row.status !== "approved") return;
      const status = yield* invalidation(record);
      if (!status) return;
      yield* sql`UPDATE bot_decision_offers SET status=${status} WHERE decision_id=${id} AND status='pending'`;
      yield* sql`UPDATE bot_deliveries SET status=${status} WHERE decision_id=${id} AND status='ready'`;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );
  const getAction = Effect.fn("BotDecisions.getAction")(
    function* (session: AuthenticatedSession, input: BotGetActionInput) {
      const target = { homeEnvironmentId: home, botId: input.botId };
      const actor = yield* policy.authorize(session, {
        method: WS_METHODS.botsGetAction,
        input,
        target,
      });
      const record = yield* load(input.decisionId);
      const access = yield* source.scope(target, actor.principalId);
      if (
        record.row.botId !== input.botId ||
        access?.audienceId !== record.offer.audienceId ||
        !(yield* source.resolve(actor.principalId, WS_METHODS.botsGetAction, input, target))
          ?.operator
      )
        return yield* denied;
      const view = yield* card(record);
      if (view.status === "pending")
        return { ...view, status: (yield* invalidation(record)) ?? view.status };
      if (view.deliveryStatus === "ready")
        return { ...view, deliveryStatus: (yield* invalidation(record)) ?? view.deliveryStatus };
      return view;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const inbox = Effect.fn("BotDecisions.inbox")(
    function* (
      session: AuthenticatedSession,
      input: BotListInput,
    ): Effect.fn.Return<BotInbox, BotError> {
      const method = WS_METHODS.botsInbox;
      const actor = yield* policy.authorize(session, { method, input });
      const rows = yield* sql<{
        id: BotDecisionId;
      }>`SELECT decision_id AS id FROM bot_decision_offers
      WHERE home_id=${home} AND status='pending' ORDER BY expires_at,decision_id`.pipe(
        Effect.mapError(bounded),
      );
      const visible: BotInbox["items"][number][] = [];
      for (const { id } of rows) {
        const record = yield* load(id);
        const { ref, decisionId, revision, expiresAt, audienceId } = record.offer;
        if (
          !(yield* Effect.isSuccess(policy.authorize(session, { method, input, target: ref }))) ||
          (yield* source.scope(ref, actor.principalId))?.audienceId !== audienceId
        )
          continue;
        if (!(yield* invalidation(record)))
          visible.push({ ref, decisionId, revision, expiresAt, status: "pending" });
      }
      const stamp = digest([home, actor.principalId, visible.map((item) => item.decisionId)]);
      const offset = input.cursor ? Number(input.cursor.split(".")[1]) : 0;
      if (
        input.cursor &&
        (input.cursor !== stamp + "." + String(offset) ||
          !Number.isSafeInteger(offset) ||
          offset <= 0)
      )
        return yield* stale;
      return {
        sequence: Number.parseInt(stamp.slice(0, 12), 16),
        items: visible.slice(offset, offset + 25),
        ...(visible.length > offset + 25 ? { nextCursor: stamp + "." + String(offset + 25) } : {}),
      };
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const sweep = Effect.fn("BotDecisions.sweep")(function* () {
    const rows = yield* sql<{
      id: BotDecisionId;
    }>`SELECT decision_id AS id FROM bot_decision_offers o WHERE home_id=${home}
      AND (status='pending' OR EXISTS(SELECT 1 FROM bot_deliveries d WHERE d.decision_id=o.decision_id AND d.status='ready')
        OR EXISTS(SELECT 1 FROM bot_dm_handles h WHERE h.decision_id=o.decision_id AND h.message_id IS NOT NULL AND h.last_status IS NULL AND h.edit_attempts<3 AND o.status<>'pending'))`;
    for (const { id } of rows) {
      yield* reconcile(id).pipe(Effect.ignore);
      yield* refresh(id);
    }
  }, Effect.mapError(bounded));
  const register = Effect.fn("BotDecisions.register")(function* () {
    if (source.decisions) yield* (yield* Scheduler).register("bot-decisions", sweep());
  });
  return {
    open,
    grant: dm.grant,
    revoke: dm.revoke,
    publish,
    decide,
    decideFromDm,
    deliver,
    inbox,
    getAction,
    register,
  };
});

export class BotDecisions extends Context.Service<
  BotDecisions,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotDecisions") {}
export const layer = (source: Source) => Layer.effect(BotDecisions, make(source));

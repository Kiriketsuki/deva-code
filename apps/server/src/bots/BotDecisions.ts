// oxlint-disable effecttsgo/node-builtin-import -- Opaque decision and option identifiers.
import * as NodeCrypto from "node:crypto";

import { botPage } from "./botPage.ts";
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
  type BotLinkId,
  type ProjectId,
  type ThreadId,
  type RuntimeRequestId,
  type ProviderApprovalDecision,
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
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { makeIntakeGate, type IntakeGate } from "./BotAdmission.ts";
import * as BotOwnerLinks from "./BotOwnerLinks.ts";
import * as BotRunAuthority from "./BotRunAuthority.ts";
import * as Runtime from "./BotRuntimeApprovals.ts";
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
  readonly intake?: IntakeGate;
  readonly intakeDisabled?: Effect.Effect<boolean>;
  readonly decisions?: {
    // A home snapshot classifies the operation and supplies display-safe fields only.
    // The deadline includes every request, lease and resource grant.
    inspect: (
      ref: BotRef,
      id: BotActionId,
    ) => Effect.Effect<typeof material.Type | undefined, BotError>;
    inspectRuntime?: Runtime.Inspect;
    dm?: Dm.DmAdapter;
    delivery?: Delivery.Adapter;
  };
};
const frozen = Schema.Struct({
  ...BotDecisionOffer.fields,
  runtimeDestination: Schema.optionalKey(BotDecisionCard.fields.destination),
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
const outcomeFor = (decision: ProviderApprovalDecision) =>
  decision === "accept" ? "approved" : decision === "cancel" ? "cancelled" : "declined";
const stale = failure("approval_stale");
const denied = failure("source_denied");
const { bounded } = Dm;
const fingerprint = (value: Omit<Frozen, "digest">) =>
  digest({ ...value, expiresAt: DateTime.toEpochMillis(value.expiresAt) });
function display(offer: Frozen) {
  const { target } = offer;
  if (target.kind === "action")
    return {
      target: { kind: "action" as const, actionId: target.actionId, version: target.version },
      operation: target.operation,
      destination: target.destination,
    };
  const { providerSessionId: _session, ...visible } = target;
  return { target: visible, operation: "Read one file", destination: offer.runtimeDestination! };
}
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
  ...display(offer),
  requester: offer.requester,
  scope: offer.scope,

  ...(source ? { source } : {}),
  ...(deliveryStatus ? { deliveryStatus } : {}),
});

const make = Effect.fn("BotDecisions.make")(function* (source: Source) {
  const store = yield* BotStore;
  const { home } = store;
  const sql = yield* SqlClient.SqlClient;
  const owners = yield* BotOwnerLinks.make();
  const intake = source.intake ?? (yield* makeIntakeGate(source.intakeDisabled));
  const adapter = source.decisions?.dm;
  const runtime = yield* Runtime.make(source.decisions?.inspectRuntime);
  const dm = yield* Dm.make(source.resolve, adapter, !!source.decisions?.inspectRuntime);
  const load = Effect.fn("BotDecisions.load")(function* (id: BotDecisionId) {
    const [row] = yield* sql<{
      json: string;
      action: string;
      digest: string;
      botId: BotRef["botId"];
      actionId: BotActionId | null;
      requestId: RuntimeRequestId | null;
      effectId: string | null;
      delivery: BotDecisionCard["deliveryStatus"] | null;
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
      o.request_id AS requestId,o.delivery,o.effect_id AS effectId,o.revision,o.expires_at AS expires,o.status,o.source,o.operator_id AS operator,o.command_id AS commandId,
      o.option_id AS optionId,o.binding_id AS bindingId,o.grant_revision AS grantRevision
      FROM bot_decision_offers o LEFT JOIN bot_actions a ON a.home_id=o.home_id AND a.bot_id=o.bot_id
        AND a.action_id=o.action_id AND a.version=o.revision
      WHERE o.home_id=${home} AND o.decision_id=${id}`;
    if (!row) return yield* stale;
    const offer = yield* decode(row.json);
    const { digest: hash, ...body } = offer;
    if (
      hash !== row.digest ||
      fingerprint(body) !== hash ||
      offer.decisionId !== id ||
      offer.ref.homeEnvironmentId !== home ||
      offer.ref.botId !== row.botId ||
      offer.revision !== row.revision ||
      (offer.target.kind === "action"
        ? offer.target.actionId !== row.actionId ||
          offer.target.version !== row.revision ||
          (yield* encodeAction(offer.target)) !== row.action
        : offer.target.requestId !== row.requestId || !offer.runtimeDestination) ||
      DateTime.toEpochMillis(offer.expiresAt) !== row.expires
    )
      return yield* stale;
    return { row, offer };
  }, Effect.mapError(bounded));
  type Record = Effect.Success<ReturnType<typeof load>>;

  const canReview = Effect.fn("BotDecisions.canReview")(function* (
    offer: Frozen,
    principal: BotPrincipalId,
  ) {
    if (offer.target.kind !== "action" || !offer.target.actionId.startsWith("directive:"))
      return true;
    const [row] = yield* sql<{
      projectId: ProjectId;
    }>`SELECT c.project_id AS projectId
      FROM bot_directives d JOIN bot_invocations i USING(invocation_id)
      JOIN bot_conversations c ON c.home_id=i.home_id AND c.bot_id=i.bot_id AND c.conversation_id=i.conversation_id AND c.generation=i.generation
      JOIN bot_owner_links l ON l.incarnation=d.incarnation AND l.state='active' AND l.revision=d.link_revision
      WHERE d.decision_id=${offer.decisionId} AND i.principal_id=${principal} AND
        (l.expires_at IS NULL OR julianday(l.expires_at)>julianday(${DateTime.formatIso(yield* DateTime.now)}))`;
    return !!row && !!(yield* source.scope(offer.ref, principal))?.projects.includes(row.projectId);
  }, Effect.mapError(bounded));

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
        grant.decision?.kind !== offer.target.kind ||
        !(yield* canReview(offer, principal)) ||
        access?.audienceId !== offer.audienceId
      )
        return;
      const route = grant.decision.dm;
      if (
        route &&
        (route.action !== (offer.target.kind === "runtime" ? "runtime" : offer.target.operation) ||
          route.destination !== display(offer).destination)
      ) {
        return {
          ...grant,
          decision: { kind: offer.target.kind, originalRights: grant.decision.originalRights },
        };
      }
      return grant;
    },
  );
  const policy = yield* BotPolicy.make({ resolve, verifyDm: dm.verifyDm });

  const ownerBrief = Effect.fn("BotDecisions.ownerBrief")(function* (
    head: Effect.Success<ReturnType<typeof store.get>>,
    id: BotActionId,
  ) {
    const [row] = yield* sql<{
      linkId: BotLinkId;
      linkRevision: number;
      incarnation: string;
      brief: string;
      hash: string;
      deadline: number;
      audienceId: string;
      generation: number;
      binding: string;
      source: string;
    }>`SELECT d.link_id AS linkId,d.link_revision AS linkRevision,d.incarnation,i.input AS brief,
        d.brief_digest AS hash,d.deadline,json_extract(i.binding_json,'$.audienceId') AS audienceId,
        json_extract(i.binding_json,'$.computerGeneration') AS generation,i.binding_json AS binding,d.source_invocation_id AS source
      FROM bot_directives d JOIN bot_invocations i USING(invocation_id)
      WHERE d.home_id=${home} AND d.bot_id=${head.botId} AND d.directive_id=${id}
        AND i.revision=${head.definition.revision} AND i.epoch=${head.epoch} AND i.status IN ('queued','held','preparing')`;
    if (!row?.brief || row.hash !== digest(row.brief)) return yield* stale;
    const owner = yield* owners.requireRight(
      head,
      { botId: head.botId, linkId: row.linkId, linkRevision: row.linkRevision },
      "direct",
    );
    if (owner.incarnation !== row.incarnation) return yield* stale;
    return {
      action: {
        kind: "action",
        operation: "owner_brief",
        actionId: id,
        version: 1,
        account: head.botId,
        parametersDigest: digest([
          row.binding,
          row.source,
          owner.incarnation,
          owner.projectId,
          owner.ownerThreadId,
        ]),
        audienceId: row.audienceId,
        destination: owner.ownerThreadId,
        payloadDigest: row.hash,
        renderedParts: [row.hash],
      },
      requester: head.definition.name,
      scope: owner.projectId,
      consequences: row.brief,
      policyRevision: owner.constitutionRevision,
      computerGeneration: row.generation,
      deadline: row.deadline,
      dmPreviewAllowed: false,
    };
  }, Effect.mapError(bounded));

  const inspect = Effect.fn("BotDecisions.inspect")(function* (ref: BotRef, id: BotActionId) {
    if (ref.homeEnvironmentId !== home) return yield* denied;
    const directive = id.startsWith("directive:");
    const current = yield* store.get(ref.botId);
    if (
      current.state !== "active" ||
      !current.activeRevision ||
      (!directive && current.activeRevision !== current.revision)
    )
      return yield* stale;
    const head = directive ? yield* store.get(ref.botId, current.activeRevision) : current;
    const material = directive
      ? yield* ownerBrief(head, id)
      : yield* source.decisions?.inspect(ref, id) ?? Effect.undefined;
    const data = yield* readMaterial(material).pipe(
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
        head.definition.revision,
        head.epoch,
        head.definition.resources,
        link?.stamp ?? null,
        grantorScope?.grantRevision ?? null,
      ]),
    };
  });
  const inspectRuntime = Effect.fn("BotDecisions.inspectRuntime")(function* (
    ref: BotRef,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision?: ProviderApprovalDecision,
  ) {
    if (ref.homeEnvironmentId !== home) return yield* denied;
    const current = yield* runtime.read(ref, threadId, requestId, decision);
    const { context, data } = current;
    const head = yield* store.get(ref.botId);
    if (
      head.state !== "active" ||
      head.revision !== context.revision ||
      head.activeRevision !== head.revision ||
      head.epoch !== context.epoch
    )
      return yield* stale;
    const link = data.bindingId ? yield* dm.current(ref, data.bindingId) : undefined;
    const access = link ? yield* source.scope(ref, link.delegation.grantor) : undefined;
    if (
      link &&
      (!link.delegation.actions.includes("runtime") ||
        !link.delegation.destinations.includes(data.destination) ||
        access?.audienceId !== context.audienceId ||
        !access.projects.includes(context.target.projectId))
    )
      return yield* denied;
    const deadline = link
      ? Math.min(
          current.deadline,
          DateTime.toEpochMillis(link.delegation.expiresAt),
          DateTime.toEpochMillis(link.user.expiresAt),
        )
      : current.deadline;
    return {
      ...current,
      link,
      deadline,
      evidence: digest([
        current.evidence,
        head.definition.resources,
        link?.stamp ?? null,
        access?.grantRevision ?? null,
      ]),
    };
  });
  const openRuntime = Effect.fn("BotDecisions.openRuntime")(function* (
    ref: BotRef,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) {
    yield* intake.check();
    yield* intake.require;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* intake.require;
        const { context, target, data, deadline, choices, evidence, link } = yield* inspectRuntime(
          ref,
          threadId,
          requestId,
        );
        const now = yield* Clock.currentTimeMillis;
        const expires = Math.min(deadline, now + 15 * 60_000);
        if (expires <= now) return yield* stale;
        const [latest] = yield* sql<{
          revision: number;
          status: string;
          decisionId: BotDecisionId;
        }>`SELECT revision,status,decision_id AS decisionId
      FROM bot_decision_offers WHERE request_id=${requestId} ORDER BY revision DESC LIMIT 1`;
        if (latest?.status === "pending") {
          const { offer, row } = yield* load(latest.decisionId);
          if (offer.evidence === evidence && row.expires > now && row.expires <= deadline)
            return makeCard(offer, "pending", undefined, undefined);
          yield* sql`UPDATE bot_decision_offers SET status='superseded' WHERE decision_id=${latest.decisionId} AND status='pending'`;
        }
        if (latest?.status === "approved" || latest?.status === "declined") return yield* stale;
        const body: Omit<Frozen, "digest"> = {
          ref,
          target,
          evidence,
          revision: (latest?.revision ?? 0) + 1,
          status: "pending",
          decisionId: BotDecisionId.make("bot-decision:" + NodeCrypto.randomUUID()),
          options: Runtime.options(choices),
          expiresAt: DateTime.makeUnsafe(expires),
          grantDigest: link?.stamp ?? null,
          requester: data.requester,
          scope: data.scope,
          consequences: data.consequences,
          runtimeDestination: data.destination,
          policyRevision: data.policyRevision,
          dmPreviewAllowed: data.dmPreviewAllowed,
          botRevision: context.revision,
          epoch: context.epoch,
          audienceId: context.audienceId,
          memoryGeneration: context.memoryGeneration,
          ...(context.computerGeneration ? { computerGeneration: context.computerGeneration } : {}),
        };
        const offer = { ...body, digest: fingerprint(body) };
        yield* sql`INSERT INTO bot_decision_offers(decision_id,home_id,bot_id,request_id,revision,digest,offer_json,expires_at,binding_id,grant_revision,status)
       VALUES(${offer.decisionId},${home},${ref.botId},${requestId},${offer.revision},${offer.digest},${yield* encode(offer)},${expires},
        ${data.bindingId ?? null},${link?.delegation.grantRevision ?? null},'pending')`;
        return makeCard(offer, "pending", undefined, undefined);
      }),
    );
  }, Effect.mapError(bounded));

  const live = Effect.fn("BotDecisions.live")(function* (
    { offer, row }: Record,
    decision?: ProviderApprovalDecision,
    nonce?: string,
  ) {
    const current =
      offer.target.kind === "runtime"
        ? yield* inspectRuntime(offer.ref, offer.target.threadId, offer.target.requestId, decision)
        : yield* inspect(offer.ref, offer.target.actionId);
    if (
      row.expires <= (yield* Clock.currentTimeMillis) ||
      current.deadline < row.expires ||
      current.evidence !== offer.evidence ||
      (current.link?.stamp ?? null) !== offer.grantDigest ||
      (current.data.bindingId ?? null) !== row.bindingId ||
      (current.link?.delegation.grantRevision ?? null) !== row.grantRevision ||
      ("target" in current
        ? digest(current.target) !== digest(offer.target) ||
          (decision !== undefined && current.nonce !== nonce) ||
          digest(current.choices) !== digest(offer.options.map((option) => option.decision))
        : digest(current.data.action) !== digest(offer.target))
    )
      return yield* stale;
    return current.link;
  });
  const open = Effect.fn("BotDecisions.open")(function* (ref: BotRef, id: BotActionId) {
    yield* intake.check();
    yield* intake.require;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* intake.require;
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
          botRevision: head.definition.revision,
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
      }),
    );
  }, Effect.mapError(bounded));

  const consume = Effect.fn("BotDecisions.consume")(function* (
    principal: BotDecisionPrincipal,
    input: BotDecideInput,
    guard?: { effectId: string; inputDigest: string },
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
    yield* intake.require;
    const option = offer.options.find((o) => o.optionId === input.optionId);
    if (
      !option ||
      row.status !== "pending" ||
      input.expectedRevision !== offer.revision ||
      input.digest !== offer.digest
    )
      return yield* stale;
    const effectId = guard?.effectId;
    if (guard && guard.inputDigest !== inputDigest) return yield* stale;
    if (offer.target.kind === "runtime" && !effectId)
      return { pending: offer.target, decision: option.decision, input, inputDigest, principalId };
    if (offer.target.kind === "action" && effectId) return yield* stale;
    const link = yield* live(record);
    if (!native && (!link || !offer.dmPreviewAllowed || link.delegation.grantor !== operator))
      return yield* denied;
    const outcome = outcomeFor(option.decision);
    const now = yield* Clock.currentTimeMillis;
    const changed =
      yield* sql`UPDATE bot_decision_offers SET status=${outcome},option_id=${option.optionId},
      effect_id=${effectId ?? null},delivery=${effectId ? "ready" : null},source=${principal.kind},principal_ref=${principalRef},command_id=${input.commandId},operator_id=${operator},resolved_at=${now}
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
    if (offer.target.kind === "action" && outcome === "approved") {
      for (const part of offer.target.renderedParts.keys()) {
        yield* sql`INSERT INTO bot_deliveries(decision_id,destination,part,status)
          VALUES(${input.decisionId},${offer.target.destination},${part},'ready')`;
      }
    }
    return { result, replay: false, id: offer.decisionId };
  });

  const card = Effect.fn("BotDecisions.card")(function* ({ row, offer }: Record) {
    const delivery =
      offer.target.kind === "runtime"
        ? (row.delivery ?? undefined)
        : row.status === "approved"
          ? yield* Delivery.status(sql, offer.decisionId)
          : undefined;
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
    write: (guard?: {
      effectId: string;
      inputDigest: string;
    }) => Effect.Effect<Effect.Success<ReturnType<typeof consume>>, E>,
  ) {
    const resolveDecision = Effect.fn("BotDecisions.resolveDecision")(function* () {
      const plan = yield* write();
      if (!plan.pending) return plan;
      const orchestrator = Option.getOrUndefined(yield* Effect.serviceOption(OrchestratorV2));
      if (!orchestrator) return yield* denied;
      const { pending, decision, input, inputDigest } = plan;
      const commandId = CommandId.make("bot-approval:" + inputDigest);
      const { threadId, requestId, runId, providerSessionId } = pending;
      const result = yield* orchestrator
        .dispatch({ type: "runtime-request.respond", commandId, threadId, requestId, decision })
        .pipe(
          Effect.provideService(BotRunAuthority.approval, {
            commandId,
            decisionId: input.decisionId,
            threadId,
            requestId,
            runId,
            providerSessionId,
            decision,
            consume: Effect.fn("BotDecisions.commitRuntime")(function* (effectId: string) {
              const consumed = yield* write({ effectId, inputDigest }).pipe(
                Effect.mapError(bounded),
              );
              if (consumed.pending || consumed.replay) return yield* stale;
            }),
          }),
          Effect.mapError(() => ({ _tag: "BotError", reason: "approval_stale" }) as const),
        );
      const recorded = yield* store.receipt({
        principalId: plan.principalId,
        method,
        commandId: input.commandId,
      });
      if (!recorded || recorded.inputDigest !== inputDigest) return yield* stale;
      return { id: input.decisionId, result: recorded.result, replay: result.replayed };
    });
    const committed = yield* resolveDecision().pipe(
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
    yield* intake.check();
    return yield* finish("nativeHuman", (guard) =>
      policy.commit(session, { method, input }, (principal) => consume(principal, input, guard)),
    );
  });
  const decideFromDm = Effect.fn("BotDecisions.decideFromDm")(function* (callback: unknown) {
    yield* intake.check();
    return yield* finish("verifiedDm", (guard) =>
      policy.decideFromDm(callback, (principal, input) => consume(principal, input, guard)),
    );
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

  const claimRuntime = Effect.fn("BotDecisions.claimRuntime")(function* (
    dispatch: Runtime.Dispatch,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    nonce: string,
  ) {
    yield* intake.check();
    yield* intake.require;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* intake.require;
        const { decisionId: id, effectId, worker, attempt, runId } = dispatch;
        const record = yield* load(id);
        const { offer, row } = record;
        if (
          !worker ||
          offer.target.kind !== "runtime" ||
          offer.target.runId !== runId ||
          offer.target.threadId !== threadId ||
          offer.target.requestId !== requestId ||
          row.status !== outcomeFor(decision) ||
          row.effectId !== effectId ||
          row.delivery !== "ready" ||
          !row.operator ||
          !row.commandId ||
          !row.optionId ||
          !offer.options.some(
            (option) => option.optionId === row.optionId && option.decision === decision,
          )
        )
          return yield* stale;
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
        yield* live(record, decision, nonce);
        // The process can disappear after this commit. No later worker may send this answer.
        const changed =
          yield* sql`UPDATE bot_decision_offers SET delivery='uncertain' WHERE decision_id=${id}
      AND delivery='ready' AND expires_at>${yield* Clock.currentTimeMillis} AND EXISTS(
        SELECT 1 FROM orchestration_v2_effect_outbox WHERE effect_id=${effectId} AND thread_id=${threadId} AND status='running'
        AND lease_owner=${worker} AND attempt_count=${attempt} AND effect_type='runtime-request.respond'
        AND json_extract(payload_json,'$.bot.decisionId')=${id} AND json_extract(payload_json,'$.bot.runId')=${runId}
        AND json_extract(payload_json,'$.decision')=${decision} AND json_extract(payload_json,'$.requestId')=${requestId}
        AND json_extract(payload_json,'$.providerSessionId')=${offer.target.providerSessionId}
      ) RETURNING decision_id`;
        if (!changed.length) return yield* stale;
      }),
    );
  }, Effect.mapError(bounded));
  const settleRuntime = Effect.fn("BotDecisions.settleRuntime")(function* (
    id: BotDecisionId,
    effectId: string,
    sent: boolean,
  ) {
    yield* sql`UPDATE bot_decision_offers SET delivery=${sent ? "sent" : "failed"} WHERE decision_id=${id}
      AND effect_id=${effectId} AND delivery=${sent ? "uncertain" : "ready"}`;
    yield* refresh(id);
  }, Effect.mapError(bounded));

  const authorizeDelivery = Effect.fn("BotDecisions.authorizeDelivery")(function* (
    id: BotDecisionId,
  ) {
    yield* intake.check();
    yield* intake.require;
    const record = yield* load(id);
    const { offer, row } = record;
    if (
      offer.target.kind !== "action" ||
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
        !(yield* canReview(record.offer, actor.principalId)) ||
        access?.audienceId !== record.offer.audienceId ||
        !(yield* source.resolve(actor.principalId, WS_METHODS.botsGetAction, input, target))
          ?.operator
      )
        return yield* denied;
      const view = yield* card(record);
      if (view.status === "pending")
        return { ...view, status: (yield* invalidation(record)) ?? view.status };
      if (view.deliveryStatus === "ready" && view.target.kind === "action")
        return { ...view, deliveryStatus: (yield* invalidation(record)) ?? view.deliveryStatus };
      return view;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const pending = Effect.fn("BotDecisions.pending")(function* (
    session: AuthenticatedSession,
    input: BotListInput,
  ) {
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
        !(yield* canReview(record.offer, actor.principalId)) ||
        (yield* source.scope(ref, actor.principalId))?.audienceId !== audienceId
      )
        continue;
      if (!(yield* invalidation(record)))
        visible.push({ ref, decisionId, revision, expiresAt, status: "pending" });
    }
    return { actor, visible };
  }, Effect.mapError(bounded));
  const inbox = Effect.fn("BotDecisions.inbox")(
    function* (
      session: AuthenticatedSession,
      input: BotListInput,
    ): Effect.fn.Return<BotInbox, BotError> {
      const { actor, visible } = yield* pending(session, input);
      const stamp = digest([home, actor.principalId, visible.map((item) => item.decisionId)]);
      const offset = input.cursor ? Number(input.cursor.split(".")[1]) : 0;
      if (
        input.cursor &&
        (input.cursor !== stamp + "." + String(offset) ||
          !Number.isSafeInteger(offset) ||
          offset <= 0)
      )
        return yield* stale;
      return botPage(
        Number.parseInt(stamp.slice(0, 12), 16),
        visible.slice(offset, offset + 26),
        false,
        (n) => stamp + "." + String(offset + n),
      );
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  // A provider can publish the request before the chat worker records its run ID.
  // Use the committed association and never reopen a request that already has an outcome.
  const discoverRuntime = Effect.fn("BotDecisions.discoverRuntime")(function* () {
    if (!source.decisions?.inspectRuntime) return;
    yield* intake.check();
    if (!(yield* Effect.isSuccess(intake.require))) return;
    const pending = yield* sql<{
      botId: BotRef["botId"];
      threadId: ThreadId;
      requestId: RuntimeRequestId;
    }>`
      SELECT i.bot_id AS botId,q.thread_id AS threadId,q.runtime_request_id AS requestId
      FROM bot_invocations i JOIN bot_run_origins r ON r.run_id=i.run_id AND r.directive=0
      JOIN orchestration_v2_projection_runtime_requests q ON q.thread_id=r.thread_id
      JOIN orchestration_v2_projection_nodes n ON n.node_id=q.node_id AND n.run_id=i.run_id
      WHERE i.home_id=${home} AND i.lease_owner IS NOT NULL AND i.status IN ('running','submitted','waiting_for_human')
        AND q.status='pending' AND q.kind='file-read'
        AND NOT EXISTS (SELECT 1 FROM bot_decision_offers o WHERE o.request_id=q.runtime_request_id)`;
    for (const row of pending)
      yield* openRuntime(
        { homeEnvironmentId: home, botId: row.botId },
        row.threadId,
        row.requestId,
      ).pipe(Effect.ignore);
  }, Effect.mapError(bounded));
  const sweep = Effect.fn("BotDecisions.sweep")(function* () {
    yield* discoverRuntime();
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
    yield* (yield* Scheduler).register("bot-decisions", sweep());
  });
  return {
    open,
    openRuntime,
    discoverRuntime,
    attach: runtime.attach,
    claimRuntime,
    settleRuntime,
    grant: dm.grant,
    revoke: dm.revoke,
    publish,
    decide,
    decideFromDm,
    deliver,
    authorizeDelivery,
    policy,
    pending,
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

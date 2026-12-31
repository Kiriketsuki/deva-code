// oxlint-disable effecttsgo/node-builtin-import -- synchronous identifiers and SHA-256 over canonical command payloads
import * as NodeCrypto from "node:crypto";

import { botPage } from "./botPage.ts";
import {
  BotId,
  BotOperationId,
  BotStoreId,
  WS_METHODS,
  type BotCreateInput,
  type BotDefinition,
  type BotDecisionId,
  type BotDirectiveId,
  type BotDirectOwnerInput,
  type BotDirectory,
  type BotError,
  type BotGetInput,
  type BotListInput,
  type BotLinkOwnerInput,
  type BotOwners,
  type BotPageInput,
  type BotPauseAllInput,
  type BotPreview,
  type BotPreviewInput,
  type BotPrincipalId,
  type BotReason,
  type BotReceipt,
  type BotReceiptInput,
  type BotRef,
  type BotRpcMethod,
  type BotSetStateInput,
  type BotSummary,
  type BotUnlinkOwnerInput,
  type BotUpdateInput,
} from "@deva/contracts";
import { stableStringify } from "@deva/shared/relaySigning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { BotMemory } from "./BotMemory.ts";
import * as BotOwnerLinks from "./BotOwnerLinks.ts";
import * as BotPolicy from "./BotPolicy.ts";
import * as BotStore from "./BotStore.ts";

type Session = AuthenticatedSession;
type Proposal = BotDefinition | BotCreateInput["settings"];
type Resolve = Parameters<typeof BotPolicy.make>[0]["resolve"];

// These are snapshot reads on the home database. Provisioning and provider probes belong outside the transaction.
interface HomeChecks {
  readonly resolve: Resolve;
  readonly readiness: (
    principalId: BotPrincipalId,
    proposed: Proposal,
  ) => Effect.Effect<
    {
      readonly policyDigest: string;
      readonly resourceDigest: string;
      readonly reasons: readonly BotReason[];
    },
    BotError
  >;
  readonly activity: (ref: BotRef) => Effect.Effect<
    {
      readonly openWork: boolean;
      readonly queued: number;
      readonly pendingDecisions: number;
    },
    BotError
  >;
}

const digest = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(stableStringify(value)).digest("hex");
const failure = (reason: BotReason) => Effect.fail({ _tag: "BotError", reason } as const);
const bounded = (error: BotError | { readonly _tag: "SqlError" }): BotError =>
  error._tag === "BotError" ? error : { _tag: "BotError", reason: "unavailable" };

function revise(current: BotDefinition, patch: BotUpdateInput["patch"]): BotDefinition {
  const { defaultProjectId, computer, ...changes } = patch;
  const { defaultProjectId: previous, ...base } = current;
  const project = defaultProjectId === undefined ? previous : defaultProjectId;
  return {
    ...base,
    ...changes,
    revision: current.revision + 1,
    ...(project ? { defaultProjectId: project } : {}),
    resources: { ...current.resources, computer: computer ?? current.resources.computer },
  };
}

function restricts(before: BotDefinition, after: BotDefinition) {
  return (
    before.role.rights.some((right) => !after.role.rights.includes(right)) ||
    before.allowedProjects.some((project) => !after.allowedProjects.includes(project)) ||
    Object.entries(before.limits).some(
      ([key, value]) => after.limits[key as keyof typeof after.limits] < value,
    ) ||
    digest(before.resources.computer) !== digest(after.resources.computer) ||
    digest(before.route) !== digest(after.route) ||
    before.defaultProjectId !== after.defaultProjectId
  );
}

const offsetFor = Effect.fn("BotService.offsetFor")(function* (
  cursor: string | undefined,
  stamp: string,
) {
  if (!cursor) return 0;
  const [snapshot, offset] = cursor.split(".");
  if (
    snapshot !== stamp ||
    !Number.isSafeInteger(Number(offset)) ||
    Number(offset) <= 0 ||
    cursor !== stamp + "." + String(Number(offset))
  )
    return yield* failure("revision_conflict");
  return Number(offset);
});

const make = Effect.fn("BotService.make")(function* (checks: HomeChecks) {
  const store = yield* BotStore.BotStore;
  const memoryStore = yield* BotMemory;
  const owners = yield* BotOwnerLinks.make();
  const sql = yield* SqlClient.SqlClient;
  const homeEnvironmentId = store.home;
  const ref = (botId: BotId) => ({ homeEnvironmentId, botId });

  const resolve: Resolve = Effect.fn("BotService.resolve")(function* (
    ...[principalId, method, input, target, owner]: Parameters<Resolve>
  ) {
    let requested = target ?? ("botId" in input ? ref(input.botId) : undefined);
    if (method === WS_METHODS.botsReceipt && "method" in input) {
      const row = yield* store.receipt({ ...input, principalId });
      if (!row) return undefined;
      if (row.botId) requested = ref(row.botId);
    }
    const selected =
      "linkId" in input
        ? (yield* owners.read(homeEnvironmentId, input.botId, input.linkId))[0]
        : owner;
    if ("linkId" in input && !selected) return undefined;
    const grant = yield* checks.resolve(principalId, method, input, requested, selected);
    if (
      !grant ||
      (grant.ref && grant.ref.homeEnvironmentId !== homeEnvironmentId) ||
      (requested && grant.ref?.botId !== requested.botId)
    )
      return undefined;
    // Managers can still revoke a stale grant after policy changes.
    if (
      selected &&
      method !== WS_METHODS.botsUnlinkOwner &&
      (!grant.ownerGrant ||
        grant.ownerGrant.policyDigest !== selected.policyDigest ||
        (grant.ownerGrant.expiresAt &&
          !DateTime.isGreaterThan(grant.ownerGrant.expiresAt, yield* DateTime.now)))
    )
      return undefined;
    return method === WS_METHODS.botsReceipt ? { ...grant, receiptOwner: principalId } : grant;
  });
  const policy = yield* BotPolicy.make({ resolve });

  const current = Effect.fn("BotService.current")(function* (edit: {
    botId: BotId;
    expectedRevision: number;
  }) {
    const row = yield* store.get(edit.botId);
    if (row.revision !== edit.expectedRevision) return yield* failure("revision_conflict");
    return row;
  });

  const inspect = Effect.fn("BotService.inspect")(function* (
    principalId: BotPrincipalId,
    proposed: Proposal,
  ): Effect.fn.Return<BotPreview, BotError> {
    const facts = yield* checks.readiness(principalId, proposed);
    const reasons = new Set(facts.reasons);
    if ("resources" in proposed && !(yield* memoryStore.assigned(proposed)))
      reasons.add("memory_unavailable");
    const computer = "resources" in proposed ? proposed.resources.computer : proposed.computer;
    if (!computer || computer.kind === "unassigned") reasons.add("computer_offline");
    if (proposed.defaultProjectId && !proposed.allowedProjects.includes(proposed.defaultProjectId))
      reasons.add("invalid_input");
    if (proposed.route.mode !== "off" || proposed.route.candidates.length)
      reasons.add("capability_missing");
    return {
      previewDigest: digest({ homeEnvironmentId, principalId, proposed, facts }),
      health: reasons.size ? "blocked" : "ready",
      reasons: [...reasons],
    };
  });

  // SQLite starts write transactions with BEGIN IMMEDIATE. Preview needs only reads.
  const preview = Effect.fn("BotService.preview")(function* (
    session: Session,
    input: BotPreviewInput,
  ) {
    const actor = yield* policy.authorize(session, { method: WS_METHODS.botsPreview, input });
    if ("settings" in input) return yield* inspect(actor.principalId, input.settings);
    const { definition } = yield* current(input);
    return yield* inspect(
      actor.principalId,
      input.patch ? revise(definition, input.patch) : definition,
    );
  });

  type Key = BotReceiptInput & { principalId: BotPrincipalId };
  type Applied = {
    botId: BotId | null;
    operationId?: BotOperationId;
    priorRevision?: number;
    resultingRevision?: number;
  };
  const commit = Effect.fn("BotService.commit")(function* (
    session: Session,
    method: BotRpcMethod,
    input: BotPauseAllInput,
    apply: (key: Key, grant: BotPolicy.BotAccess) => Effect.Effect<Applied, BotError>,
  ) {
    return yield* policy.commit(session, { method, input }, ({ principalId }, grant) =>
      Effect.gen(function* () {
        const key = { principalId, method, commandId: input.commandId };
        const inputDigest = digest(input);
        const prior = yield* store.receipt(key);
        if (prior) {
          if (prior.inputDigest !== inputDigest) return yield* failure("command_conflict");
          if (prior.botId && method === WS_METHODS.botsCreate)
            yield* policy.authorize(session, { method, input, target: ref(prior.botId) });
          return prior.result;
        }
        const { botId, operationId, ...revisions } = yield* apply(key, grant);
        const result: BotReceipt = {
          commandId: input.commandId,
          outcome: "applied",
          ...revisions,
          ...(botId ? { operationId: operationId ?? BotOperationId.make(botId) } : {}),
        };
        yield* store.record(botId, { homeEnvironmentId, principalId, method, inputDigest, result });
        return result;
      }),
    );
  }, Effect.mapError(bounded));

  const create = Effect.fn("BotService.create")(function* (
    session: Session,
    input: BotCreateInput,
  ) {
    const receipt = yield* commit(session, WS_METHODS.botsCreate, input, (key) =>
      Effect.gen(function* () {
        const botId = BotId.make(NodeCrypto.randomUUID());
        const { computer, memory, ...settings } = input.settings;
        yield* store.save(
          key,
          {
            ...settings,
            ref: ref(botId),
            revision: 1,
            state: "draft",
            resources: {
              computer: computer ?? { kind: "unassigned" },
              memory: {
                storeId: BotStoreId.make(NodeCrypto.randomUUID()),
                generation: 1,
                revision: 1,
                recall: memory?.recall ?? true,
                learning: memory?.learning ?? "private_auto",
              },
            },
          },
          null,
          0,
        );
        yield* memoryStore.reserve(botId);
        return { botId, resultingRevision: 1 };
      }),
    );
    if (!receipt.operationId) return yield* failure("memory_unavailable");
    yield* memoryStore.provisionEmpty(BotId.make(receipt.operationId));
    return receipt;
  });

  const update = Effect.fn("BotService.update")(function* (
    session: Session,
    input: BotUpdateInput,
  ) {
    return yield* commit(session, WS_METHODS.botsUpdate, input, (key) =>
      Effect.gen(function* () {
        const row = yield* current(input);
        if (row.state === "archived") return yield* failure("invalid_input");
        const next = revise(row.definition, input.patch);
        const revoke = restricts(row.definition, next);
        // A narrower ceiling must fence old runs and prevent new admission under the old active revision.
        const pause = revoke && row.state === "active";
        yield* store.save(
          key,
          pause ? { ...next, state: "paused" } : next,
          pause ? null : row.activeRevision,
          row.epoch + Number(revoke),
        );
        return { botId: row.botId, priorRevision: row.revision, resultingRevision: next.revision };
      }),
    );
  });

  const activity = Effect.fn("BotService.activity")(function* (target: BotRef) {
    const external = yield* checks.activity(target);
    const [work] = yield* sql<{ queued: number; live: number; stopping: number }>`
      SELECT COUNT(*) FILTER (WHERE status IN ('queued','held')) AS queued,
        COUNT(*) FILTER (WHERE status='stopping') AS stopping,
        COUNT(lease_owner) AS live FROM bot_invocations
      WHERE home_id=${homeEnvironmentId} AND bot_id=${target.botId}
        AND (status IN ('queued','held') OR lease_owner IS NOT NULL)`;
    return {
      openWork: external.openWork || Boolean(work?.live),
      stopping: Boolean(work?.stopping),
      queued: external.queued + (work?.queued ?? 0),
      pendingDecisions: external.pendingDecisions,
    };
  }, Effect.mapError(bounded));

  const transition = Effect.fn("BotService.transition")(function* (
    key: Key,
    input: BotSetStateInput,
  ) {
    const row = yield* current(input);
    const { state, revision, definition, botId } = row;
    const result = { botId, priorRevision: revision, resultingRevision: revision };
    if (input.state === "active") {
      if (state === "archived" || row.activeRevision === revision)
        return yield* failure("invalid_input");
      const check = yield* inspect(key.principalId, definition);
      if (check.previewDigest !== input.previewDigest) return yield* failure("policy_changed");
      if (check.health !== "ready") return yield* failure(check.reasons[0] ?? "unavailable");
    } else if (input.state === "archived") {
      if (state !== "paused") return yield* failure("invalid_input");
      const work = yield* activity(definition.ref);
      if (work.openWork || work.pendingDecisions || work.queued)
        return yield* failure("execution_uncertain");
    } else {
      if (state === "paused") return result;
      if (state !== "active" && state !== "archived") return yield* failure("invalid_input");
    }
    const next = { ...definition, revision: revision + 1, state: input.state };
    const pause = state === "active" && next.state === "paused";
    yield* store.save(
      key,
      next,
      next.state === "active" ? next.revision : null,
      row.epoch + Number(pause),
    );
    return { ...result, resultingRevision: next.revision };
  });

  const setState = Effect.fn("BotService.setState")(function* (
    session: Session,
    input: BotSetStateInput,
  ) {
    return yield* commit(session, WS_METHODS.botsSetState, input, (key) => transition(key, input));
  });

  const pauseAll = Effect.fn("BotService.pauseAll")(function* (
    session: Session,
    input: BotPauseAllInput,
  ) {
    return yield* commit(session, WS_METHODS.botsPauseAll, input, (key) =>
      Effect.gen(function* () {
        for (const { botId, revision } of yield* store.heads(true)) {
          const pause = { ...input, botId, expectedRevision: revision, state: "paused" } as const;
          yield* policy.authorize(session, { method: WS_METHODS.botsSetState, input: pause });
          yield* transition(key, pause);
        }
        return { botId: null };
      }),
    );
  });

  // A staged expansion of projects or rights cannot authorize links before activation.
  const ownerProfile = Effect.fn("BotService.ownerProfile")(function* (
    row: Effect.Success<ReturnType<typeof current>>,
  ) {
    return row.activeRevision && row.activeRevision !== row.revision
      ? yield* store.get(row.botId, row.activeRevision)
      : row;
  });

  const editOwner = Effect.fn("BotService.editOwner")(function* (
    session: Session,
    method: typeof WS_METHODS.botsUnlinkOwner | typeof WS_METHODS.botsLinkOwner,
    input: BotLinkOwnerInput | BotUnlinkOwnerInput,
  ) {
    return yield* commit(session, method, input, (key, grant) =>
      Effect.gen(function* () {
        const row = yield* current(input);
        let operationId: BotOperationId;
        if ("linkId" in input) {
          yield* owners.revoke(homeEnvironmentId, input);
          operationId = BotOperationId.make(input.linkId);
        } else {
          if (!grant.ownerGrant) return yield* failure("source_denied");
          const link = yield* owners.add(yield* ownerProfile(row), input, grant.ownerGrant);
          operationId = BotOperationId.make(link.linkId);
        }
        const next = { ...row.definition, revision: row.revision + 1 };
        yield* store.save(key, next, row.activeRevision, row.epoch);
        return {
          botId: input.botId,
          operationId,
          priorRevision: row.revision,
          resultingRevision: next.revision,
        };
      }),
    );
  });

  const linkOwner = Effect.fn("BotService.linkOwner")(function* (
    session: Session,
    input: BotLinkOwnerInput,
  ) {
    return yield* editOwner(session, WS_METHODS.botsLinkOwner, input);
  });
  const unlinkOwner = Effect.fn("BotService.unlinkOwner")(function* (
    session: Session,
    input: BotUnlinkOwnerInput,
  ) {
    return yield* editOwner(session, WS_METHODS.botsUnlinkOwner, input);
  });

  const listOwners = Effect.fn("BotService.listOwners")(
    function* (session: Session, input: BotPageInput) {
      const method = WS_METHODS.botsListOwners;
      const actor = yield* policy.authorize(session, { method, input });
      const row = yield* ownerProfile(yield* store.get(input.botId));
      const visible = yield* Effect.filter(
        yield* owners.read(homeEnvironmentId, input.botId),
        (owner) =>
          Effect.gen(function* () {
            return (
              (yield* Effect.isSuccess(policy.authorize(session, { method, input, owner }))) &&
              (yield* owners.current(row, owner, "status"))
            );
          }),
      );
      const stamp = digest([
        actor.principalId,
        homeEnvironmentId,
        input.botId,
        row.revision,
        visible.map((link) => link.linkId),
      ]);
      const offset = yield* offsetFor(input.cursor, stamp);
      return botPage(
        row.revision,
        visible.slice(offset, offset + 26),
        false,
        (n) => stamp + "." + String(offset + n),
      ) satisfies BotOwners;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const resolveOwner = Effect.fn("BotService.resolveOwner")(
    function* (session: Session, input: BotDirectOwnerInput) {
      const method = WS_METHODS.botsDirectOwner;
      yield* policy.authorize(session, { method, input });
      const head = yield* store.get(input.botId);
      if (!head.activeRevision) return yield* failure("source_denied");
      return yield* owners.requireRight(
        yield* ownerProfile(head),
        input,
        input.brief === "status" ? "status" : "direct",
      );
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const receipt = Effect.fn("BotService.receipt")(
    function* (session: Session, input: BotReceiptInput) {
      const { principalId } = yield* policy.authorize(session, {
        method: WS_METHODS.botsReceipt,
        input,
      });
      const row = yield* store.receipt({ ...input, principalId });
      if (!row) return yield* failure("not_found");
      if (row.botId && input.method === WS_METHODS.botsDirectOwner && row.result.invocationId) {
        const [ids] = yield* sql<{ directiveId: BotDirectiveId; decisionId: BotDecisionId | null }>`
          SELECT directive_id AS directiveId,decision_id AS decisionId FROM bot_directives
          WHERE home_id=${homeEnvironmentId} AND bot_id=${row.botId} AND invocation_id=${row.result.invocationId}`;
        if (ids) return { ...row.result, ...ids };
      }
      if (row.botId && input.method === WS_METHODS.botsUnlinkOwner && row.result.operationId) {
        const [pending] = yield* sql<{
          count: number;
        }>`SELECT COUNT(*) AS count FROM bot_directives d
          JOIN bot_invocations i USING(invocation_id)
          WHERE d.home_id=${homeEnvironmentId} AND d.bot_id=${row.botId} AND d.link_id=${row.result.operationId} AND i.status='stopping'`;
        return { ...row.result, outstandingStops: pending?.count ?? 0 };
      }
      return row.result;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const get = Effect.fn("BotService.get")(
    function* (session: Session, input: BotGetInput) {
      yield* policy.authorize(session, { method: WS_METHODS.botsGet, input });
      const { definition } = yield* store.get(input.botId);
      const allowed = yield* policy.allowedActions(session, [
        { method: WS_METHODS.botsAudit, input },
        {
          method: WS_METHODS.botsPreview,
          input: { ...input, expectedRevision: definition.revision },
        },
      ]);
      return { ...definition, allowedActions: allowed.map((action) => action.method) };
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const audit = Effect.fn("BotService.audit")(
    function* (session: Session, input: BotPageInput) {
      yield* policy.authorize(session, { method: WS_METHODS.botsAudit, input });
      yield* store.get(input.botId);
      const sequence = yield* store.auditSequence(input.botId);
      return yield* store.audit(
        input.botId,
        sequence,
        yield* offsetFor(input.cursor, String(sequence)),
      );
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const list = Effect.fn("BotService.list")(
    function* (
      session: Session,
      input: BotListInput,
      counts?: ReadonlyMap<
        BotId,
        { queued: number; pendingDecisions: number; openWork: boolean; stopping: boolean }
      >,
    ) {
      const method = WS_METHODS.botsList;
      const actor = yield* policy.authorize(session, { method, input });
      const visible = yield* Effect.filter(yield* store.heads(false), (head) =>
        Effect.isSuccess(policy.authorize(session, { method, input, target: ref(head.botId) })),
      );
      const stamp = digest([
        actor.principalId,
        homeEnvironmentId,
        visible,
        counts ? [...counts] : [],
      ]);
      const offset = yield* offsetFor(input.cursor, stamp);
      const items: BotSummary[] = [];
      for (const head of visible.slice(offset, offset + 25)) {
        const { definition } = yield* store.get(head.botId, head.activeRevision ?? head.revision);
        const work = counts ? counts.get(head.botId) : yield* activity(definition.ref);
        if (!work) return yield* failure("policy_changed");
        const check = yield* inspect(actor.principalId, definition);
        const stopping =
          work.stopping ||
          (head.state === "paused" &&
            (work.openWork || work.queued > 0 || work.pendingDecisions > 0));
        items.push({
          ref: definition.ref,
          name: definition.name,
          revision: head.revision,
          state: head.state,
          queued: work.queued,
          pendingDecisions: work.pendingDecisions,
          updatedAt: DateTime.makeUnsafe(head.updatedAt),
          health: stopping ? "stopping" : check.health,
          ...(check.reasons[0] ? { reason: check.reasons[0] } : {}),
        });
      }
      return botPage(
        visible.reduce((sum, head) => sum + head.changeRevision, 0),
        items,
        visible.length > offset + items.length,
        (n) => stamp + "." + String(offset + n),
      ) satisfies BotDirectory;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  return {
    policy,
    inspect,
    linkOwner,
    unlinkOwner,
    listOwners,
    resolveOwner,
    resolve,
    get,
    audit,
    list,
    receipt,
    preview,
    create,
    update,
    setState,
    pauseAll,
    allowedActions: policy.allowedActions,
  };
});

export class BotService extends Context.Service<
  BotService,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotService") {}

export const layer = (checks: HomeChecks) => Layer.effect(BotService, make(checks));

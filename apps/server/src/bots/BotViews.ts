import {
  BotInvocationSummary,
  AuthOrchestrationReadScope,
  PRIVATE_BOTS_CAPABILITY,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  WS_METHODS,
  supportsBotMethod,
  type BotChange,
  type BotError,
  type BotId,
  type BotGetInput,
  type BotListInput,
  type BotPageInput,
  type BotSubscribeInput,
  type BotRpcMethod,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession as Session } from "../auth/EnvironmentAuth.ts";
import { isInteractiveSession } from "../auth/SessionStore.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { BotAdmission } from "./BotAdmission.ts";
import type { Home } from "./BotChatHome.ts";
import { BotChatRuntime } from "./BotChatRuntime.ts";
import { BotDecisions } from "./BotDecisions.ts";
import { BotMemoryControls } from "./BotMemoryControls.ts";
import { BotExecutionPolicy, isBotMethod } from "./BotPolicy.ts";
import { BotService } from "./BotService.ts";
import { BotStore } from "./BotStore.ts";
import { digest, failure } from "./botMemoryViews.ts";
import { botPage } from "./botPage.ts";

const bounded = (error: { readonly _tag: string }): BotError =>
  error._tag === "BotError" ? (error as BotError) : { _tag: "BotError", reason: "unavailable" };
const decodeSummary = Schema.decodeUnknownEffect(BotInvocationSummary);

const make = Effect.fn("BotViews.make")(function* ({
  scope,
  capabilities: requested,
  currentProviders,
}: Pick<Home, "scope" | "capabilities" | "currentProviders">) {
  const store = yield* BotStore;
  const service = yield* BotService;
  const admission = yield* BotAdmission;
  const decisions = yield* BotDecisions;
  const chat = yield* BotChatRuntime;
  const memory = yield* BotMemoryControls;
  const sql = yield* SqlClient.SqlClient;
  const home = store.home;
  const authority = (yield* OrchestratorV2).botAuthority;
  const capabilities =
    authority.enforces(yield* BotExecutionPolicy) &&
    requested?.version === 1 &&
    requested.core &&
    requested.privateMemory &&
    requested.ownerLinks &&
    requested.nativeDecisions
      ? requested
      : undefined;
  const supports = (method: BotRpcMethod) =>
    capabilities?.core === true && supportsBotMethod(capabilities, method);
  const authorize: typeof service.policy.authorize = Effect.fn("BotViews.authorize")(
    function* (session, call) {
      if (!supports(call.method)) return yield* failure("capability_missing");
      if (
        call.method === WS_METHODS.botsSend ||
        call.method === WS_METHODS.botsRetry ||
        call.method === WS_METHODS.botsDirectOwner ||
        call.method === WS_METHODS.botsDecide
      ) {
        yield* admission.checkIntake();
        yield* admission.requireIntake;
      }
      if (
        call.method === WS_METHODS.botsReceipt &&
        call.input &&
        typeof call.input === "object" &&
        "method" in call.input &&
        typeof call.input.method === "string" &&
        (!isBotMethod(call.input.method) || !supports(call.input.method))
      )
        return yield* failure("capability_missing");
      return yield* (
        call.method === WS_METHODS.botsDecide ? decisions.policy : service.policy
      ).authorize(session, call);
    },
  );

  const profile = Effect.fn("BotViews.profile")(function* (session: Session, input: BotGetInput) {
    yield* admission.checkIntake();
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const actor = yield* authorize(session, { method: WS_METHODS.botsGet, input });
        const profile = yield* service.get(session, input);
        const access = yield* scope(profile.ref, actor.principalId);
        if (!access) return yield* failure("source_denied");
        const resource = profile.resources.memory;
        const edit = { ...input, expectedRevision: profile.revision, commandId: "check" };
        const scopeInput = {
          ...input,
          generation: resource.generation,
          expectedRevision: resource.revision,
        };
        const operation = { ...scopeInput, commandId: "check" };
        const fact = { ...operation, factId: "check", factRevision: 1 };
        const confirmed = { ...operation, confirmationDigest: "check" };
        const preview =
          (profile.state === "draft" || profile.state === "paused") &&
          profile.allowedActions.includes(WS_METHODS.botsPreview)
            ? yield* service.preview(session, { ...input, expectedRevision: profile.revision })
            : undefined;
        const actions = yield* service.allowedActions(session, [
          ...(profile.state !== "archived"
            ? [{ method: WS_METHODS.botsUpdate, input: { ...edit, patch: { name: profile.name } } }]
            : []),
          ...(preview?.health === "ready"
            ? [
                {
                  method: WS_METHODS.botsSetState,
                  input: { ...edit, state: "active", previewDigest: preview.previewDigest },
                },
              ]
            : []),
          { method: WS_METHODS.botsListInvocations, input },
          { method: WS_METHODS.botsListOwners, input },
          ...(supports(WS_METHODS.botsMemoryList)
            ? [
                { method: WS_METHODS.botsMemoryList, input: scopeInput },
                { method: WS_METHODS.botsMemoryGet, input: { ...scopeInput, factId: "check" } },
                ...(isInteractiveSession(session)
                  ? [
                      { method: WS_METHODS.botsMemorySave, input: { ...operation, text: "check" } },
                      { method: WS_METHODS.botsMemoryEdit, input: { ...fact, text: "check" } },
                      { method: WS_METHODS.botsMemoryRetire, input: fact },
                      { method: WS_METHODS.botsMemoryReactivate, input: fact },
                      {
                        method: WS_METHODS.botsMemorySetPolicy,
                        input: {
                          ...operation,
                          learning: resource.learning,
                          recall: resource.recall,
                        },
                      },
                      { method: WS_METHODS.botsMemoryConfirm, input: operation },
                      { method: WS_METHODS.botsMemoryExport, input: operation },
                      { method: WS_METHODS.botsMemoryClear, input: confirmed },
                      {
                        method: WS_METHODS.botsMemoryPurge,
                        input: {
                          ...confirmed,
                          generations: [resource.generation],
                          managedBackups: true,
                        },
                      },
                      {
                        method: WS_METHODS.botsMemoryRestore,
                        input: { ...confirmed, archiveId: "check" },
                      },
                      { method: WS_METHODS.botsMemoryProvisionEmpty, input: operation },
                    ]
                  : []),
              ]
            : []),
          ...(profile.state === "archived"
            ? [{ method: WS_METHODS.botsSetState, input: { ...edit, state: "paused" } }]
            : []),
          ...(profile.state === "active"
            ? [
                {
                  method: WS_METHODS.botsSend,
                  input: { ...input, commandId: "check", conversation: "new", text: "check" },
                },
                {
                  method: WS_METHODS.botsSetState,
                  input: { ...edit, state: "paused" },
                },
              ]
            : []),
        ]);
        const accepting = yield* Effect.isSuccess(admission.requireIntake);
        return {
          ...profile,
          audienceId: access.audienceId,
          allowedActions: [...profile.allowedActions, ...actions.map((a) => a.method)].filter(
            (method) =>
              supports(method) &&
              (accepting ||
                (method !== WS_METHODS.botsSend &&
                  method !== WS_METHODS.botsDirectOwner &&
                  method !== WS_METHODS.botsRetry)),
          ),
        };
      }),
    );
  }, Effect.mapError(bounded));

  const activity = Effect.fn("BotViews.activity")(
    function* (session: Session, input: BotPageInput) {
      const { botId, cursor } = input;
      const ref = { homeEnvironmentId: home, botId };
      const { principalId } = yield* authorize(session, {
        method: WS_METHODS.botsListInvocations,
        input,
        target: ref,
      });
      const access = yield* scope(ref, principalId);
      if (!access) return yield* failure("source_denied");
      const sequence = yield* store.watermark(botId);
      const stamp = digest([principalId, ref, access, sequence]);
      const before = cursor ? Number(cursor.split(".")[1]) : Number.MAX_SAFE_INTEGER;
      if (
        cursor &&
        (cursor !== stamp + "." + String(before) || !Number.isSafeInteger(before) || before <= 0)
      )
        return yield* failure("revision_conflict");
      const rows = yield* sql<{ ordinal: number; receivedAt: number; reason: string | null }>`
      SELECT i.ordinal,i.invocation_id AS invocationId,i.conversation_id AS conversationId,i.generation,
        i.revision,json_extract(i.binding_json,'$.source') AS source,i.status,i.reason,i.received_at AS receivedAt
      FROM bot_invocations i JOIN bot_conversations c USING(home_id,bot_id,conversation_id,generation)
      WHERE i.home_id=${home} AND i.bot_id=${botId} AND i.principal_id=${principalId}
        AND c.audience_id=${access.audienceId} AND ${sql.in("c.project_id", access.projects)}
        AND c.closed=0 AND i.ordinal<${before} ORDER BY i.ordinal DESC LIMIT 26`;
      const items = yield* Effect.forEach(rows.slice(0, 25), ({ reason, receivedAt, ...row }) =>
        decodeSummary({
          ...row,
          ref,
          receivedAt: DateTime.formatIso(DateTime.makeUnsafe(receivedAt)),
          ...(reason ? { reason } : {}),
        }),
      );
      return botPage(
        sequence,
        items,
        rows.length > 25,
        (n) => stamp + "." + String(rows[n - 1]!.ordinal),
      );
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const snapshot = Effect.fn("BotViews.snapshot")(function* (
    session: Session,
    input: BotListInput,
  ) {
    const method = WS_METHODS.botsList;
    const actor = yield* authorize(session, { method, input });
    const totals = { active: 0, queued: 0, pendingDecisions: 0, problems: 0 };
    const pending = supports(WS_METHODS.botsInbox)
      ? yield* decisions.pending(session, {}).pipe(
          Effect.map((p) => p.visible),
          Effect.orElseSucceed(() => []),
        )
      : [];
    const counts = new Map<
      BotId,
      { queued: number; pendingDecisions: number; openWork: boolean; stopping: boolean }
    >();
    const versions: string[] = [String(yield* Effect.isSuccess(admission.requireIntake))];
    for (const head of yield* store.heads(false)) {
      const { botId } = head;
      const target = { homeEnvironmentId: home, botId };
      if (!(yield* Effect.isSuccess(authorize(session, { method, input, target })))) continue;
      const access = yield* scope(target, actor.principalId);
      const [work] = access
        ? yield* sql<{ queued: number; active: number; stopping: number }>`
        SELECT COUNT(*) FILTER(WHERE status IN ('queued','held')) AS queued,
         COUNT(i.lease_owner) AS active, COUNT(*) FILTER(WHERE status='stopping') AS stopping
        FROM bot_invocations i JOIN bot_conversations c USING(home_id,bot_id,conversation_id,generation)
        WHERE i.home_id=${home} AND i.bot_id=${botId} AND i.principal_id=${actor.principalId}
        AND c.audience_id=${access.audienceId} AND ${sql.in("c.project_id", access.projects)}
        AND c.closed=0 AND (i.status IN ('queued','held','stopping') OR i.lease_owner IS NOT NULL)`
        : [];
      const queued = work?.queued ?? 0;
      const pendingDecisions = pending.filter((item) => item.ref.botId === botId).length;
      counts.set(botId, {
        queued,
        pendingDecisions,
        openWork: !!work?.active,
        stopping: !!work?.stopping,
      });
      totals.active += work?.active ?? 0;
      totals.queued += queued;
      totals.pendingDecisions += pendingDecisions;
      const { definition } = yield* store.get(botId, head.activeRevision ?? head.revision);
      const health = yield* service.inspect(actor.principalId, definition);
      if (health.health !== "ready") totals.problems++;
      const rights = yield* service.resolve(actor.principalId, method, input, target);
      const profileGrant = yield* service.resolve(
        actor.principalId,
        WS_METHODS.botsGet,
        { botId },
        target,
      );
      versions.push(digest([head, access ?? null, rights ?? null, profileGrant ?? null, health]));
    }
    return { totals, counts, stamp: digest([actor, versions, pending, totals]) };
  }, Effect.mapError(bounded));

  const list = Effect.fn("BotViews.list")(
    function* (session: Session, input: BotListInput) {
      return yield* service.list(session, input, (yield* snapshot(session, input)).counts);
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  const counts = Effect.fn("BotViews.counts")(
    function* (session: Session, input: BotListInput) {
      yield* authorize(session, { method: WS_METHODS.botsCounts, input });
      return (yield* snapshot(session, {})).totals;
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );

  // Keep only the latest authorized projection. A lost window or server restart requires a reset.
  const cursors = new Map<string, { sequence: number; stamp: string }>();
  const sample = Effect.fn("BotViews.sample")(
    function* (session: Session, input: BotSubscribeInput) {
      const actor = yield* authorize(session, { method: WS_METHODS.botsSubscribe, input });
      const badge = input.view === "counts";
      if (badge) yield* authorize(session, { method: WS_METHODS.botsCounts, input: {} });
      const { totals, stamp } = yield* snapshot(session, {});
      const key = digest([actor.principalId, badge]);
      const previous = cursors.get(key);
      const next = badge ? digest(totals) : stamp;
      const sequence =
        previous?.stamp === next && previous.sequence >= input.afterSequence
          ? previous.sequence
          : Math.max(previous?.sequence ?? 0, input.afterSequence) + 1;
      if (cursors.size >= 256 && !previous) cursors.delete(cursors.keys().next().value!);
      cursors.set(key, { sequence, stamp: next });
      return badge
        ? ({ kind: "counts", sequence, ...totals } as const)
        : ({ kind: "reset", sequence } as const);
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );
  const subscribe = (
    session: Session,
    input: BotSubscribeInput,
  ): Stream.Stream<BotChange, BotError> =>
    Stream.suspend(() => {
      let afterSequence = input.afterSequence;
      return Stream.fromEffectSchedule(
        Effect.suspend(() => sample(session, { ...input, afterSequence })),
        Schedule.spaced("2 seconds"),
      ).pipe(
        Stream.filter((change) => change.sequence > afterSequence),
        Stream.tap((change) =>
          Effect.sync(() => {
            afterSequence = change.sequence;
          }),
        ),
      );
    });
  return {
    capabilities,
    currentProviders,
    policy: { ...service.policy, authorize },
    profile,
    list,
    counts,
    activity,
    subscribe,
    service,
    decisions,
    chat,
    memory,
  };
});

export class BotViews extends Context.Service<BotViews, Effect.Success<ReturnType<typeof make>>>()(
  "deva/bots/BotViews",
) {}
export const layer = (options: Pick<Home, "scope" | "capabilities" | "currentProviders">) =>
  Layer.effect(BotViews, make(options));

export const negotiate = Effect.fn("BotViews.negotiate")(function* (session: Session, url: URL) {
  if (
    !isInteractiveSession(session) ||
    !session.scopes.includes(AuthOrchestrationReadScope) ||
    !url.searchParams
      .get(CLIENT_CAPABILITIES_QUERY_PARAM)
      ?.split(",")
      .includes(PRIVATE_BOTS_CAPABILITY)
  )
    return;
  const views = yield* Effect.serviceOption(BotViews);
  if (views._tag === "None" || !views.value.capabilities?.core || !views.value.currentProviders)
    return;
  const providers = yield* views.value.currentProviders;
  if (providers?.length)
    return { ...views.value, capabilities: { ...views.value.capabilities, providers } };
});

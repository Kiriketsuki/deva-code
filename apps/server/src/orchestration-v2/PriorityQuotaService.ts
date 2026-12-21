import {
  FallbackRerouteEvent,
  GroupPriorityEntry,
  type PriorityQuotaSetGroupPriorityInput,
  type PriorityQuotaStateSnapshot,
  type ServerSettingsError,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as ServerSettings from "../serverSettings.ts";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";

type ReadError = SqlError | Schema.SchemaError;
type StateError = ReadError | ServerSettingsError;

export class PriorityQuotaService extends Context.Service<
  PriorityQuotaService,
  {
    readonly streamChanges: Stream.Stream<void>;
    readonly getState: () => Effect.Effect<PriorityQuotaStateSnapshot, StateError>;
    readonly subscribe: () => Stream.Stream<PriorityQuotaStateSnapshot, StateError>;
    readonly setGroupPriority: (
      input: PriorityQuotaSetGroupPriorityInput,
    ) => Effect.Effect<void, SqlError>;
    readonly listGroupPriorities: () => Effect.Effect<ReadonlyArray<GroupPriorityEntry>, ReadError>;
    readonly recordRerouteEvent: (event: FallbackRerouteEvent) => Effect.Effect<void, SqlError>;
    readonly linkRerouteDecision: (
      eventId: string,
      decisionId: string,
    ) => Effect.Effect<void, SqlError>;
    readonly markRerouteApplied: (
      eventId: string,
      decisionId?: string,
    ) => Effect.Effect<boolean, SqlError>;
    readonly dismissRerouteEvent: (eventId: string) => Effect.Effect<boolean, SqlError>;
    readonly getRerouteEvent: (
      eventId: string,
    ) => Effect.Effect<FallbackRerouteEvent | null, ReadError>;
  }
>()("deva/orchestration-v2/PriorityQuotaService") {}

const decodeEvents = Schema.decodeUnknownEffect(Schema.Array(FallbackRerouteEvent));
const decodePriorities = Schema.decodeUnknownEffect(Schema.Array(GroupPriorityEntry));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const health = yield* QuotaHealthService.QuotaHealthService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const changes = yield* PubSub.sliding<void>(1);
  const notify = PubSub.publish(changes, undefined);

  const listGroupPriorities = Effect.fn("PriorityQuotaService.listGroupPriorities")(function* (
    limit?: number,
  ) {
    return yield* decodePriorities(
      yield* sql`
      SELECT scope_kind AS scopeKind, scope_id AS scopeId, parent_group_id AS parentGroupId,
             priority, updated_at AS updatedAt
      FROM priority_quota_group_priorities ORDER BY scope_kind, scope_id LIMIT ${limit ?? -1}
    `,
    );
  });
  const setGroupPriority = Effect.fn("PriorityQuotaService.setGroupPriority")(function* (
    input: PriorityQuotaSetGroupPriorityInput,
  ) {
    if (input.priority === null) {
      yield* sql`DELETE FROM priority_quota_group_priorities
        WHERE scope_kind = ${input.scopeKind} AND scope_id = ${input.scopeId}`;
    } else {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO priority_quota_group_priorities (scope_kind,scope_id,parent_group_id,priority,updated_at)
        VALUES (${input.scopeKind},${input.scopeId},${input.parentGroupId ?? null},${input.priority},${now})
        ON CONFLICT(scope_kind,scope_id) DO UPDATE SET
          priority = excluded.priority, parent_group_id = excluded.parent_group_id, updated_at = excluded.updated_at
      `;
    }
    yield* notify;
  });
  const selectEvents = sql`
    SELECT event_id AS id, thread_id AS threadId, run_id AS runId,
           from_provider_instance_id AS fromProviderInstanceId, from_model AS fromModel,
           to_provider_instance_id AS toProviderInstanceId, to_model AS toModel,
           quota_kind AS quotaKind, mode, status, reason, decision_id AS decisionId, created_at AS createdAt
    FROM priority_quota_reroute_events
  `;
  const getRerouteEvent = Effect.fn("PriorityQuotaService.getRerouteEvent")(function* (
    eventId: string,
  ) {
    const rows = yield* decodeEvents(yield* sql`${selectEvents} WHERE event_id = ${eventId}`);
    return rows[0] ?? null;
  });
  const recordRerouteEvent = Effect.fn("PriorityQuotaService.recordRerouteEvent")(function* (
    event: FallbackRerouteEvent,
  ) {
    const rows = yield* sql`
      INSERT INTO priority_quota_reroute_events
        (event_id, thread_id, run_id, from_provider_instance_id, from_model, to_provider_instance_id, to_model,
         quota_kind, mode, status, reason, decision_id, created_at)
      VALUES (${event.id}, ${event.threadId}, ${event.runId}, ${event.fromProviderInstanceId}, ${event.fromModel},
        ${event.toProviderInstanceId}, ${event.toModel}, ${event.quotaKind}, ${event.mode}, ${event.status},
        ${event.reason}, ${event.decisionId}, ${event.createdAt})
      ON CONFLICT(event_id) DO NOTHING RETURNING event_id
    `;
    if (rows.length) yield* notify;
  });
  const transition = Effect.fn("PriorityQuotaService.transition")(function* (
    id: string,
    status: "applied" | "dismissed",
    decisionId?: string,
  ) {
    const rows = yield* sql`
      UPDATE priority_quota_reroute_events SET status = ${status}, decision_id = COALESCE(${decisionId ?? null}, decision_id)
      WHERE event_id = ${id} AND status = 'suggested' RETURNING event_id
    `;
    if (rows.length) yield* notify;
    return rows.length > 0;
  });
  const getState = Effect.fn("PriorityQuotaService.getState")(function* () {
    const providers = yield* health.getSnapshots;
    const crunchPolicy = (yield* settings.getSettings).quotaCrunchPolicy;
    const groupPriorities = yield* listGroupPriorities(500);
    const recentReroutes = yield* decodeEvents(
      yield* sql`${selectEvents} ORDER BY created_at DESC, event_id DESC LIMIT 20`,
    );
    return {
      providers,
      crunchActive: providers.some((p) => p.crunchActive),
      crunchPolicy,
      groupPriorities,
      recentReroutes,
      updatedAt: DateTime.formatIso(yield* DateTime.now),
    };
  });
  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Register before the initial read so a concurrent write cannot be lost.
        const subscription = yield* PubSub.subscribe(changes);
        const updates = Stream.mergeAll(
          [
            Stream.fromSubscription(subscription),
            health.streamChanges,
            settings.streamChanges.pipe(Stream.as(undefined)),
          ],
          { concurrency: "unbounded" },
        );
        return Stream.concat(
          Stream.fromEffect(getState()),
          updates.pipe(Stream.mapEffect(() => getState())),
        ).pipe(
          Stream.changesWith(
            ({ updatedAt: _a, ...a }, { updatedAt: _b, ...b }) =>
              JSON.stringify(a) === JSON.stringify(b),
          ),
        );
      }),
    );
  return PriorityQuotaService.of({
    streamChanges: Stream.fromPubSub(changes),
    getState,
    subscribe,
    setGroupPriority,
    listGroupPriorities,
    recordRerouteEvent,
    getRerouteEvent,
    linkRerouteDecision: Effect.fn("PriorityQuotaService.linkRerouteDecision")(
      function* (id, decisionId) {
        yield* sql`UPDATE priority_quota_reroute_events SET decision_id = ${decisionId}
        WHERE event_id = ${id} AND status = 'applied'`;
        yield* notify;
      },
    ),
    markRerouteApplied: Effect.fn("PriorityQuotaService.markRerouteApplied")((id, decisionId) =>
      transition(id, "applied", decisionId),
    ),
    dismissRerouteEvent: Effect.fn("PriorityQuotaService.dismissRerouteEvent")((id) =>
      transition(id, "dismissed"),
    ),
  });
});

export const layer = Layer.effect(PriorityQuotaService, make);

// oxlint-disable effecttsgo/node-builtin-import -- Bind opaque cursors and citations to one authorized view.
import * as NodeCrypto from "node:crypto";

import { botPage } from "./botPage.ts";
import {
  BotFactDetail,
  RunId,
  WS_METHODS,
  type BotError,
  type BotExecutionContext,
  type BotFact,
  type BotFactId,
  type BotFacts,
  type BotInvocationId,
  type BotMemoryGetInput,
  type BotMemoryListInput,
  BotPrincipalId,
  type BotStoreId,
  type ProjectId,
} from "@deva/contracts";
import { stableStringify } from "@deva/shared/relaySigning";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type * as BotLearning from "./BotLearning.ts";
import { BotMemory } from "./BotMemory.ts";
import * as BotPolicy from "./BotPolicy.ts";
import { BotStore } from "./BotStore.ts";

type Session = AuthenticatedSession;
type Access = Pick<Parameters<typeof BotLearning.layer>[0], "scope" | "resolve">;
export interface ViewSource extends Access {
  // Only the home admission ledger can bind a private invocation to the operator.
  invocation: (
    principal: BotPrincipalId,
    id: BotInvocationId,
  ) => Effect.Effect<
    | {
        context: BotExecutionContext;
        storeId: BotStoreId;
        grantRevision: number;
      }
    | undefined,
    BotError
  >;
  canReadRun: (principal: BotPrincipalId, run: RunId) => Effect.Effect<boolean, BotError>;
}

interface Row {
  status: BotFact["status"];
  source_revision: number | null;
  fact_id: BotFactId;
  revision: number;
  text: string;
  project_id: ProjectId | null;
  source_kind: BotFact["sourceKind"];
  source_id: string;
  expires_at: string | null;
  updated_at: string;
}

const decode = Schema.decodeUnknownEffect(BotFactDetail);
export const digest = (input: unknown) =>
  NodeCrypto.createHash("sha256").update(stableStringify(input)).digest("hex");
export const failure = (reason: BotError["reason"]) =>
  Effect.fail({ _tag: "BotError", reason } as const);
export const bounded = (error: { readonly _tag: string }): BotError =>
  error._tag === "BotError"
    ? (error as BotError)
    : { _tag: "BotError", reason: "memory_unavailable" };

export const makeViews = Effect.fn("BotMemoryViews.make")(function* (source: ViewSource) {
  const sql = yield* SqlClient.SqlClient;
  const memory = yield* BotMemory;
  const store = yield* BotStore;
  const policy = yield* BotPolicy.make(source);

  const access = Effect.fn("BotMemoryViews.access")(function* (
    session: Session,
    input: BotMemoryListInput | BotMemoryGetInput,
  ) {
    const target = { homeEnvironmentId: store.home, botId: input.botId };
    const method = "factId" in input ? WS_METHODS.botsMemoryGet : WS_METHODS.botsMemoryList;
    const { principalId } = yield* policy.authorize(session, { method, input, target });
    const grant = yield* source.scope(target, principalId);
    if (!grant) return yield* failure("source_denied");
    const head = yield* store.get(input.botId);
    const { definition } = yield* store.get(input.botId, head.activeRevision ?? head.revision);
    const resource = definition.resources.memory;
    if (resource.generation !== input.generation || resource.revision !== input.expectedRevision)
      return yield* failure("revision_conflict");
    if (!(yield* memory.assigned(definition))) return yield* failure("memory_unavailable");
    const projects = grant.projects.filter((id) => definition.allowedProjects.includes(id));
    const stamp = digest([principalId, target, resource, grant, head.epoch, head.revision]);
    return { principalId, resource, grant, projects, stamp, head };
  });

  type View = Effect.Success<ReturnType<typeof access>>;
  const visible = (
    view: View,
    now: DateTime.Utc,
  ) => sql`home_id=${store.home} AND bot_id=${view.head.botId}
    AND store_id=${view.resource.storeId} AND generation=${view.resource.generation}
    AND audience_id=${view.grant.audienceId} AND sensitivity='private'
    AND (project_id IS NULL ${view.projects.length ? sql`OR ${sql.in("project_id", view.projects)}` : sql``})
    AND (expires_at IS NULL OR julianday(expires_at)>julianday(${DateTime.formatIso(now)}))`;
  const permittedRun = Effect.fn("BotMemoryViews.permittedRun")(function* (view: View, row: Row) {
    if (row.source_kind !== "private_auto") return undefined;
    const id = RunId.make(row.source_id);
    return (yield* source.canReadRun(view.principalId, id)) ? id : undefined;
  });
  const detail = Effect.fn("BotMemoryViews.detail")(function* (view: View, row: Row) {
    const run = yield* permittedRun(view, row);
    return yield* decode({
      factId: row.fact_id,
      generation: view.resource.generation,
      revision: row.revision,
      sourceKind: row.source_kind,
      ...(run
        ? {
            sourceRunId: run,
            ...(row.source_revision ? { sourceRevision: row.source_revision } : {}),
          }
        : {}),
      audienceId: view.grant.audienceId,
      ...(row.project_id ? { projectId: row.project_id } : {}),
      sensitivity: "private",
      status: row.status,
      updatedAt: row.updated_at,
      text: row.text,
      ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    });
  });
  const verify = Effect.fn("BotMemoryViews.verify")(function* (
    session: Session,
    input: BotMemoryListInput | BotMemoryGetInput,
  ) {
    yield* access(session, input);
    yield* memory.openExisting(input.botId);
  });
  const list = Effect.fn("BotMemoryViews.list")(function* (
    session: Session,
    input: BotMemoryListInput,
  ) {
    if ("factId" in input) return yield* failure("invalid_input");
    yield* verify(session, input);
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const view = yield* access(session, input);
        const { sourceRunId, includeRetired } = input;
        if (sourceRunId && !(yield* source.canReadRun(view.principalId, sourceRunId)))
          return yield* failure("source_denied");
        if (includeRetired) {
          const principal = yield* policy.authorize(session, {
            method: WS_METHODS.botsMemoryReactivate,
            target: view.head.definition.ref,
            input: {
              botId: input.botId,
              expectedRevision: input.expectedRevision,
              generation: input.generation,
              commandId: "check",
              factId: "check",
              factRevision: 1,
            },
          });
          if (principal.kind !== "nativeHuman") return yield* failure("source_denied");
        }
        const snapshot = digest([
          view.stamp,
          sourceRunId ?? null,
          !!includeRetired,
          yield* store.watermark(input.botId),
        ]);
        const [stamp, after] = input.cursor?.split(":") ?? [];
        if (input.cursor && (stamp !== snapshot || !after || input.cursor !== stamp + ":" + after))
          return yield* failure("revision_conflict");
        const fromRun = sourceRunId
          ? sql`AND source_kind='private_auto' AND source_id=${sourceRunId}`
          : sql``;
        const [failureRow] = yield* sql`SELECT 1 FROM bot_fact_intents
          WHERE home_id=${store.home} AND bot_id=${input.botId} AND store_id=${view.resource.storeId}
          AND generation=${input.generation} AND audience_id=${view.grant.audienceId}
          AND principal_id=${view.principalId} AND status IN ('failed','quarantined')
          AND (project_id IS NULL ${view.projects.length ? sql`OR ${sql.in("project_id", view.projects)}` : sql``})
          ${fromRun} LIMIT 1`;
        const rows =
          yield* sql<Row>`SELECT *,json_extract(evidence_json,'$.messageRevision') AS source_revision FROM bot_fact_current WHERE ${visible(view, yield* DateTime.now)}
        ${includeRetired ? sql`` : sql`AND status='active'`} ${fromRun}
        AND fact_id>${after ?? ""} ORDER BY fact_id LIMIT 21`;
        const items: BotFact[] = [];
        for (const row of rows.slice(0, 20)) {
          const { text: _text, ...summary } = yield* detail(view, row);
          items.push(summary);
        }
        return botPage(
          view.head.epoch,
          items,
          rows.length > 20,
          (n) => snapshot + ":" + rows[n - 1]!.fact_id,
          true,
          failureRow ? { saveFailed: true } : {},
        ) satisfies BotFacts;
      }),
    );
  }, Effect.mapError(bounded));
  const get = Effect.fn("BotMemoryViews.get")(function* (
    session: Session,
    input: BotMemoryGetInput,
  ) {
    yield* verify(session, input);
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const view = yield* access(session, input);
        const [row] =
          yield* sql<Row>`SELECT *,json_extract(evidence_json,'$.messageRevision') AS source_revision FROM bot_fact_data WHERE ${visible(view, yield* DateTime.now)} AND fact_id=${input.factId}`;
        if (!row) return yield* failure("not_found");
        return yield* detail(view, row);
      }),
    );
  }, Effect.mapError(bounded));

  const bind = Effect.fn("BotMemoryViews.bind")(function* (session: Session, id: BotInvocationId) {
    const lease = yield* source.invocation(BotPrincipalId.make(session.sessionId), id);
    if (!lease) return yield* failure("source_denied");
    const { context: c } = lease;
    const view = yield* access(session, {
      botId: c.ref.botId,
      generation: c.memoryGeneration,
      expectedRevision: (yield* store.get(c.ref.botId)).definition.resources.memory.revision,
    });
    const now = yield* DateTime.now;
    if (
      c.invocationId !== id ||
      c.ref.homeEnvironmentId !== store.home ||
      (c.source !== "web" && c.source !== "mobile") ||
      c.audienceId !== view.grant.audienceId ||
      lease.grantRevision !== view.grant.grantRevision ||
      lease.storeId !== view.resource.storeId ||
      c.epoch !== view.head.epoch ||
      c.revision !== view.head.activeRevision ||
      view.head.state !== "active" ||
      !view.resource.recall ||
      !view.projects.includes(c.target.projectId) ||
      !DateTime.isGreaterThan(c.expiresAt, now)
    )
      return yield* failure("source_denied");
    const scoped = { ...view, projects: [c.target.projectId] };
    const binding = digest([view.stamp, c]);
    const [stale] = yield* sql`SELECT 1 FROM bot_memory_citations
      WHERE store_id=${lease.storeId} AND invocation_id=${id}
        AND (binding<>${binding} OR NOT EXISTS (
          SELECT 1 FROM bot_fact_data WHERE ${visible(scoped, now)}
          AND fact_id=bot_memory_citations.fact_id AND revision=bot_memory_citations.revision
        )) LIMIT 1`;
    if (stale) return yield* failure("policy_changed");
    return { ...scoped, binding };
  });

  const openView = Effect.fn("BotMemoryViews.openView")(function* (
    session: Session,
    id: BotInvocationId,
    expected?: BotExecutionContext,
  ) {
    const initial = yield* sql.withTransaction(bind(session, id));
    if (expected && digest([initial.stamp, expected]) !== initial.binding)
      return yield* failure("source_denied");
    const { storeId } = initial.resource;
    // Admission, resume and release can check this fence in their own SQL transaction.
    const validateFence = Effect.fn("BotMemoryViews.validateFence")(function* () {
      const view = yield* bind(session, id);
      if (view.binding !== initial.binding) return yield* failure("policy_changed");
      return view;
    }, Effect.mapError(bounded));
    const checked = Effect.fn("BotMemoryViews.checked")(function* <A, E>(
      use: (v: typeof initial) => Effect.Effect<A, E>,
    ) {
      yield* memory.openExisting(initial.head.botId);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          return yield* use(yield* validateFence());
        }),
      );
    });
    const read = Effect.fn("BotMemoryViews.read")(function* (
      kind: "index" | "lookup",
      query: string,
    ) {
      if (query.length > 256 || (kind === "lookup" && !query.trim()))
        return yield* failure("invalid_input");
      return yield* checked((view) =>
        Effect.gen(function* () {
          const [used] = yield* sql<{
            bytes: number;
            hits: number;
          }>`SELECT COALESCE(sum(bytes),0) AS bytes,count(*) AS hits
          FROM bot_memory_citations WHERE store_id=${storeId} AND invocation_id=${id} AND kind=${kind}`;
          const remaining = 5 - used!.hits;
          const budget = (kind === "index" ? 1600 : 4096) - used!.bytes;
          if (remaining <= 0 || budget <= 2) return "[]";
          const rows =
            yield* sql<Row>`SELECT * FROM bot_fact_data WHERE ${visible(view, yield* DateTime.now)}
          AND instr(lower(text),lower(${query}))>0
          AND fact_id NOT IN (SELECT fact_id FROM bot_memory_citations WHERE store_id=${storeId} AND invocation_id=${id} AND kind=${kind})
          ORDER BY project_id IS NULL, instr(lower(text),lower(${query})), updated_at DESC,fact_id LIMIT ${remaining}`;
          const hits: string[] = [];
          let bytes = 2;
          for (const row of rows) {
            const hit = stableStringify({
              factId: row.fact_id,
              revision: row.revision,
              data: kind === "index" ? Array.from(row.text).slice(0, 80).join("") : row.text,
            });
            const size = Buffer.byteLength(hit) + (hits.length ? 1 : 0);
            if (bytes + size > budget) break;
            const sourceId = yield* permittedRun(view, row);
            yield* sql`INSERT INTO bot_memory_citations
            (store_id,invocation_id,binding,fact_id,revision,sensitivity,source_run_id,expires_at,kind,bytes)
            VALUES(${storeId},${id},${view.binding},${row.fact_id},${row.revision},'private',${sourceId ?? null},
            ${row.expires_at},${kind},${size + (hits.length ? 0 : 2)})`;
            hits.push(hit);
            bytes += size;
          }
          return "[" + hits.join(",") + "]";
        }),
      );
    }, Effect.mapError(bounded));
    const memoryUsed = Effect.fn("BotMemoryViews.memoryUsed")(function* () {
      return yield* checked((view) =>
        Effect.gen(function* () {
          const rows =
            yield* sql<Row>`SELECT * FROM bot_fact_data WHERE ${visible(view, yield* DateTime.now)}
          AND (fact_id,revision) IN (SELECT fact_id,revision FROM bot_memory_citations WHERE store_id=${storeId}
            AND invocation_id=${id} AND binding=${view.binding}) ORDER BY fact_id`;
          return yield* Effect.forEach(rows, (row) =>
            detail(view, row).pipe(Effect.map(({ text: _text, ...fact }) => fact)),
          );
        }),
      );
    }, Effect.mapError(bounded));
    const validate = Effect.fn("BotMemoryViews.validate")(function* () {
      yield* checked(() => Effect.void);
    }, Effect.mapError(bounded));
    yield* validate();
    return {
      validate,
      validateFence: () => validateFence().pipe(Effect.asVoid),
      memoryUsed,
      contextIndex: () => read("index", ""),
      lookup: (query: string) => read("lookup", query),
    };
  }, Effect.mapError(bounded));

  return { list, get, openView, visible, access };
});

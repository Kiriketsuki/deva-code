import { type BotId, type BotStoreId, type EnvironmentId, WS_METHODS } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { maxEvents, type PolicyRow, type openArchive } from "./botMemoryArchive.ts";
import { failure } from "./botMemoryViews.ts";

type Store = { storeId: BotStoreId; generation: number };
export const makeArchiveLedger = Effect.fn("BotArchiveLedger.make")(function* (
  home: EnvironmentId,
) {
  const sql = yield* SqlClient.SqlClient;
  const lineage = Effect.fn("BotArchiveLedger.lineage")(function* (botId: BotId, store: Store) {
    const [valid] = yield* sql`WITH RECURSIVE lineage(store_id,generation,parent) AS (
     SELECT store_id,generation,restored_from FROM bot_memory_provisions
      WHERE home_id=${home} AND bot_id=${botId} AND store_id=${store.storeId} AND generation=${store.generation}
     UNION ALL
     SELECT p.store_id,p.generation,p.restored_from FROM bot_memory_provisions p JOIN lineage l
       ON p.store_id=l.parent AND p.generation<l.generation WHERE p.home_id=${home} AND p.bot_id=${botId}
    )
    SELECT 1 FROM lineage WHERE parent IS NULL AND NOT EXISTS (
      SELECT 1 FROM lineage l JOIN bot_memory_revocations r ON r.store_id=l.store_id
        OR (r.home_id=${home} AND r.bot_id=${botId} AND r.generation=l.generation)
    )`;
    if (!valid) return yield* failure("memory_unavailable");
  });
  const owner = Effect.fn("BotArchiveLedger.owner")(function* (botId: BotId, archiveId: string) {
    const [row] =
      yield* sql<Store>`SELECT p.store_id AS storeId,p.generation FROM bot_memory_backups b
   JOIN bot_memory_provisions p USING(store_id) WHERE b.copy_id=${archiveId} AND p.home_id=${home}
    AND p.bot_id=${botId} AND p.stage IS NULL`;
    if (!row) return yield* failure("memory_unavailable");
    yield* lineage(botId, row);
    return { homeEnvironmentId: home, botId, ...row };
  });
  const read = Effect.fn("BotArchiveLedger.read")(function* (botId: BotId, resource: Store) {
    yield* lineage(botId, resource);
    const rows =
      yield* sql<PolicyRow>`SELECT i.event_id,i.event_ts,i.event_digest,i.fact_id,i.revision,
    i.audience_id,i.project_id,i.preference_key,i.source_kind,i.source_id,i.ordinal,i.evidence_json,
    v.sensitivity,v.status,v.changes,v.updated_at,v.expires_at FROM bot_fact_intents i
    LEFT JOIN bot_fact_visibility v USING(store_id,generation,audience_id,fact_id,revision,event_id)
    WHERE i.home_id=${home} AND i.bot_id=${botId} AND i.store_id=${resource.storeId}
    AND i.generation=${resource.generation} AND i.status='saved' ORDER BY i.sequence LIMIT ${maxEvents + 1}`;
    const pending = yield* sql<{ event_digest: string }>`SELECT event_digest FROM bot_fact_intents
   WHERE store_id=${resource.storeId} AND status!='saved' AND event_digest IS NOT NULL LIMIT ${maxEvents + 1}`;
    if (rows.length > maxEvents || pending.length > maxEvents)
      return yield* failure("memory_unavailable");
    return { rows, excluded: new Set(pending.map((row) => row.event_digest)) };
  });
  const stamp = Effect.fn("BotArchiveLedger.stamp")(function* (storeId: BotStoreId) {
    const [row] = yield* sql`SELECT MAX(sequence) AS last,COUNT(*) AS records FROM bot_fact_intents
     WHERE store_id=${storeId} AND status='saved'`;
    return row;
  });
  const publish = Effect.fn("BotArchiveLedger.publish")(function* (
    botId: BotId,
    previous: Store,
    next: Store & { operationId: string },
    identity: string,
    source: BotStoreId,
    archive: ReturnType<typeof openArchive>,
    policyRevision: number,
    revision: number,
    epoch: number,
  ) {
    const [old] = yield* sql<{
      identity: string;
    }>`DELETE FROM bot_memory_assignments WHERE home_id=${home}
    AND bot_id=${botId} AND generation=${previous.generation} RETURNING identity`;
    if (!old) return yield* failure("memory_unavailable");
    yield* sql`UPDATE bot_memory_provisions SET retained_identity=${old.identity} WHERE store_id=${previous.storeId}`;
    const { storeId, generation } = next;
    yield* sql`INSERT INTO bot_memory_provisions(home_id,bot_id,store_id,generation,operation_id,restored_from)
    VALUES(${home},${botId},${storeId},${generation},${next.operationId},${source})`;
    yield* sql`INSERT INTO bot_memory_assignments(home_id,bot_id,generation,identity)
    VALUES(${home},${botId},${generation},${identity})`;
    for (const row of archive.restored) {
      // A restore must never roll a newer correction back to a readable revision.
      let status = row.status;
      let changes = row.changes;
      let updated = row.updated_at;
      let expiry = row.expires_at;
      if (status !== "superseded") {
        const [latest] = yield* sql<
          Pick<PolicyRow, "status" | "revision" | "changes" | "expires_at" | "updated_at">
        >`SELECT v.status,v.revision,v.changes,v.updated_at,v.expires_at
       FROM bot_fact_visibility v JOIN bot_memory_provisions p USING(store_id,generation)
       WHERE p.home_id=${home} AND p.bot_id=${botId} AND v.fact_id=${row.fact_id}
        AND v.audience_id=${row.audience_id} AND v.status!='superseded'
       ORDER BY v.generation DESC LIMIT 1`;
        if (!latest || latest.revision !== row.revision || latest.changes < changes)
          return yield* failure("revision_conflict");
        if (latest.changes > changes) {
          changes = latest.changes;
          updated = latest.updated_at;
        }
        if (latest.status === "retired") status = "retired";
        if (latest.expires_at && (!expiry || latest.expires_at < expiry))
          expiry = latest.expires_at;
      }
      // A terminal imported intent carries evidence, but no source session or replayable command identity.
      yield* sql`INSERT INTO bot_fact_intents
     (home_id,bot_id,store_id,generation,audience_id,source_kind,source_id,ordinal,principal_id,method,
     input_digest,policy_revision,active_revision,epoch,evidence_json,project_id,fact_id,revision,event_id,event_ts,
     event_digest,body,status,preference_key)
     VALUES(${home},${botId},${storeId},${generation},${row.audience_id},${row.source_kind},${row.source_id},
      ${row.ordinal},${row.event_id},${WS_METHODS.botsMemoryRestore},${archive.archiveId},${policyRevision},
      ${revision},${epoch},${row.evidence_json},${row.project_id},${row.fact_id},${row.revision},${row.event_id},
      ${row.event_ts},${row.event_digest},${row.body},'saved',${row.preference_key})`;
      yield* sql`INSERT INTO bot_fact_visibility
     (store_id,generation,audience_id,fact_id,revision,event_id,sensitivity,status,changes,updated_at,expires_at)
     VALUES(${storeId},${generation},${row.audience_id},${row.fact_id},${row.revision},${row.event_id},
      'private',${status},${changes},${updated},${expiry})`;
    }
  });
  return { owner, read, stamp, publish, lineage };
});

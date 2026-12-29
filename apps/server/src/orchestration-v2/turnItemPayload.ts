import { MCP_APP_OUTPUT_KEY } from "@deva/shared/mcpApp";
import type * as SqlClient from "effect/sql/SqlClient";

// Maintenance moves the text of an old tool item into payload_zstd and leaves a short JSON in
// payload_json with only the fields that queries read in SQL. Each query that needs the complete
// text or its length must use these helpers.

const column = (sql: SqlClient.SqlClient, alias: string | undefined, name: string) =>
  sql.literal(alias === undefined ? name : `${alias}.${name}`);

/** The complete stored text of a turn item. NULL when its compressed form is damaged. */
export const fullTurnItemPayload = (sql: SqlClient.SqlClient, alias?: string) => {
  const blob = column(sql, alias, "payload_zstd");
  return sql`iif(${blob} IS NULL, ${column(sql, alias, "payload_json")}, CAST(unzstd(${blob}) AS TEXT))`;
};

/** The length in bytes of the complete text, without expanding it. */
export const turnItemPayloadBytes = (sql: SqlClient.SqlClient, alias?: string) => {
  const payload = column(sql, alias, "payload_json");
  return sql`iif(${column(sql, alias, "payload_zstd")} IS NULL, octet_length(${payload}), json_extract(${payload}, '$.bytes'))`;
};

/** Marks a tool item that can own an attachment. Such an item always keeps its complete text. */
export const hasRenderMarker = (sql: SqlClient.SqlClient, alias: string) => {
  const payload = column(sql, alias, "payload_json");
  return sql`(${payload} LIKE '%htmlRender%'
    OR ${payload} LIKE ${`%${MCP_APP_OUTPUT_KEY}%`}
    OR ${payload} LIKE '%preview_recording_stop%')`;
};

/** Types that hold almost all bytes of the table, and whose text no index or filter reads. */
export const compressibleTypes = (sql: SqlClient.SqlClient) =>
  sql.literal("('command_execution', 'dynamic_tool', 'reasoning', 'file_change')");

// A shorter text frees few pages, but each expansion slows a reader of a long history. A limit of
// 3,500 makes the table a little smaller and doubles that extra time.
const COMPRESS_MIN_BYTES = 8_000;

/** A finished item with a long text that did not change since the given time. */
export const isCompressible = (sql: SqlClient.SqlClient, unchangedSince: string, alias: string) => {
  const of = (name: string) => column(sql, alias, name);
  return sql`(${of("type")} IN ${compressibleTypes(sql)} AND ${of("updated_at")} <= ${unchangedSince}
    AND ${of("status")} IN ('completed', 'failed', 'interrupted', 'cancelled')
    AND ${of("inline_work_output")} = 0 AND ${of("payload_zstd")} IS NULL
    AND octet_length(${of("payload_json")}) >= ${COMPRESS_MIN_BYTES})`;
};

/**
 * Reads the compressed text of each given item that may lose its complete payload_json. It checks
 * every condition again: after a purge, SQLite can give the rowid of a scanned item to a new one.
 */
export const compressTurnItemTexts = (
  sql: SqlClient.SqlClient,
  items: ReadonlyArray<{ readonly id: number; readonly itemId: string }>,
  unchangedSince: string,
) =>
  sql<{ readonly id: number; readonly blob: Uint8Array }>`
    SELECT item.rowid AS id, zstd(CAST(item.payload_json AS BLOB)) AS blob
    FROM orchestration_v2_projection_turn_items AS item
    WHERE item.rowid IN ${sql.in(items.map((item) => item.id))}
      AND item.turn_item_id IN ${sql.in(items.map((item) => item.itemId))}
      AND ${isCompressible(sql, unchangedSince, "item")}
      AND CASE WHEN json_valid(item.payload_json) THEN
        -- Fold planning looks for this one command by its text.
        json_extract(item.payload_json, '$.input') IS NOT 'Preparing workspace'
        AND NOT ${hasRenderMarker(sql, "item")}
      ELSE 0 END
  `;

/**
 * Stores the compressed form. The comparison proves that the text comes back byte for byte, and it
 * refuses a row that changed after the read.
 */
export const compressTurnItem = (sql: SqlClient.SqlClient, id: number, blob: Uint8Array) =>
  sql<{ readonly id: number }>`
    UPDATE orchestration_v2_projection_turn_items
    SET payload_zstd = ${blob},
      payload_json = json_object(
        'bytes', octet_length(payload_json),
        'toolName', json_extract(payload_json, '$.toolName')
      )
    WHERE rowid = ${id} AND payload_zstd IS NULL AND payload_json = CAST(unzstd(${blob}) AS TEXT)
    RETURNING rowid AS id
  `;

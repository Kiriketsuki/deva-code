import { botPage } from "./botPage.ts";
import {
  BotAudit,
  BotDefinition,
  BotReceipt,
  type BotError,
  type BotId,
  type BotPrincipalId,
  type BotReceiptInput,
  type BotReceiptRecord,
  type BotState,
  type EnvironmentId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const unavailable = { _tag: "BotError", reason: "unavailable" } as const;
const conflict = { _tag: "BotError", reason: "revision_conflict" } as const;
const definitionJson = Schema.fromJsonString(BotDefinition);
const receiptJson = Schema.fromJsonString(BotReceipt);
const decodeDefinition = Schema.decodeUnknownEffect(definitionJson);
const encodeDefinition = Schema.encodeEffect(definitionJson);
const decodeReceipt = Schema.decodeUnknownEffect(receiptJson);
const encodeReceipt = Schema.encodeEffect(receiptJson);
const decodeAudit = Schema.decodeUnknownEffect(BotAudit);

interface Head {
  readonly botId: BotId;
  readonly revision: number;
  readonly activeRevision: number | null;
  readonly epoch: number;
  readonly state: BotState;
  readonly updatedAt: string;
}

type Command = BotReceiptInput & { readonly principalId: BotPrincipalId };

export const make = Effect.fn("BotStore.make")(function* (home: EnvironmentId) {
  const sql = yield* SqlClient.SqlClient;

  const heads = Effect.fn("BotStore.heads")(
    function* (activeOnly: boolean) {
      return yield* sql<Head & { changeRevision: number }>`
      SELECT bot_id AS botId, COALESCE((SELECT revision FROM bot_changes c WHERE c.home_id=bots.home_id AND c.bot_id=bots.bot_id),0) AS changeRevision, revision, active_revision AS activeRevision, epoch, state, updated_at AS updatedAt
      FROM bots WHERE home_id = ${home} ${activeOnly ? sql`AND state = 'active'` : sql``}
      ORDER BY bot_id
    `;
    },
    Effect.mapError(() => unavailable),
  );

  // A run uses the admitted revision. A profile editor uses the latest staged revision.
  const get = Effect.fn("BotStore.get")(function* (botId: BotId, revision?: number) {
    const [row] = yield* sql<Head & { json: string }>`
      SELECT b.bot_id AS botId, b.revision, b.active_revision AS activeRevision, b.epoch,
        b.state, b.updated_at AS updatedAt, r.definition_json AS json
      FROM bots b JOIN bot_revisions r ON r.home_id = b.home_id AND r.bot_id = b.bot_id
        AND r.revision = COALESCE(${revision ?? null}, b.revision)
      WHERE b.home_id = ${home} AND b.bot_id = ${botId}
    `.pipe(Effect.mapError(() => unavailable));
    if (!row) return yield* Effect.fail({ _tag: "BotError", reason: "not_found" } as const);
    const { json, ...head } = row;
    const definition = yield* decodeDefinition(json).pipe(Effect.mapError(() => unavailable));
    if (
      definition.ref.homeEnvironmentId !== home ||
      definition.ref.botId !== botId ||
      definition.revision !== (revision ?? head.revision) ||
      (definition.revision === head.revision && definition.state !== head.state)
    ) {
      return yield* Effect.fail(unavailable);
    }
    return { ...head, definition };
  });

  const receipt = Effect.fn("BotStore.receipt")(
    function* (key: Command) {
      const [row] = yield* sql<{ botId: BotId | null; inputDigest: string; json: string }>`
      SELECT bot_id AS botId, input_digest AS inputDigest, result_json AS json
      FROM bot_receipts WHERE home_id = ${home} AND principal_id = ${key.principalId}
        AND method = ${key.method} AND command_id = ${key.commandId}
    `;
      if (!row) return undefined;
      const result = yield* decodeReceipt(row.json);
      return { botId: row.botId, inputDigest: row.inputDigest, result };
    },
    Effect.mapError(() => unavailable),
  );

  // BotPolicy.commit owns the transaction across all affected profiles and the receipt.
  const record = Effect.fn("BotStore.record")(
    function* (botId: BotId | null, record: BotReceiptRecord) {
      const json = yield* encodeReceipt(record.result);
      yield* sql`
      INSERT INTO bot_receipts (home_id, principal_id, method, command_id, bot_id, input_digest, result_json)
      VALUES (${home}, ${record.principalId}, ${record.method}, ${record.result.commandId},
              ${botId}, ${record.inputDigest}, ${json})
    `;
    },
    Effect.mapError(() => unavailable),
  );

  const save = Effect.fn("BotStore.save")(function* (
    key: Command,
    definition: BotDefinition,
    activeRevision: number | null,
    epoch: number,
  ): Effect.fn.Return<void, BotError> {
    const {
      ref: { botId },
      state,
      revision,
    } = definition;
    const at = DateTime.formatIso(yield* DateTime.now);
    const json = yield* encodeDefinition(definition).pipe(Effect.mapError(() => unavailable));
    if (revision === 1) {
      yield* sql`
        INSERT INTO bots (home_id, bot_id, revision, active_revision, epoch, state, updated_at)
        VALUES (${home}, ${botId}, 1, NULL, ${epoch}, ${state}, ${at})
      `.pipe(Effect.mapError(() => unavailable));
    } else {
      const rows = yield* sql`
        UPDATE bots SET revision = ${revision}, active_revision = ${activeRevision},
          epoch = ${epoch}, state = ${state}, updated_at = ${at}
        WHERE home_id = ${home} AND bot_id = ${botId} AND revision = ${revision - 1}
        RETURNING revision
      `.pipe(Effect.mapError(() => unavailable));
      if (!rows.length) return yield* Effect.fail(conflict);
      if (state === "paused") {
        // Only work that never left the queue can return its reservation on pause.
        yield* sql`UPDATE bot_usage SET state='refunded' WHERE state='reserved' AND invocation_id IN
          (SELECT invocation_id FROM bot_invocations WHERE home_id=${home} AND bot_id=${botId}
            AND status IN ('queued','held'))`.pipe(Effect.mapError(() => unavailable));
        yield* sql`UPDATE bot_invocations SET
          status=CASE WHEN lease_owner IS NULL THEN 'cancelled' ELSE 'stopping' END,
          reason=NULL,input=NULL,due_at=0 WHERE home_id=${home} AND bot_id=${botId}
          AND (status IN ('queued','held') OR lease_owner IS NOT NULL)`.pipe(
          Effect.mapError(() => unavailable),
        );
      }
    }
    yield* sql`
      INSERT INTO bot_revisions (home_id, bot_id, revision, definition_json)
      VALUES (${home}, ${botId}, ${revision}, ${json})
    `.pipe(Effect.mapError(() => unavailable));
    yield* sql`
      INSERT INTO bot_audit (home_id, bot_id, revision, epoch, principal_id, method, command_id, at)
      VALUES (${home}, ${botId}, ${revision}, ${epoch}, ${key.principalId}, ${key.method}, ${key.commandId}, ${at})
    `.pipe(Effect.mapError(() => unavailable));
  });

  const auditSequence = Effect.fn("BotStore.auditSequence")(
    function* (botId: BotId) {
      const [row] = yield* sql<{ latest: number }>`SELECT MAX(sequence) AS latest FROM bot_audit
      WHERE home_id = ${home} AND bot_id = ${botId}`;
      return row?.latest ?? 0;
    },
    Effect.mapError(() => unavailable),
  );

  const audit = Effect.fn("BotStore.audit")(
    function* (botId: BotId, sequence: number, after: number) {
      const rows = yield* sql<{ sequence: number }>`
      SELECT sequence, command_id AS commandId, method AS operation, COALESCE(json_extract(decision_json,'$.source'),'nativeHuman') AS source,
        COALESCE((SELECT json_extract(r.result_json,'$.outcome') FROM bot_receipts r
          WHERE r.home_id=bot_audit.home_id AND r.principal_id=bot_audit.principal_id
          AND r.method=bot_audit.method AND r.command_id=bot_audit.command_id),'applied') AS outcome, at FROM bot_audit
      WHERE home_id = ${home} AND bot_id = ${botId} AND sequence > ${after} AND sequence <= ${sequence}
      ORDER BY sequence LIMIT 26
    `;
      const page = yield* decodeAudit({
        sequence,
        items: rows.slice(0, 25),
        ...(rows.length > 25
          ? { nextCursor: String(sequence) + "." + String(rows[24]?.sequence) }
          : {}),
      });
      return botPage(
        sequence,
        page.items,
        rows.length > 25,
        (n) => String(sequence) + "." + String(rows[n - 1]!.sequence),
      );
    },
    Effect.mapError(() => unavailable),
  );

  const watermark = Effect.fn("BotStore.watermark")(
    function* (botId: BotId) {
      const [row] = yield* sql<{
        revision: number;
      }>`SELECT revision FROM bot_changes WHERE home_id=${home} AND bot_id=${botId}`;
      return row?.revision ?? 0;
    },
    Effect.mapError(() => unavailable),
  );
  return { home, watermark, heads, get, receipt, record, save, auditSequence, audit };
});

export class BotStore extends Context.Service<BotStore, Effect.Success<ReturnType<typeof make>>>()(
  "deva/bots/BotStore",
) {}

export const layer = (home: EnvironmentId) => Layer.effect(BotStore, make(home));

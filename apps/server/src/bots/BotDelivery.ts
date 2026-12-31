import type { BotAction, BotDecisionId, BotDeliveryStatus, BotError } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { bounded } from "./BotDecisionDm.ts";
import { digest, failure } from "./botMemoryViews.ts";

type Receipt = { status: "sent"; messageId: string } | { status: "failed" | "uncertain" };
export interface Adapter {
  send: (key: string, action: BotAction, part: number) => Effect.Effect<Receipt, BotError>;
  lookup: (key: string) => Effect.Effect<Receipt, BotError>;
}

export const status = Effect.fn("BotDelivery.status")(function* (
  sql: SqlClient.SqlClient,
  id: BotDecisionId,
) {
  const rows = yield* sql<{
    status: BotDeliveryStatus;
  }>`SELECT status FROM bot_deliveries WHERE decision_id=${id}`;
  const states = new Set(rows.map((row) => row.status));
  if (states.has("sending") || states.has("uncertain")) return "uncertain" as const;
  return (["failed", "expired", "cancelled", "ready", "sent"] as const).find((value) =>
    states.has(value),
  );
});

export const make = Effect.fn("BotDelivery.make")(function* (
  adapter: Adapter | undefined,
  authorize: (id: BotDecisionId) => Effect.Effect<BotAction, BotError>,
  refresh: (id: BotDecisionId) => Effect.Effect<void>,
) {
  const sql = yield* SqlClient.SqlClient;
  const claim = Effect.fn("BotDelivery.claim")(function* (id: BotDecisionId, part: number) {
    const [row] = yield* sql<{
      status: BotDeliveryStatus;
      destination: string;
    }>`SELECT status,destination FROM bot_deliveries d
      WHERE decision_id=${id} AND part=${part} AND NOT EXISTS(SELECT 1 FROM bot_deliveries p
        WHERE p.decision_id=d.decision_id AND p.part<d.part AND p.status<>'sent')`;
    if (!row) return yield* failure("approval_stale");
    const key = digest([id, row.destination, part]);
    if (row.status !== "ready") return { key, status: row.status };
    const action = yield* authorize(id);
    if (
      action.actionId.startsWith("directive:") ||
      action.destination !== row.destination ||
      !action.renderedParts[part]
    )
      return yield* failure("approval_stale");
    const changed = yield* sql`UPDATE bot_deliveries SET status='sending' WHERE decision_id=${id}
      AND part=${part} AND status='ready' RETURNING part`;
    if (!changed.length) return yield* failure("approval_stale");
    return { key, status: row.status, action };
  }, sql.withTransaction);
  // A crash after claim leaves a receipt lookup, never a second send.
  return Effect.fn("BotDelivery.deliver")(function* (id: BotDecisionId, part: number) {
    if (!adapter) return yield* failure("capability_missing");
    const { key, status, action } = yield* claim(id, part);
    if (status !== "ready" && status !== "sending" && status !== "uncertain") return status;
    const recover = adapter.lookup(key).pipe(
      Effect.map((result) =>
        result.status === "sent" ? result : ({ status: "uncertain" } as const),
      ),
      Effect.orElseSucceed(() => ({ status: "uncertain" }) as const),
    );
    let result: Receipt = action
      ? yield* adapter
          .send(key, action, part)
          .pipe(Effect.orElseSucceed(() => ({ status: "uncertain" }) as const))
      : yield* recover;
    if (action && result.status === "uncertain") result = yield* recover;
    const receipt = result.status === "sent" ? result.messageId : null;
    const outcome =
      result.status === "sent" && (!receipt?.trim() || receipt.length > 256)
        ? "uncertain"
        : result.status;
    yield* sql`UPDATE bot_deliveries SET status=${outcome},receipt=${outcome === "sent" ? receipt : null}
      WHERE decision_id=${id} AND part=${part} AND status IN ('sending','uncertain')`;
    yield* refresh(id);
    const [current] = yield* sql<{
      status: BotDeliveryStatus;
    }>`SELECT status FROM bot_deliveries WHERE decision_id=${id} AND part=${part}`;
    return current?.status;
  }, Effect.mapError(bounded));
});

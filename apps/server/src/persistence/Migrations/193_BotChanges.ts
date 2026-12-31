import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Workers and triggers can finish work without a socket or a new command receipt.
  // Retain one watermark per Bot, never a second copy of the private records.
  yield* sql`CREATE TABLE bot_changes (
    home_id TEXT NOT NULL, bot_id TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(home_id,bot_id)
  )`;
  for (const [table, events] of [
    ["bots", ["INSERT", "UPDATE", "DELETE"]],
    ["bot_invocations", ["INSERT", "UPDATE OF status,reason,run_id", "DELETE"]],
    ["bot_conversations", ["UPDATE OF closed"]],
    ["bot_decision_offers", ["INSERT", "UPDATE OF status,delivery,revision", "DELETE"]],
    ["bot_owner_links", ["INSERT", "UPDATE", "DELETE"]],
    ["bot_directives", ["UPDATE OF result_digest"]],
    ["bot_audit", ["INSERT"]],
    ["bot_fact_visibility", ["INSERT", "UPDATE", "DELETE"]],
  ] as const) {
    for (const event of events) {
      const row = event === "DELETE" ? "OLD" : "NEW";
      const select =
        table === "bot_fact_visibility"
          ? `SELECT home_id,bot_id,1 FROM bot_fact_intents WHERE event_id=${row}.event_id`
          : `VALUES(${row}.home_id,${row}.bot_id,1)`;
      yield* sql.unsafe(`CREATE TRIGGER change_${table}_${event.split(" ")[0]} AFTER ${event} ON ${table}
        BEGIN INSERT INTO bot_changes(home_id,bot_id,revision) ${select}
        ON CONFLICT(home_id,bot_id) DO UPDATE SET revision=revision+1; END`);
    }
  }
});

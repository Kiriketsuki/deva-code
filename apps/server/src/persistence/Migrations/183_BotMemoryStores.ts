import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_memory_provisions (
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      store_id TEXT NOT NULL UNIQUE,
      generation INTEGER NOT NULL CHECK (generation > 0),
      operation_id TEXT NOT NULL UNIQUE,
      PRIMARY KEY (home_id, bot_id, generation),
      FOREIGN KEY (home_id, bot_id) REFERENCES bots(home_id, bot_id)
    )
  `;
  yield* sql`
    CREATE TABLE bot_memory_assignments (
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      identity TEXT NOT NULL UNIQUE,
      PRIMARY KEY (home_id, bot_id),
      FOREIGN KEY (home_id, bot_id, generation)
        REFERENCES bot_memory_provisions(home_id, bot_id, generation)
    )
  `;
});

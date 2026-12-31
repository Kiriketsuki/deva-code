import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { decisionDependents } from "./190_BotDecisionsAndDelivery.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Rebuild the parent and both referencing tables with foreign keys enabled.
  yield* sql`DROP TRIGGER bot_decision_profile`;
  yield* sql`DROP TRIGGER bot_decision_unlink`;
  yield* sql`DROP TRIGGER bot_delivery_refresh`;
  yield* sql`DROP INDEX bot_pending_action`;
  yield* sql`DROP INDEX bot_dm_event`;
  yield* sql`DROP INDEX bot_pending_expiry`;
  yield* sql`ALTER TABLE bot_dm_handles RENAME TO old_bot_handles`;
  yield* sql`ALTER TABLE bot_deliveries RENAME TO old_bot_deliveries`;
  yield* sql`ALTER TABLE bot_decision_offers RENAME TO old_bot_offers`;
  yield* sql`CREATE TABLE bot_decision_offers (
    decision_id TEXT PRIMARY KEY, home_id TEXT NOT NULL, bot_id TEXT NOT NULL,
    action_id TEXT, revision INTEGER NOT NULL, digest TEXT NOT NULL,
    offer_json TEXT NOT NULL, expires_at INTEGER NOT NULL,
    binding_id TEXT, grant_revision INTEGER,
    status TEXT NOT NULL CHECK(status IN ('pending','approved','declined','cancelled','expired','superseded')),
    option_id TEXT, source TEXT, principal_ref TEXT, operator_id TEXT, command_id TEXT, resolved_at INTEGER,
    request_id TEXT, effect_id TEXT UNIQUE, delivery TEXT CHECK(delivery IN ('ready','sent','failed','uncertain')),
    CHECK((action_id IS NULL) <> (request_id IS NULL)),
    UNIQUE(request_id,revision),
    UNIQUE(home_id,bot_id,action_id,revision),
    FOREIGN KEY(home_id,bot_id,action_id,revision) REFERENCES bot_actions(home_id,bot_id,action_id,version),
    FOREIGN KEY(home_id,bot_id,binding_id,grant_revision) REFERENCES dm_approval_grants(home_id,bot_id,binding_id,revision)
  )`;
  yield* decisionDependents;
  yield* sql`INSERT INTO bot_decision_offers SELECT *,NULL,NULL,NULL FROM old_bot_offers`;
  yield* sql`INSERT INTO bot_dm_handles SELECT * FROM old_bot_handles`;
  yield* sql`INSERT INTO bot_deliveries SELECT * FROM old_bot_deliveries`;
  yield* sql`DROP TABLE old_bot_handles`;
  yield* sql`DROP TABLE old_bot_deliveries`;
  yield* sql`DROP TABLE old_bot_offers`;
  yield* sql`CREATE UNIQUE INDEX bot_pending_runtime ON bot_decision_offers(request_id) WHERE status='pending'`;
  yield* sql`CREATE TRIGGER bot_runtime_refresh AFTER UPDATE OF delivery ON bot_decision_offers
    WHEN NEW.delivery IS NOT OLD.delivery
    BEGIN
      UPDATE bot_dm_handles SET last_status=NULL, edit_attempts=0 WHERE decision_id=NEW.decision_id;
    END`;
  yield* sql`CREATE TRIGGER bot_runtime_retire AFTER UPDATE OF status ON orchestration_v2_effect_outbox
    WHEN NEW.effect_type='runtime-request.respond' AND NEW.status IN ('cancelled','failed')
    BEGIN
      UPDATE bot_decision_offers SET delivery='failed' WHERE effect_id=NEW.effect_id AND delivery='ready';
    END`;
});

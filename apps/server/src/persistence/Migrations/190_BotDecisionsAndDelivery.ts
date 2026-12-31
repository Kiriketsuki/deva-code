import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE bot_actions (
    home_id TEXT NOT NULL, bot_id TEXT NOT NULL, action_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK(version>0), action_json TEXT NOT NULL,
    PRIMARY KEY(home_id,bot_id,action_id,version),
    FOREIGN KEY(home_id,bot_id) REFERENCES bots(home_id,bot_id)
  )`;
  yield* sql`CREATE TABLE dm_approval_grants (
    home_id TEXT NOT NULL, bot_id TEXT NOT NULL, binding_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0), grant_json TEXT NOT NULL,
    credential_revision INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(home_id,bot_id,binding_id,revision),
    FOREIGN KEY(home_id,bot_id) REFERENCES bots(home_id,bot_id)
  )`;
  yield* sql`CREATE UNIQUE INDEX dm_active_grant ON dm_approval_grants(home_id,bot_id,binding_id) WHERE revoked=0`;
  yield* sql`CREATE TABLE bot_decision_offers (
    decision_id TEXT PRIMARY KEY, home_id TEXT NOT NULL, bot_id TEXT NOT NULL,
    action_id TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL,
    offer_json TEXT NOT NULL, expires_at INTEGER NOT NULL,
    binding_id TEXT, grant_revision INTEGER,
    status TEXT NOT NULL CHECK(status IN ('pending','approved','declined','cancelled','expired','superseded')),
    option_id TEXT, source TEXT, principal_ref TEXT, operator_id TEXT, command_id TEXT, resolved_at INTEGER,
    UNIQUE(home_id,bot_id,action_id,revision),
    FOREIGN KEY(home_id,bot_id,action_id,revision) REFERENCES bot_actions(home_id,bot_id,action_id,version),
    FOREIGN KEY(home_id,bot_id,binding_id,grant_revision) REFERENCES dm_approval_grants(home_id,bot_id,binding_id,revision)
  )`;
  yield* decisionDependents;
  yield* sql`ALTER TABLE bot_audit ADD COLUMN decision_json TEXT`;
  yield* sql`CREATE TABLE bot_decision_attempts (
    home_id TEXT NOT NULL, source TEXT NOT NULL, outcome TEXT NOT NULL, at INTEGER NOT NULL
  )`;
});

export const decisionDependents = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE UNIQUE INDEX bot_pending_action ON bot_decision_offers(home_id,bot_id,action_id) WHERE status='pending'`;
  yield* sql`CREATE UNIQUE INDEX bot_dm_event ON bot_decision_offers(home_id,command_id) WHERE source='verifiedDm'`;
  yield* sql`CREATE INDEX bot_pending_expiry ON bot_decision_offers(home_id,expires_at) WHERE status='pending'`;
  yield* sql`CREATE TABLE bot_dm_handles (
    handle_digest TEXT PRIMARY KEY, decision_id TEXT NOT NULL REFERENCES bot_decision_offers(decision_id),
    revision INTEGER NOT NULL, option_id TEXT NOT NULL, grant_digest TEXT NOT NULL,
    message_id TEXT, last_status TEXT, edit_attempts INTEGER NOT NULL DEFAULT 0, UNIQUE(decision_id,option_id)
  )`;
  yield* sql`CREATE TABLE bot_deliveries (
    decision_id TEXT NOT NULL REFERENCES bot_decision_offers(decision_id),
    destination TEXT NOT NULL, part INTEGER NOT NULL, receipt TEXT,
    status TEXT NOT NULL CHECK(status IN ('ready','sending','sent','cancelled','expired','failed','uncertain')),
    PRIMARY KEY(decision_id,destination,part)
  )`;
  yield* sql`CREATE TRIGGER bot_delivery_refresh AFTER UPDATE OF status ON bot_deliveries
    WHEN NEW.status<>OLD.status
    BEGIN
      UPDATE bot_dm_handles SET last_status=NULL, edit_attempts=0 WHERE decision_id=NEW.decision_id;
    END`;
  // Revoke unsent work with the profile change, even if the scheduler has not run.
  yield* sql`CREATE TRIGGER bot_decision_profile AFTER UPDATE OF revision,epoch,state,active_revision ON bots
    WHEN NEW.revision<>OLD.revision OR NEW.epoch<>OLD.epoch OR NEW.state<>OLD.state
      OR NEW.active_revision IS NOT OLD.active_revision
    BEGIN
      UPDATE bot_decision_offers SET status='cancelled'
        WHERE home_id=NEW.home_id AND bot_id=NEW.bot_id AND status='pending';
      UPDATE bot_deliveries SET status='cancelled' WHERE status='ready' AND decision_id IN
        (SELECT decision_id FROM bot_decision_offers WHERE home_id=NEW.home_id AND bot_id=NEW.bot_id);
      UPDATE dm_approval_grants SET revoked=1 WHERE home_id=NEW.home_id AND bot_id=NEW.bot_id AND revoked=0;
    END`;
  yield* sql`CREATE TRIGGER bot_decision_unlink AFTER UPDATE OF revoked ON dm_approval_grants
    WHEN NEW.revoked=1 AND OLD.revoked=0
    BEGIN
      UPDATE bot_decision_offers SET status='cancelled' WHERE status='pending'
        AND home_id=NEW.home_id AND bot_id=NEW.bot_id AND binding_id=NEW.binding_id AND grant_revision=NEW.revision;
      UPDATE bot_deliveries SET status='cancelled' WHERE status='ready' AND decision_id IN
        (SELECT decision_id FROM bot_decision_offers WHERE home_id=NEW.home_id AND bot_id=NEW.bot_id
          AND binding_id=NEW.binding_id AND grant_revision=NEW.revision);
    END`;
});

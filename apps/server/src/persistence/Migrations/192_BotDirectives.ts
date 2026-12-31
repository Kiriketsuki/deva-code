import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The inbox owns the command, message, status and run. Never copy a transcript here.
  yield* sql`CREATE TABLE bot_directives (
    directive_id TEXT PRIMARY KEY,
    invocation_id TEXT UNIQUE NOT NULL REFERENCES bot_invocations(invocation_id),
    source_invocation_id TEXT NOT NULL, source_thread_id TEXT, causal_chain TEXT NOT NULL,
    home_id TEXT NOT NULL, bot_id TEXT NOT NULL, link_id TEXT NOT NULL,
    link_revision INTEGER NOT NULL, incarnation TEXT NOT NULL, brief_digest TEXT NOT NULL,
    deadline INTEGER NOT NULL, result_rights TEXT NOT NULL,
    decision_id TEXT UNIQUE REFERENCES bot_decision_offers(decision_id),
    result_run_id TEXT UNIQUE REFERENCES bot_run_grants(run_id), result_digest TEXT,
    CHECK (source_invocation_id <> invocation_id),
    UNIQUE(home_id,bot_id,source_invocation_id,link_id),
    FOREIGN KEY(home_id,bot_id,link_id) REFERENCES bot_owner_links(home_id,bot_id,link_id)
  )`;
  yield* sql`CREATE INDEX bot_directive_link ON bot_directives(home_id,bot_id,link_id)`;
  yield* sql`CREATE INDEX bot_directive_incarnation ON bot_directives(incarnation)`;
  // Link edits advance the draft revision. Other Owners still use the same active policy.
  yield* sql`DROP TRIGGER bot_decision_profile`;
  yield* sql`CREATE TRIGGER bot_decision_profile AFTER UPDATE OF revision,epoch,state,active_revision ON bots
    WHEN NEW.revision<>OLD.revision OR NEW.epoch<>OLD.epoch OR NEW.state<>OLD.state
      OR NEW.active_revision IS NOT OLD.active_revision
    BEGIN
      UPDATE bot_decision_offers SET status='cancelled'
        WHERE home_id=NEW.home_id AND bot_id=NEW.bot_id AND status='pending'
          AND (NEW.epoch<>OLD.epoch OR NEW.state<>OLD.state OR NEW.active_revision IS NOT OLD.active_revision
            OR NOT EXISTS(SELECT 1 FROM bot_directives d WHERE d.decision_id=bot_decision_offers.decision_id));
      UPDATE bot_deliveries SET status='cancelled' WHERE status='ready' AND decision_id IN
        (SELECT decision_id FROM bot_decision_offers o WHERE home_id=NEW.home_id AND bot_id=NEW.bot_id
          AND (NEW.epoch<>OLD.epoch OR NEW.state<>OLD.state OR NEW.active_revision IS NOT OLD.active_revision
            OR NOT EXISTS(SELECT 1 FROM bot_directives d WHERE d.decision_id=o.decision_id)));
      UPDATE dm_approval_grants SET revoked=1 WHERE home_id=NEW.home_id AND bot_id=NEW.bot_id AND revoked=0;
    END`;
  yield* sql`CREATE TRIGGER bot_directive_revoke AFTER UPDATE OF state ON bot_owner_links
    WHEN NEW.state <> 'active'
    BEGIN
      UPDATE bot_decision_offers SET status='cancelled' WHERE status='pending' AND decision_id IN
        (SELECT decision_id FROM bot_directives WHERE incarnation=OLD.incarnation);
      UPDATE bot_deliveries SET status='cancelled' WHERE status='ready' AND decision_id IN
        (SELECT decision_id FROM bot_directives WHERE incarnation=OLD.incarnation);
      UPDATE bot_usage SET state='refunded' WHERE state='reserved' AND invocation_id IN
        (SELECT d.invocation_id FROM bot_directives d JOIN bot_invocations i USING(invocation_id)
          WHERE d.incarnation=OLD.incarnation AND i.status IN ('queued','held'));
      UPDATE bot_invocations SET status=CASE WHEN lease_owner IS NULL THEN 'cancelled' ELSE 'stopping' END,
        input=NULL,due_at=0 WHERE (status IN ('queued','held') OR lease_owner IS NOT NULL)
        AND invocation_id IN (SELECT invocation_id FROM bot_directives WHERE incarnation=OLD.incarnation);
    END`;
  // Commit the local release with the v2 run. A channel adapter must never send this action.
  yield* sql`CREATE TRIGGER bot_directive_release AFTER INSERT ON bot_run_grants
    WHEN EXISTS(SELECT 1 FROM bot_directives WHERE invocation_id=NEW.invocation_id AND decision_id IS NOT NULL)
    BEGIN
      UPDATE bot_deliveries SET status='sent',receipt=NEW.run_id WHERE status='ready' AND part=0
        AND decision_id=(SELECT decision_id FROM bot_directives WHERE invocation_id=NEW.invocation_id);
      SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Missing Owner approval') END;
    END`;
  yield* sql`CREATE TRIGGER bot_directive_choice AFTER UPDATE OF status ON bot_decision_offers
    WHEN OLD.status='pending' AND NEW.action_id LIKE 'directive:%'
    BEGIN
      UPDATE bot_invocations SET due_at=0 WHERE status='held' AND invocation_id IN
        (SELECT invocation_id FROM bot_directives WHERE decision_id=NEW.decision_id);
    END`;
});

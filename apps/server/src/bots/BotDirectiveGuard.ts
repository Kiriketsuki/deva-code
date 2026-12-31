import {
  ModelSelection,
  type BotDecisionId,
  type BotOwnerLink,
  type ThreadId,
} from "@deva/contracts";
import { modelSelectionsEqual } from "@deva/shared/model";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as BotAdmission from "./BotAdmission.ts";
import { BotDecisions } from "./BotDecisions.ts";
import * as BotOwnerLinks from "./BotOwnerLinks.ts";
import { BotStore } from "./BotStore.ts";
import { bounded, digest, failure } from "./botMemoryViews.ts";

type Check = NonNullable<Parameters<typeof BotAdmission.layer>[0]["directive"]>;
const decodeModel = Schema.decodeEffect(Schema.fromJsonString(ModelSelection));
export const render = (brief: string) =>
  JSON.stringify({ brief }).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");

export const make = Effect.fn("BotDirectiveGuard.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owners = yield* BotOwnerLinks.make();
  const store = yield* BotStore;
  const decisions = yield* BotDecisions;
  const modes = Effect.fn("BotDirectiveGuard.modes")(function* (owner: BotOwnerLink) {
    const [target] = yield* sql<{
      runtime: string;
      interaction: string;
      model: string;
      linked: number;
    }>`
      SELECT runtime_mode AS runtime,interaction_mode AS interaction,
        json_extract(payload_json,'$.modelSelection') AS model,
        json_extract(payload_json,'$.linkOrigin') IS NOT NULL AS linked
      FROM orchestration_v2_projection_threads WHERE thread_id=${owner.ownerThreadId}`;
    if (!target || target.runtime !== "approval-required" || target.interaction !== "plan")
      return yield* failure("source_denied");
    return target;
  }, Effect.mapError(bounded));

  const check: Check = Effect.fn("BotDirectiveGuard.check")(function* (row, data, validated) {
    if (!data.link || !data.right || !data.incarnation) return yield* failure("source_denied");
    const head = yield* store.get(row.botId, row.revision);
    const owner = validated ?? (yield* owners.read(store.home, row.botId, data.link.linkId))[0];
    if (
      !owner ||
      owner.state !== "active" ||
      owner.incarnation !== data.incarnation ||
      owner.revision !== data.link.linkRevision ||
      owner.linkId !== data.link.linkId ||
      owner.ownerThreadId !== row.threadId ||
      owner.projectId !== row.projectId ||
      owner.policyDigest !== data.policyDigest
    )
      return yield* failure("source_denied");
    if (!(yield* owners.current(head, owner, data.right)))
      return yield* failure((yield* owners.live(owner)) ? "source_denied" : "policy_changed");
    const target = yield* modes(owner);
    if (
      target.linked ||
      !target.model ||
      !modelSelectionsEqual(yield* decodeModel(target.model), head.definition.route.primary)
    )
      return yield* failure("capability_missing");
    const [d] = yield* sql<{
      id: string;
      callerThreadId: ThreadId | null;
      hash: string;
      decision: BotDecisionId | null;
      choice: string | null;
      delivery: string | null;
      run: string | null;
      receipt: string | null;
      message: string | null;
    }>`SELECT d.directive_id AS id,d.source_thread_id AS callerThreadId,d.brief_digest AS hash,
        d.decision_id AS decision,o.status AS choice,x.status AS delivery,x.receipt,g.run_id AS run,
        json_extract(m.payload_json,'$.text') AS message
      FROM bot_directives d LEFT JOIN bot_decision_offers o ON o.decision_id=d.decision_id
      LEFT JOIN bot_deliveries x ON x.decision_id=o.decision_id AND x.part=0
      LEFT JOIN bot_run_grants g ON g.home_id=d.home_id AND g.invocation_id=d.invocation_id
      LEFT JOIN orchestration_v2_projection_messages m ON m.message_id=${row.messageId} AND m.run_id=g.run_id
      WHERE d.invocation_id=${row.invocationId} AND d.home_id=${store.home} AND d.bot_id=${row.botId}
        AND d.link_id=${owner.linkId} AND d.link_revision=${owner.revision} AND d.incarnation=${owner.incarnation}
        AND d.deadline>${yield* Clock.currentTimeMillis}
        AND d.causal_chain=json_array(d.source_invocation_id) AND (d.source_thread_id IS NULL OR
          EXISTS(SELECT 1 FROM bot_invocations i JOIN bot_run_grants g USING(home_id,invocation_id)
            JOIN bot_run_origins b ON b.run_id=g.run_id AND b.directive=0 AND b.thread_id=d.source_thread_id
            JOIN bot_thread_origins t ON t.thread_id=b.thread_id
            JOIN orchestration_v2_projection_threads s ON s.thread_id=b.thread_id
            WHERE i.invocation_id=d.source_invocation_id AND g.run_id=i.run_id AND g.grant_json=i.grant_json
              AND s.deleted_at IS NULL AND s.archived_at IS NULL AND s.runtime_mode='approval-required'
              AND s.interaction_mode='plan' AND s.project_id=json_extract(i.binding_json,'$.target.projectId')
              AND json_extract(s.payload_json,'$.linkOrigin') IS NULL AND b.thread_id<>${row.threadId}))`;
    if (!d || (row.input !== null && digest(row.input) !== d.hash))
      return yield* failure("source_denied");
    if (data.right === "status") {
      if (d.decision || d.hash !== digest("status")) return yield* failure("source_denied");
    } else {
      if (d.choice === "pending") return yield* failure("approval_stale");
      if (!d.decision || d.choice !== "approved") return yield* failure("source_denied");
      if (d.run) {
        if (d.delivery !== "sent" || d.receipt !== d.run) return yield* failure("source_denied");
      } else {
        const action = yield* decisions.authorizeDelivery(d.decision);
        if (
          d.delivery !== "ready" ||
          action.actionId !== d.id ||
          action.payloadDigest !== d.hash ||
          action.destination !== row.threadId ||
          action.audienceId !== data.audienceId
        )
          return yield* failure("source_denied");
      }
    }
    if (
      !row.leaseOwner &&
      (yield* sql`SELECT 1 FROM orchestration_v2_projection_runs
      WHERE thread_id=${row.threadId} AND status IN ('running','waiting','starting','preparing','queued') LIMIT 1`)
        .length
    )
      return yield* failure("quota_held");
    const message = row.input === null ? d.message : render(row.input);
    if (!message) return yield* failure("source_denied");
    return {
      callerThreadId: d.callerThreadId,
      ownerLink: {
        ...data.link,
        incarnation: owner.incarnation,
        right: data.right,
        messageDigest: digest(message),
      },
    };
  }, Effect.mapError(bounded));
  return { check, modes, owners };
});

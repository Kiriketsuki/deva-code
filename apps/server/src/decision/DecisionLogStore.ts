import * as Digest from "effect/crypto/Digest";
import {
  DecisionEngineError,
  type DecisionRouteAnswer,
  type DecisionRouteEvaluateInput,
  type DecisionRouteFeedbackInput,
  type DecisionEngineCalibrationStats,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

const storageError = () =>
  new DecisionEngineError({ detail: "Could not access the local routing log." });

const make = Effect.gen(function* () {
  const hasher = yield* Digest.Digest;
  const sql = yield* SqlClient.SqlClient;
  const insert = Effect.fn("DecisionLogStore.insert")(function* (
    input: DecisionRouteEvaluateInput,
    answer: DecisionRouteAnswer,
  ) {
    const digest = yield* hasher.digestHex(Digest.sha256, new TextEncoder().encode(input.prompt));
    const created = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT INTO decision_engine_log ${sql.insert({
      decision_id: answer.decisionId,
      project_id: input.projectId ?? null,
      source_thread_id: input.sourceThreadId ?? null,
      prompt_digest: digest,
      tier: answer.tier,
      provider: answer.provider,
      calibration: answer.calibration,
      action: answer.action,
      fits_existing_thread: Number(answer.fitsExistingThread),
      fits_existing_probability: answer.fitsExistingThreadConfidence,
      target_thread_id: answer.targetThreadId,
      target_role: answer.targetRole,
      target_template_id: answer.targetTemplateId,
      confidence: answer.confidence,
      privacy_downgraded: Number(answer.privacyDowngraded),
      latency_ms: answer.latencyMs,
      created_at: created,
    })}`;
  }, Effect.mapError(storageError));
  const feedback = Effect.fn("DecisionLogStore.feedback")(function* (
    input: DecisionRouteFeedbackInput,
  ) {
    const resolved = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql`UPDATE decision_engine_log SET outcome=${input.outcome},
      auto_routed=COALESCE(${input.autoRouted === undefined ? null : Number(input.autoRouted)},auto_routed),
      chosen_thread_id=${input.chosenThreadId ?? null}, chosen_role=${input.chosenRole ?? null},
      chosen_template_id=${input.chosenTemplateId ?? null}, resolved_at=${resolved}
      WHERE decision_id=${input.decisionId} RETURNING decision_id`;
    return { recorded: rows.length > 0 };
  }, Effect.mapError(storageError));
  const stats = Effect.fn("DecisionLogStore.stats")(function* () {
    const [counts] = yield* sql<Omit<DecisionEngineCalibrationStats, "acceptRate">>`
      SELECT COUNT(*) AS total,
        COUNT(*) FILTER (WHERE outcome='accepted') AS accepted,
        COUNT(*) FILTER (WHERE outcome='overridden') AS overridden,
        COUNT(*) FILTER (WHERE outcome='dismissed') AS dismissed,
        COUNT(*) FILTER (WHERE outcome='undone') AS undone
      FROM decision_engine_log`;
    if (!counts) return yield* storageError();
    const resolved = counts.accepted + counts.overridden + counts.dismissed + counts.undone;
    return { ...counts, acceptRate: resolved === 0 ? 0 : counts.accepted / resolved };
  }, Effect.mapError(storageError));
  const recent = Effect.fn("DecisionLogStore.recent")(function* (limit: number) {
    return yield* sql`SELECT * FROM decision_engine_log ORDER BY created_at DESC, rowid DESC LIMIT ${Math.max(1, Math.min(100, Math.floor(limit)))}`;
  }, Effect.mapError(storageError));
  return { insert, feedback, stats, recent };
});

export class DecisionLogStore extends Context.Service<
  DecisionLogStore,
  Effect.Success<typeof make>
>()("deva/decision/DecisionLogStore") {}
export const layer = Layer.effect(DecisionLogStore, make);

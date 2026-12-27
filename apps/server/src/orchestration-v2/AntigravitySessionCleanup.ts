import { ProviderInstanceId, ProviderSessionId } from "@deva/contracts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import {
  type AntigravitySessionSweep,
  listAntigravitySessions,
  sweepAntigravitySession,
} from "../provider/acp/AntigravitySessionFiles.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import { forkParked } from "../serverActivation.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

// A person often opens a thread again in the first days after its settle.
const FINISHED_THREAD_RETENTION = Duration.days(3);

interface PlannedSession {
  readonly key: string;
  readonly instanceId: string;
  readonly profile: string;
  readonly sessionId: string;
  readonly database: string | undefined;
}

interface SessionOwner {
  readonly instanceId: string;
  readonly sessionId: string;
  readonly providerSessionId: string | null;
  readonly state: "deleted" | "finished" | "in-use";
}

/** Every thread that names the session has a say, so one thread in use keeps all files. */
function sweepFor(owners: ReadonlyArray<SessionOwner>): AntigravitySessionSweep {
  if (owners.length === 0 || owners.some((owner) => owner.state === "in-use")) return "nothing";
  return owners.every((owner) => owner.state === "deleted") ? "everything" : "runtime";
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const usage = yield* AntigravityUsage.AntigravityUsage;
  // Small files of a settled thread stay on disk. These keep a later pass from a walk through them.
  let sweptSessions: ReadonlySet<string> = new Set();
  let bytesWithoutThread: ReadonlyMap<string, number> = new Map();

  const readOwners = Effect.fn("AntigravitySessionCleanup.readOwners")(function* (
    session?: Pick<SessionOwner, "instanceId" | "sessionId">,
  ) {
    const cutoff = DateTime.formatIso(
      DateTime.subtractDuration(yield* DateTime.now, FINISHED_THREAD_RETENTION),
    );
    // The CASE expression is the one of the native id index.
    const nativeId = sql.literal(
      `CASE WHEN json_valid(provider.payload_json) THEN json_extract(provider.payload_json, '$.nativeThreadRef.nativeId') END`,
    );
    return yield* sql<SessionOwner>`
      SELECT
        provider.provider_instance_id AS "instanceId",
        ${nativeId} AS "sessionId",
        provider.provider_session_id AS "providerSessionId",
        CASE
          WHEN thread.deleted_at IS NOT NULL THEN 'deleted'
          WHEN thread.archived_at <= ${cutoff} THEN 'finished'
          WHEN NOT json_valid(thread.payload_json) THEN 'in-use'
          WHEN json_extract(thread.payload_json, '$.settledOverride') = 'settled'
            AND json_extract(thread.payload_json, '$.settledAt') <= ${cutoff} THEN 'finished'
          ELSE 'in-use'
        END AS "state"
      FROM orchestration_v2_projection_provider_threads AS provider
      LEFT JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = provider.thread_id
      WHERE provider.driver = 'antigravity'
        AND ${
          session === undefined
            ? sql`${nativeId} IS NOT NULL`
            : sql`provider.provider_instance_id = ${session.instanceId}
                AND ${nativeId} = ${session.sessionId}`
        }
    `.pipe(NodeSqliteClient.readOnly);
  });

  const isLive = (owners: ReadonlyArray<SessionOwner>) =>
    Effect.forEach(
      owners.flatMap((owner) => owner.providerSessionId ?? []),
      (id) => providerSessions.isLive(ProviderSessionId.make(id)),
    ).pipe(Effect.map((live) => live.includes(true)));

  const run = Effect.fn("AntigravitySessionCleanup.run")(function* () {
    let removedSessions = 0;
    let removedBytes = 0;
    let measuredSessions = 0;
    const plan: Array<PlannedSession> = [];
    // Each pass builds both again, so a session that is gone leaves them.
    const swept = new Set<string>();
    const withoutThread = new Map<string, number>();
    for (const [instanceId, rows] of Map.groupBy(yield* readOwners(), (row) => row.instanceId)) {
      const { profile } = yield* resolveAntigravityInstanceDirectories(
        stateDir,
        ProviderInstanceId.make(instanceId),
      );
      const ownersBySession = Map.groupBy(rows, (row) => row.sessionId);
      for (const [sessionId, database] of yield* listAntigravitySessions(profile)) {
        const key = `${instanceId}:${sessionId}`;
        const listed = ownersBySession.get(sessionId);
        if (listed === undefined) {
          const known = bytesWithoutThread.get(key);
          if (known === undefined) measuredSessions += 1;
          withoutThread.set(
            key,
            known ?? (yield* sweepAntigravitySession(profile, sessionId, "nothing", false)).bytes,
          );
          continue;
        }
        const planned = sweepFor(listed);
        if (planned === "nothing") continue;
        if (planned === "runtime" && sweptSessions.has(key)) {
          swept.add(key);
          continue;
        }
        if (yield* isLive(listed)) continue;
        plan.push({ key, instanceId, profile, sessionId, database });
      }
    }
    // The Usage page reads the tokens from the databases, so their history goes to its cache first.
    const databases = plan.flatMap(({ database }) => database ?? []);
    const saved = databases.length === 0 ? new Set() : yield* usage.saveDatabases(databases);
    for (const { key, instanceId, profile, sessionId, database } of plan) {
      if (database !== undefined) {
        if (!saved.has(database)) continue;
        // Without a change this only compares the file state. A changed database is saved again.
        if (!(yield* usage.saveDatabases([database])).has(database)) continue;
      }
      // A person can open a thread while the pass works, so read its state again.
      const owners = yield* readOwners({ instanceId, sessionId });
      const sweep = sweepFor(owners);
      if (sweep === "nothing" || (yield* isLive(owners))) continue;
      const usageSaved = database !== undefined;
      const result = yield* sweepAntigravitySession(profile, sessionId, sweep, usageSaved);
      if (result.complete) swept.add(key);
      if (result.bytes > 0) removedSessions += 1;
      removedBytes += result.bytes;
      yield* Effect.yieldNow;
    }
    sweptSessions = swept;
    bytesWithoutThread = withoutThread;
    if (removedSessions === 0 && measuredSessions === 0) return;
    yield* Effect.logInfo("Cleaned up the session files of finished Antigravity threads", {
      removedSessions,
      removedBytes,
      sessionsWithoutThread: withoutThread.size,
      sessionsWithoutThreadBytes: [...withoutThread.values()].reduce((a, b) => a + b, 0),
    });
  });

  return { run: run() };
});

export const layerWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const cleanup = yield* make;
    yield* forkParked(
      cleanup.run.pipe(
        // A defect must not end the repeat either. A stop of the server is no failure.
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logWarning("Failed to remove Antigravity session files", { cause }),
        ),
        Effect.repeat(Schedule.spaced(Duration.hours(1))),
        // The clients connect again right after a start, and the first pass is the largest.
        Effect.delay(Duration.minutes(5)),
      ),
    );
  }),
);

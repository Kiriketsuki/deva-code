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
  listAntigravitySubagents,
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
  /** The session and all sessions above it. */
  readonly chain: ReadonlyArray<string>;
  readonly planned: AntigravitySessionSweep;
  /** Subagents that go completely, and before this session. Undefined if nobody could read its list. */
  readonly provenHere: ReadonlyArray<string> | undefined;
}

interface SessionOwner {
  readonly instanceId: string;
  /** Null for a damaged row, which can belong to any session of the instance. */
  readonly sessionId: string | null;
  readonly providerSessionId: string | null;
  readonly state: "deleted" | "finished" | "in-use";
}

/** Every thread of the chain has a say, so one thread in use keeps all files. */
function sweepFor(
  owners: ReadonlyArray<SessionOwner>,
  chain: ReadonlyArray<string>,
): AntigravitySessionSweep {
  if (owners.length === 0 || owners.some((owner) => owner.state === "in-use")) return "nothing";
  if (owners.every((owner) => owner.state === "deleted")) return "everything";
  return chain.length > 1 ? "subagent" : "runtime";
}

/** The session and all sessions above it. Undefined if one way up is a circle or ends without a thread. */
function chainOf(
  sessionId: string,
  parents: ReadonlyMap<string, ReadonlyArray<string>>,
  hasThread: (sessionId: string) => boolean,
  below: ReadonlyArray<string> = [],
): ReadonlyArray<string> | undefined {
  if (below.includes(sessionId)) return undefined;
  const above = (parents.get(sessionId) ?? []).map((parent) =>
    chainOf(parent, parents, hasThread, [...below, sessionId]),
  );
  if (!hasThread(sessionId) && (above.length === 0 || above.includes(undefined))) return undefined;
  return [sessionId, ...above.flatMap((chain) => chain ?? [])];
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const usage = yield* AntigravityUsage.AntigravityUsage;
  // Small files of a settled thread stay on disk. These keep a later pass from a walk through them.
  let sweptSessions: ReadonlySet<string> = new Set();
  let bytesWithoutThread: ReadonlyMap<string, number> = new Map();
  // The list of a swept session does not change. An open thread gets a new session after a sweep.
  let subagentLists: ReadonlyMap<string, ReadonlyArray<string>> = new Map();

  const readOwners = Effect.fn("AntigravitySessionCleanup.readOwners")(function* (
    session?: Pick<PlannedSession, "instanceId" | "sessionId">,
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
            ? sql`(${nativeId} IS NOT NULL OR NOT json_valid(provider.payload_json))`
            : sql`provider.provider_instance_id = ${session.instanceId}
                AND ${nativeId} = ${session.sessionId}`
        }
    `.pipe(NodeSqliteClient.readOnly);
  });

  const isLive = (owners: ReadonlyArray<SessionOwner>) =>
    Effect.forEach(
      owners.flatMap((owner) => owner.providerSessionId ?? []),
      (id) => providerSessions.isLiveOrOpening(ProviderSessionId.make(id)),
    ).pipe(Effect.map((live) => live.includes(true)));

  const run = Effect.fn("AntigravitySessionCleanup.run")(function* () {
    let removedSessions = 0;
    let removedBytes = 0;
    let measuredSessions = 0;
    let unreadSubagentLists = 0;
    const plan: Array<PlannedSession> = [];
    // Each pass builds both again, so a session that is gone leaves them.
    const swept = new Set<string>();
    const withoutThread = new Map<string, number>();
    const lists = new Map<string, ReadonlyArray<string>>();
    for (const [instanceId, rows] of Map.groupBy(yield* readOwners(), (row) => row.instanceId)) {
      if (rows.some((row) => row.sessionId === null)) {
        yield* Effect.logWarning(
          "Kept all Antigravity session files, because a damaged provider row can hide a thread in use",
          { instanceId },
        );
        continue;
      }
      const { profile } = yield* resolveAntigravityInstanceDirectories(
        stateDir,
        ProviderInstanceId.make(instanceId),
      );
      const ownersBySession = Map.groupBy(rows, (row) => row.sessionId);
      const sessions = yield* listAntigravitySessions(profile);
      if (sessions === undefined) continue;
      const parents = new Map<string, Array<string>>();
      let listsComplete = true;
      for (const parent of sessions.keys()) {
        const key = `${instanceId}:${parent}`;
        const known = sweptSessions.has(key) ? subagentLists.get(key) : undefined;
        const subagents = known ?? (yield* listAntigravitySubagents(profile, parent));
        if (subagents === undefined) {
          listsComplete = false;
          unreadSubagentLists += 1;
          continue;
        }
        lists.set(key, subagents);
        for (const id of subagents) parents.set(id, [...(parents.get(id) ?? []), parent]);
      }
      const hasThread = (id: string) => ownersBySession.has(id);
      const look = (id: string) => {
        const chain = chainOf(id, parents, hasThread);
        const owners = chain?.flatMap((above) => ownersBySession.get(above) ?? []) ?? [];
        return { chain, owners, planned: sweepFor(owners, chain ?? []) };
      };
      for (const [sessionId, database] of sessions) {
        const key = `${instanceId}:${sessionId}`;
        const { chain, owners, planned } = look(sessionId);
        if (chain === undefined) {
          const known = bytesWithoutThread.get(key);
          if (known === undefined) measuredSessions += 1;
          withoutThread.set(
            key,
            known ?? (yield* sweepAntigravitySession(profile, sessionId, "nothing", false)).bytes,
          );
          continue;
        }
        // An unread list can name a second parent whose thread is in use.
        if (!listsComplete && !hasThread(sessionId)) continue;
        if (planned === "nothing") continue;
        if (planned !== "everything" && sweptSessions.has(key)) {
          swept.add(key);
          continue;
        }
        if (yield* isLive(owners)) continue;
        // A subagent that stays has another parent, whose list still proves it.
        const provenHere = lists
          .get(key)
          ?.filter((id) => sessions.has(id) && !hasThread(id) && look(id).planned === "everything");
        plan.push({ key, instanceId, profile, sessionId, database, chain, planned, provenHere });
      }
    }
    // Subagents come before their parents, whose lists are the only proof of their owner.
    plan.sort((a, b) => b.chain.length - a.chain.length);
    const removed = new Set<string>();
    // The Usage page reads the tokens from the databases, so their history goes to its cache first.
    const databases = plan.flatMap(({ database }) => database ?? []);
    const saved = databases.length === 0 ? new Set() : yield* usage.saveDatabases(databases);
    for (const session of plan) {
      const { key, instanceId, profile, sessionId, database, chain, planned, provenHere } = session;
      if (database !== undefined) {
        if (!saved.has(database)) continue;
        // Without a change this only compares the file state. A changed database is saved again.
        if (!(yield* usage.saveDatabases([database])).has(database)) continue;
      }
      // A person can open a thread while the pass works, so read its state again.
      const owners = (yield* Effect.forEach(chain, (id) =>
        readOwners({ instanceId, sessionId: id }),
      )).flat();
      const sweep = sweepFor(owners, chain);
      if (sweep !== planned || (yield* isLive(owners))) continue;
      if (
        sweep === "everything" &&
        !provenHere?.every((subagent) => removed.has(`${instanceId}:${subagent}`))
      )
        continue;
      const usageSaved = database !== undefined;
      const result = yield* sweepAntigravitySession(profile, sessionId, sweep, usageSaved);
      if (result.complete) swept.add(key);
      if (result.complete && sweep === "everything") removed.add(key);
      if (result.bytes > 0) removedSessions += 1;
      removedBytes += result.bytes;
      yield* Effect.yieldNow;
    }
    sweptSessions = swept;
    bytesWithoutThread = withoutThread;
    subagentLists = lists;
    if (removedSessions + measuredSessions + unreadSubagentLists === 0) return;
    yield* Effect.logInfo("Cleaned up the session files of finished Antigravity threads", {
      removedSessions,
      removedBytes,
      sessionsWithoutThread: withoutThread.size,
      sessionsWithoutThreadBytes: [...withoutThread.values()].reduce((a, b) => a + b, 0),
      unreadSubagentLists,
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

// oxlint-disable effecttsgo/node-builtin-import -- Kioku storage requires atomic filesystem appends, locking, SQLite v5 indexing, and git CLI execution.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  type KiokuFact,
  type KiokuFactLink,
  type KiokuFactType,
  type KiokuGitSyncStatus,
  type KiokuProblem,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import { lock as acquireProperLock } from "proper-lockfile";

import { KiokuMemoryError } from "./KiokuMemoryError.ts";
import {
  collectAllAnomalies,
  factLinkKey,
  foldKiokuEvents,
  validateKiokuEvent,
  type FoldedKiokuState,
  type KiokuEvent,
} from "./kiokuEvents.ts";
import { encodeJsonlEvent, encodeSortedJson } from "./kiokuIds.ts";

export const KIOKU_DB_NAME = "kioku.db";
export const KIOKU_LOG_LOCK_NAME = ".kioku.lock";
const KIOKU_DB_LOCK_NAME = "kioku.db-lock";
export const KIOKU_STATE_VERSION = "5";
const DEFAULT_ROTATE_BYTES = 50 * 1024 * 1024;

const SEGMENT_RE = /^events(?:-(\d{4}))?\.jsonl$/;
const WINDOW_BYTES = 64 * 1024;
const GIT_TIMEOUT_MS = 20_000;

export type KiokuLockKind = typeof KIOKU_LOG_LOCK_NAME | typeof KIOKU_DB_LOCK_NAME;

export interface KiokuLockOptions {
  readonly retries?: number;
  readonly minTimeoutMs?: number;
  readonly maxTimeoutMs?: number;
  readonly staleMs?: number;
}

const SCHEMA_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE records (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, type TEXT NOT NULL,
  name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL,
  account TEXT NOT NULL, repo TEXT NOT NULL, status TEXT NOT NULL,
  created TEXT NOT NULL, updated TEXT NOT NULL, extra TEXT NOT NULL
);
CREATE TABLE attempts (
  id TEXT PRIMARY KEY, problem TEXT NOT NULL, author TEXT NOT NULL,
  round TEXT NOT NULL, sample TEXT NOT NULL, accepted INTEGER NOT NULL,
  backfilled INTEGER NOT NULL, what TEXT NOT NULL, files TEXT NOT NULL,
  predicted TEXT NOT NULL, domain TEXT NOT NULL, account TEXT NOT NULL,
  repo TEXT NOT NULL, created TEXT NOT NULL, observation TEXT,
  axis TEXT NOT NULL DEFAULT '', assumption TEXT NOT NULL DEFAULT ''
);
CREATE TABLE attempt_files (
  attempt_id TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (attempt_id, path)
);
CREATE INDEX attempt_files_path ON attempt_files (path);
CREATE INDEX attempts_problem ON attempts (problem);
CREATE TABLE aliases (alias TEXT PRIMARY KEY, target TEXT NOT NULL);
CREATE TABLE anomalies (seq INTEGER PRIMARY KEY, text TEXT NOT NULL);
CREATE VIRTUAL TABLE records_fts USING fts5(
  name, description, body, tokenize='porter unicode61'
);
CREATE VIRTUAL TABLE attempts_fts USING fts5(
  what, assumption, missed, fixed, tokenize='porter unicode61'
);
CREATE TABLE fact_links (
  from_id TEXT NOT NULL, to_id TEXT NOT NULL, edge_type TEXT NOT NULL,
  note TEXT NOT NULL, weight REAL NOT NULL, account TEXT NOT NULL,
  repo TEXT NOT NULL, actor TEXT NOT NULL, created TEXT NOT NULL,
  updated TEXT NOT NULL, PRIMARY KEY (from_id, to_id, edge_type)
);
CREATE INDEX fact_links_from ON fact_links (from_id);
CREATE INDEX fact_links_to ON fact_links (to_id);
CREATE TABLE sirke_loops (
  sirke_id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT NOT NULL,
  status TEXT NOT NULL, depth INTEGER NOT NULL, max_depth INTEGER NOT NULL,
  budget INTEGER NOT NULL, author TEXT NOT NULL, summary TEXT NOT NULL,
  account TEXT NOT NULL, repo TEXT NOT NULL, problem_id TEXT, attempt_id TEXT,
  winner_record_id TEXT, best_record_id TEXT, open_findings TEXT NOT NULL,
  axes_used_by_depth TEXT NOT NULL, spokes TEXT NOT NULL, status_line TEXT NOT NULL,
  escalated INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
  thread_id TEXT
);
CREATE TABLE sirke_records (
  id TEXT PRIMARY KEY, sirke_id TEXT NOT NULL, parent_record_id TEXT,
  kind TEXT NOT NULL, depth INTEGER NOT NULL, axis TEXT NOT NULL,
  status TEXT NOT NULL, author TEXT NOT NULL, summary TEXT NOT NULL,
  findings TEXT NOT NULL, evidence TEXT NOT NULL, assumption TEXT,
  scores TEXT, problem_id TEXT, attempt_id TEXT, legacy_id TEXT,
  account TEXT NOT NULL, repo TEXT NOT NULL, at TEXT NOT NULL,
  eid TEXT NOT NULL, branch TEXT, thread_id TEXT
);
CREATE INDEX sirke_records_loop ON sirke_records (sirke_id);
CREATE TABLE st_facts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_problems (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_attempts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_fact_links (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_sirke_loops (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_sirke_records (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_seen (eid TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE st_orphans (
  missing TEXT NOT NULL, eid TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (missing, eid)
) WITHOUT ROWID;
CREATE TABLE st_anomalies (text TEXT NOT NULL);
CREATE TABLE st_broken (text TEXT NOT NULL);
CREATE TABLE st_segments (
  name TEXT PRIMARY KEY, inode TEXT NOT NULL,
  offset INTEGER NOT NULL, window TEXT NOT NULL, lines INTEGER NOT NULL
);
`;

function rotateBytesLimit(): number {
  const raw = process.env.KIOKU_ROTATE_BYTES || process.env.SIM_ROTATE_BYTES;
  if (!raw) return DEFAULT_ROTATE_BYTES;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ROTATE_BYTES;
}

function lockDirForKind(repoDir: string, kind: KiokuLockKind): string {
  // Lives under gitignored `kioku.db-*` so git status stays clean while holding locks.
  return NodePath.join(
    repoDir,
    kind === KIOKU_LOG_LOCK_NAME ? "kioku.db-events-lock" : "kioku.db-index-lock",
  );
}

/** Acquire an exclusive filesystem lock on `.kioku.lock` or `kioku.db-lock`. */
export const withKiokuLock = <A, E, R>(
  repoDir: string,
  kind: KiokuLockKind,
  operation: string,
  task: Effect.Effect<A, E, R>,
  options: KiokuLockOptions = {},
): Effect.Effect<A, E | KiokuMemoryError, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      const targetFile = NodePath.join(repoDir, kind);
      const lockfilePath = lockDirForKind(repoDir, kind);
      yield* Effect.try({
        try: () => {
          NodeFS.mkdirSync(repoDir, { recursive: true });
          const fd = NodeFS.openSync(targetFile, "a", 0o644);
          NodeFS.closeSync(fd);
        },
        catch: (cause) =>
          new KiokuMemoryError({
            code: "storage",
            operation,
            reason: `Failed to initialize lock file ${kind}.`,
            cause,
          }),
      });

      const retries = options.retries ?? 50;
      const minTimeout = options.minTimeoutMs ?? 25;
      const maxTimeout = options.maxTimeoutMs ?? 100;
      const stale = options.staleMs ?? 30_000;

      yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            acquireProperLock(targetFile, {
              lockfilePath,
              realpath: false,
              stale,
              retries:
                retries <= 0
                  ? 0
                  : {
                      retries,
                      factor: 1.2,
                      minTimeout,
                      maxTimeout,
                    },
            }),
          catch: (cause) => {
            const errorCode =
              typeof cause === "object" && cause !== null && "code" in cause
                ? String((cause as { readonly code?: unknown }).code)
                : "";
            return new KiokuMemoryError({
              code: errorCode === "ELOCKED" ? "lock_busy" : "storage",
              operation,
              reason:
                errorCode === "ELOCKED"
                  ? `Lock ${kind} is held by another writer.`
                  : `Failed to acquire lock ${kind}.`,
              cause,
            });
          },
        }),
        (release) => Effect.promise(() => release()).pipe(Effect.ignore),
      );

      return yield* task;
    }),
  );

export function listSegmentPaths(repoDir: string): ReadonlyArray<string> {
  if (!NodeFS.existsSync(repoDir)) return [];
  const entries = NodeFS.readdirSync(repoDir, { withFileTypes: true });
  const matched: Array<{ readonly num: number; readonly fullPath: string }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = SEGMENT_RE.exec(entry.name);
    if (!match) continue;
    const num = match[1] ? Number.parseInt(match[1], 10) : 1;
    matched.push({ num, fullPath: NodePath.join(repoDir, entry.name) });
  }
  matched.sort((a, b) => a.num - b.num);
  return matched.map((item) => item.fullPath);
}

function selectTargetSegment(repoDir: string): string {
  const existing = listSegmentPaths(repoDir);
  if (existing.length === 0) {
    return NodePath.join(repoDir, "events.jsonl");
  }
  const last = existing[existing.length - 1]!;
  const stat = NodeFS.statSync(last);
  if (stat.size < rotateBytesLimit()) {
    return last;
  }
  const baseName = NodePath.basename(last);
  const match = SEGMENT_RE.exec(baseName);
  const nextNumber = (match?.[1] ? Number.parseInt(match[1], 10) : 1) + 1;
  return NodePath.join(repoDir, `events-${String(nextNumber).padStart(4, "0")}.jsonl`);
}

function segmentMissingTrailingNewline(filePath: string): boolean {
  if (!NodeFS.existsSync(filePath)) return false;
  const stat = NodeFS.statSync(filePath);
  if (stat.size === 0) return false;
  const fd = NodeFS.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(1);
    NodeFS.readSync(fd, buf, 0, 1, stat.size - 1);
    return buf[0] !== 0x0a;
  } finally {
    NodeFS.closeSync(fd);
  }
}

function computeSegmentSignature(repoDir: string): string {
  return listSegmentPaths(repoDir)
    .map((filePath) => {
      const stat = NodeFS.statSync(filePath, { bigint: true });
      return `${NodePath.basename(filePath)}:${stat.size.toString()}:${stat.mtimeNs.toString()}`;
    })
    .join("|");
}

interface ParsedSegmentRow {
  readonly name: string;
  readonly inode: string;
  readonly offset: number;
  readonly windowHash: string;
  readonly lines: number;
}

export interface ReadSegmentsResult {
  readonly events: ReadonlyArray<KiokuEvent>;
  readonly broken: ReadonlyArray<string>;
  readonly segmentRows: ReadonlyArray<ParsedSegmentRow>;
}

function parseJsonlBuffer(
  data: Buffer,
  segmentName: string,
  firstLine = 1,
): { readonly events: ReadonlyArray<KiokuEvent>; readonly broken: ReadonlyArray<string> } {
  const events: Array<KiokuEvent> = [];
  const broken: Array<string> = [];
  const text = data.toString("utf8");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const lineNum = firstLine + i;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "invalid JSON";
      broken.push(`${segmentName}:${lineNum}: ${msg.slice(0, 200)}`);
      continue;
    }
    const validated = validateKiokuEvent(parsed);
    if (!validated.ok) {
      broken.push(`${segmentName}:${lineNum}: ${validated.error.slice(0, 200)}`);
      continue;
    }
    events.push(validated.event);
  }
  return { events, broken };
}

function readAllSegments(repoDir: string): ReadSegmentsResult {
  const byEid = new Map<string, KiokuEvent>();
  const broken: Array<string> = [];
  const segmentRows: Array<ParsedSegmentRow> = [];

  for (const filePath of listSegmentPaths(repoDir)) {
    const name = NodePath.basename(filePath);
    const stat = NodeFS.statSync(filePath, { bigint: true });
    const raw = NodeFS.readFileSync(filePath);
    const lastNewline = raw.lastIndexOf(0x0a);
    const complete = lastNewline === -1 ? Buffer.alloc(0) : raw.subarray(0, lastNewline + 1);
    const { events: parsed, broken: bad } = parseJsonlBuffer(complete, name, 1);
    for (const item of bad) broken.push(item);
    for (const event of parsed) {
      if (!byEid.has(event.eid)) {
        byEid.set(event.eid, event);
      }
    }
    const windowStart = Math.max(0, complete.length - WINDOW_BYTES);
    const windowHash = NodeCrypto.createHash("sha256")
      .update(complete.subarray(windowStart))
      .digest("hex");
    let lineCount = 0;
    for (const byte of complete) {
      if (byte === 0x0a) lineCount += 1;
    }
    segmentRows.push({
      name,
      inode: `${stat.dev.toString()}:${stat.ino.toString()}`,
      offset: complete.length,
      windowHash,
      lines: lineCount,
    });
  }

  return {
    events: [...byEid.values()],
    broken,
    segmentRows,
  };
}

/** Validate and atomically append events under `.kioku.lock` with torn-newline guard and 50 MiB rotation. */
export const appendEventsToLog = Effect.fn("KiokuStorage.appendEventsToLog")(function* (
  repoDir: string,
  events: ReadonlyArray<KiokuEvent>,
  lockOptions?: KiokuLockOptions,
) {
  if (events.length === 0) return null;
  for (const event of events) {
    const validated = validateKiokuEvent(event);
    if (!validated.ok) {
      return yield* new KiokuMemoryError({
        code: "validation",
        operation: "appendEvents",
        reason: `Event failed schema validation: ${validated.error}`,
      });
    }
  }

  const encoded = Buffer.from(
    events.map((event) => encodeJsonlEvent(event as unknown as Record<string, unknown>)).join(""),
    "utf8",
  );

  return yield* withKiokuLock(
    repoDir,
    KIOKU_LOG_LOCK_NAME,
    "appendEvents",
    Effect.try({
      try: () => {
        const target = selectTargetSegment(repoDir);
        const needsLeadingNewline = segmentMissingTrailingNewline(target);
        const payload = needsLeadingNewline
          ? Buffer.concat([Buffer.from("\n", "utf8"), encoded])
          : encoded;
        const fd = NodeFS.openSync(target, "a", 0o644);
        try {
          let written = 0;
          while (written < payload.length) {
            written += NodeFS.writeSync(fd, payload, written, payload.length - written);
          }
        } finally {
          NodeFS.closeSync(fd);
        }
        return target;
      },
      catch: (cause) =>
        new KiokuMemoryError({
          code: "storage",
          operation: "appendEvents",
          reason: "Failed to append events to Kioku JSONL segment.",
          cause,
        }),
    }),
    lockOptions,
  );
});

function populateSqliteDatabase(
  db: NodeSqlite.DatabaseSync,
  state: FoldedKiokuState,
  segmentRows: ReadonlyArray<ParsedSegmentRow>,
  signature: string,
): void {
  db.exec(SCHEMA_SQL);
  db.exec("BEGIN IMMEDIATE");
  try {
    const insertRecord = db.prepare(
      `INSERT INTO records (id, kind, type, name, description, body, account, repo, status, created, updated, extra)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const selectRecordRowid = db.prepare(`SELECT rowid FROM records WHERE id = ?`);
    const insertRecordsFts = db.prepare(
      `INSERT INTO records_fts (rowid, name, description, body) VALUES (?, ?, ?, ?)`,
    );
    const insertStFact = db.prepare(`INSERT INTO st_facts (id, data) VALUES (?, ?)`);
    for (const fact of state.facts.values()) {
      const extra = encodeSortedJson({
        source: fact.source ?? null,
        retired: fact.retired,
        actor: fact.actor,
      });
      insertRecord.run(
        fact.id,
        "fact",
        fact.type,
        fact.name,
        fact.description,
        fact.body,
        fact.account,
        fact.repo,
        fact.status,
        fact.created,
        fact.updated,
        extra,
      );
      const row = selectRecordRowid.get(fact.id) as { readonly rowid: number } | undefined;
      if (row) {
        insertRecordsFts.run(row.rowid, fact.name, fact.description, fact.body);
      }
      insertStFact.run(fact.id, encodeSortedJson(fact));
    }

    const insertStProblem = db.prepare(`INSERT INTO st_problems (id, data) VALUES (?, ?)`);
    for (const problem of state.problems.values()) {
      const extra = encodeSortedJson({
        slug: problem.slug,
        domain: problem.domain,
        opened_round: problem.openedRound,
        source: problem.source ?? null,
        status_reason: problem.statusReason,
        cites: problem.cites,
        actor: problem.actor,
      });
      insertRecord.run(
        problem.id,
        "problem",
        "problem",
        problem.name,
        "",
        problem.notes,
        problem.account,
        problem.repo,
        problem.status,
        problem.created,
        problem.updated,
        extra,
      );
      const row = selectRecordRowid.get(problem.id) as { readonly rowid: number } | undefined;
      if (row) {
        insertRecordsFts.run(row.rowid, problem.name, problem.slug, problem.notes);
      }
      insertStProblem.run(problem.id, encodeSortedJson(problem));
    }

    const insertAttempt = db.prepare(
      `INSERT INTO attempts (
        id, problem, author, round, sample, accepted, backfilled, what, files,
        predicted, domain, account, repo, created, observation, axis, assumption
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const selectAttemptRowid = db.prepare(`SELECT rowid FROM attempts WHERE id = ?`);
    const insertAttemptFile = db.prepare(
      `INSERT OR IGNORE INTO attempt_files (attempt_id, path) VALUES (?, ?)`,
    );
    const insertAttemptsFts = db.prepare(
      `INSERT INTO attempts_fts (rowid, what, assumption, missed, fixed) VALUES (?, ?, ?, ?, ?)`,
    );
    const insertStAttempt = db.prepare(`INSERT INTO st_attempts (id, data) VALUES (?, ?)`);
    for (const attempt of state.attempts.values()) {
      const obsJson = attempt.observation ? encodeSortedJson(attempt.observation) : null;
      insertAttempt.run(
        attempt.id,
        attempt.problem,
        attempt.author,
        attempt.round,
        attempt.sample,
        attempt.accepted ? 1 : 0,
        attempt.backfilled ? 1 : 0,
        attempt.what,
        encodeSortedJson(attempt.files),
        encodeSortedJson(attempt.predicted),
        attempt.domain,
        attempt.account,
        attempt.repo,
        attempt.created,
        obsJson,
        attempt.axis,
        attempt.assumption,
      );
      for (const filePath of attempt.files) {
        insertAttemptFile.run(attempt.id, filePath);
      }
      const row = selectAttemptRowid.get(attempt.id) as { readonly rowid: number } | undefined;
      if (row) {
        const missed = attempt.observation ? attempt.observation.missed.join("\n") : "";
        const fixed = attempt.observation ? attempt.observation.fixed.join("\n") : "";
        insertAttemptsFts.run(row.rowid, attempt.what, attempt.assumption, missed, fixed);
      }
      insertStAttempt.run(attempt.id, encodeSortedJson(attempt));
    }

    const insertFactLink = db.prepare(
      `INSERT INTO fact_links (
        from_id, to_id, edge_type, note, weight, account, repo, actor, created, updated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertStFactLink = db.prepare(`INSERT INTO st_fact_links (id, data) VALUES (?, ?)`);
    for (const link of state.factLinks.values()) {
      insertFactLink.run(
        link.fromId,
        link.toId,
        link.edgeType,
        link.note,
        link.weight,
        link.account,
        link.repo,
        link.actor,
        link.created,
        link.updated,
      );
      insertStFactLink.run(
        factLinkKey(link.fromId, link.toId, link.edgeType),
        encodeSortedJson(link),
      );
    }

    const insertSirkeLoop = db.prepare(
      `INSERT INTO sirke_loops (
        sirke_id, title, slug, status, depth, max_depth, budget, author, summary,
        account, repo, problem_id, attempt_id, winner_record_id, best_record_id,
        open_findings, axes_used_by_depth, spokes, status_line, escalated,
        created, updated, thread_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertStSirkeLoop = db.prepare(`INSERT INTO st_sirke_loops (id, data) VALUES (?, ?)`);
    for (const loop of state.sirkeLoops.values()) {
      insertSirkeLoop.run(
        loop.sirkeId,
        loop.title,
        loop.slug,
        loop.status,
        loop.depth,
        loop.maxDepth,
        loop.budget,
        loop.author,
        loop.summary,
        loop.account,
        loop.repo,
        loop.problemId,
        loop.attemptId,
        loop.winnerRecordId,
        loop.bestRecordId,
        encodeSortedJson(loop.openFindings),
        encodeSortedJson(loop.axesUsedByDepth),
        encodeSortedJson(loop.spokes),
        loop.statusLine,
        loop.escalated ? 1 : 0,
        loop.created,
        loop.updated,
        loop.threadId ?? null,
      );
      insertStSirkeLoop.run(loop.sirkeId, encodeSortedJson(loop));
    }

    const insertSirkeRecord = db.prepare(
      `INSERT INTO sirke_records (
        id, sirke_id, parent_record_id, kind, depth, axis, status, author, summary,
        findings, evidence, assumption, scores, problem_id, attempt_id, legacy_id,
        account, repo, at, eid, branch, thread_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertStSirkeRecord = db.prepare(`INSERT INTO st_sirke_records (id, data) VALUES (?, ?)`);
    for (const record of state.sirkeRecords.values()) {
      insertSirkeRecord.run(
        record.id,
        record.sirkeId,
        record.parentRecordId,
        record.kind,
        record.depth,
        record.axis,
        record.status,
        record.author,
        record.summary,
        encodeSortedJson(record.findings),
        encodeSortedJson(record.evidence),
        record.assumption,
        record.scores ? encodeSortedJson(record.scores) : null,
        record.problemId,
        record.attemptId,
        record.legacyId,
        record.account,
        record.repo,
        record.at,
        record.eid,
        record.branch ?? null,
        record.threadId ?? null,
      );
      insertStSirkeRecord.run(record.id, encodeSortedJson(record));
    }

    const insertAlias = db.prepare(`INSERT INTO aliases (alias, target) VALUES (?, ?)`);
    for (const [alias, target] of [...state.aliases.entries()].toSorted(([a], [b]) =>
      a.localeCompare(b),
    )) {
      insertAlias.run(alias, target);
    }

    const insertStSeen = db.prepare(`INSERT OR IGNORE INTO st_seen (eid) VALUES (?)`);
    for (const eid of state.seen) {
      insertStSeen.run(eid);
    }

    const insertStOrphan = db.prepare(
      `INSERT OR REPLACE INTO st_orphans (missing, eid, data) VALUES (?, ?, ?)`,
    );
    for (const [missing, orphanEvents] of state.orphans.entries()) {
      for (const orphanEvent of orphanEvents) {
        insertStOrphan.run(missing, orphanEvent.eid, encodeSortedJson(orphanEvent));
      }
    }

    const insertStAnomaly = db.prepare(`INSERT INTO st_anomalies (text) VALUES (?)`);
    for (const anomaly of state.anomalies) {
      insertStAnomaly.run(anomaly);
    }

    const insertAnomaly = db.prepare(`INSERT INTO anomalies (text) VALUES (?)`);
    for (const anomaly of collectAllAnomalies(state)) {
      insertAnomaly.run(anomaly);
    }

    const insertStBroken = db.prepare(`INSERT INTO st_broken (text) VALUES (?)`);
    for (const brokenLine of state.broken) {
      insertStBroken.run(brokenLine);
    }

    const insertStSegment = db.prepare(
      `INSERT INTO st_segments (name, inode, offset, window, lines) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const seg of segmentRows) {
      insertStSegment.run(seg.name, seg.inode, seg.offset, seg.windowHash, seg.lines);
    }

    const insertMeta = db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`);
    insertMeta.run("version", KIOKU_STATE_VERSION);
    insertMeta.run("last_key", state.lastKey);
    insertMeta.run("signature", signature);
    insertMeta.run("broken", encodeSortedJson(state.broken));

    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors after a failed transaction.
    }
    throw error;
  }
}

function isIndexUpToDate(dbPath: string, expectedSignature: string): boolean {
  if (!NodeFS.existsSync(dbPath)) return false;
  let db: NodeSqlite.DatabaseSync | null = null;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { open: true, readOnly: true });
    const rows = db
      .prepare(`SELECT key, value FROM meta WHERE key IN ('version', 'signature')`)
      .all() as Array<{ readonly key: string; readonly value: string }>;
    const meta = new Map(rows.map((row) => [row.key, row.value]));
    return (
      meta.get("version") === KIOKU_STATE_VERSION && meta.get("signature") === expectedSignature
    );
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/** Ensure `kioku.db` (STATE_VERSION = "5") matches segments and return the folded state. */
export const syncIndexAndLoadState = Effect.fn("KiokuStorage.syncIndexAndLoadState")(function* (
  repoDir: string,
  options: { readonly forceRebuild?: boolean; readonly lockOptions?: KiokuLockOptions } = {},
) {
  const dbPath = NodePath.join(repoDir, KIOKU_DB_NAME);
  const signature = yield* Effect.try({
    try: () => {
      NodeFS.mkdirSync(repoDir, { recursive: true });
      return computeSegmentSignature(repoDir);
    },
    catch: (cause) =>
      new KiokuMemoryError({
        code: "storage",
        operation: "syncIndex",
        reason: "Failed to inspect Kioku segment directory.",
        cause,
      }),
  });

  if (!options.forceRebuild && isIndexUpToDate(dbPath, signature)) {
    return yield* Effect.try({
      try: () => {
        const { events, broken } = readAllSegments(repoDir);
        return foldKiokuEvents(events, broken);
      },
      catch: (cause) =>
        new KiokuMemoryError({
          code: "storage",
          operation: "loadState",
          reason: "Failed to fold Kioku event segments.",
          cause,
        }),
    });
  }

  return yield* withKiokuLock(
    repoDir,
    KIOKU_DB_LOCK_NAME,
    "syncIndex",
    Effect.try({
      try: () => {
        const currentSig = computeSegmentSignature(repoDir);
        const { events, broken, segmentRows } = readAllSegments(repoDir);
        const state = foldKiokuEvents(events, broken);

        if (!options.forceRebuild && isIndexUpToDate(dbPath, currentSig)) {
          return state;
        }

        const tmpPath = NodePath.join(repoDir, `${KIOKU_DB_NAME}-tmp${process.pid}`);
        NodeFS.rmSync(tmpPath, { force: true });
        const db = new NodeSqlite.DatabaseSync(tmpPath);
        try {
          populateSqliteDatabase(db, state, segmentRows, currentSig);
        } finally {
          // Windows forbids renaming an open SQLite handle; always close before renameSync.
          db.close();
        }
        NodeFS.renameSync(tmpPath, dbPath);
        return state;
      },
      catch: (cause) =>
        new KiokuMemoryError({
          code: "storage",
          operation: "syncIndex",
          reason: "Failed to rebuild Kioku SQLite v5 index.",
          cause,
        }),
    }),
    options.lockOptions,
  );
});

function buildFtsMatchQuery(query: string): string | null {
  const rawTokens = query
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (rawTokens.length === 0) return null;
  const preferred = rawTokens.filter((token) => token.length > 1);
  const tokens = preferred.length > 0 ? preferred : rawTokens;
  return tokens.map((token) => `"${token}"`).join(" OR ");
}

function buildScopeSql(
  aliasPrefix: string,
  account: string | undefined,
  repo: string | undefined,
  allScopes: boolean,
): { readonly clause: string; readonly params: Array<string> } {
  if (allScopes || (account === undefined && repo === undefined)) {
    return { clause: "1=1", params: [] };
  }
  const parts: Array<string> = [];
  const params: Array<string> = [];
  if (account !== undefined) {
    parts.push(`${aliasPrefix}account = ?`);
    params.push(account);
  }
  if (repo !== undefined) {
    parts.push(`${aliasPrefix}repo IN (?, '*')`);
    params.push(repo);
  }
  return { clause: parts.join(" AND "), params };
}

export function queryFactsFts(
  repoDir: string,
  state: FoldedKiokuState,
  input: {
    readonly query: string;
    readonly account?: string;
    readonly repo?: string;
    readonly allScopes?: boolean;
    readonly type?: KiokuFactType;
    readonly includeRetired?: boolean;
    readonly limit?: number;
  },
): ReadonlyArray<KiokuFact> {
  const ftsQuery = buildFtsMatchQuery(input.query);
  if (ftsQuery === null) return [];

  const dbPath = NodePath.join(repoDir, KIOKU_DB_NAME);
  const db = new NodeSqlite.DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const scope = buildScopeSql("r.", input.account, input.repo, input.allScopes ?? false);
    const clauses = ["records_fts MATCH ?", "r.kind = 'fact'", scope.clause];
    const params: Array<string | number> = [ftsQuery, ...scope.params];
    if (input.type !== undefined) {
      clauses.push("r.type = ?");
      params.push(input.type);
    }
    if (!input.includeRetired) {
      clauses.push("r.status = 'active'");
    }
    const limit = Math.max(1, Math.min(200, input.limit ?? 20));
    params.push(limit);

    const rows = db
      .prepare(
        `SELECT r.id
         FROM records_fts
         JOIN records r ON r.rowid = records_fts.rowid
         WHERE ${clauses.join(" AND ")}
         ORDER BY bm25(records_fts), r.updated DESC, r.id
         LIMIT ?`,
      )
      .all(...params) as Array<{ readonly id: string }>;

    const results: Array<KiokuFact> = [];
    for (const row of rows) {
      const fact = state.facts.get(row.id);
      if (fact) results.push(fact);
    }
    return results;
  } finally {
    db.close();
  }
}

export function queryProblemsFts(
  repoDir: string,
  state: FoldedKiokuState,
  input: {
    readonly query?: string;
    readonly files?: ReadonlyArray<string>;
    readonly account?: string;
    readonly repo?: string;
    readonly allScopes?: boolean;
    readonly includeClosed?: boolean;
    readonly limit?: number;
  },
): ReadonlyArray<KiokuProblem> {
  const dbPath = NodePath.join(repoDir, KIOKU_DB_NAME);
  const db = new NodeSqlite.DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const scopeR = buildScopeSql("r.", input.account, input.repo, input.allScopes ?? false);
    const scopeA = buildScopeSql("a.", input.account, input.repo, input.allScopes ?? false);
    const statusClause = input.includeClosed ? "r.status != 'merged'" : "r.status = 'open'";
    const limit = Math.max(1, Math.min(200, input.limit ?? 20));

    const ftsQuery = input.query ? buildFtsMatchQuery(input.query) : null;
    const files = (input.files ?? []).map((f) => f.trim().replace(/\/+$/, "")).filter(Boolean);

    if (ftsQuery === null && files.length === 0) {
      const rows = db
        .prepare(
          `SELECT r.id
           FROM records r
           WHERE r.kind = 'problem' AND ${statusClause} AND ${scopeR.clause}
           ORDER BY r.updated DESC, r.id
           LIMIT ?`,
        )
        .all(...scopeR.params, limit) as Array<{ readonly id: string }>;
      return rows
        .map((row) => state.problems.get(row.id))
        .filter((item): item is KiokuProblem => item !== undefined);
    }

    const hitSources: Array<string> = [];
    const hitParams: Array<string | number> = [];

    if (ftsQuery !== null) {
      hitSources.push(
        `SELECT r.id AS problem, 0 AS overlap, bm25(records_fts) AS score
         FROM records_fts
         JOIN records r ON r.rowid = records_fts.rowid
         WHERE records_fts MATCH ? AND r.kind = 'problem' AND ${scopeR.clause}`,
      );
      hitParams.push(ftsQuery, ...scopeR.params);

      hitSources.push(
        `SELECT a.problem AS problem, 0 AS overlap, bm25(attempts_fts) AS score
         FROM attempts_fts
         JOIN attempts a ON a.rowid = attempts_fts.rowid
         WHERE attempts_fts MATCH ? AND ${scopeA.clause}`,
      );
      hitParams.push(ftsQuery, ...scopeA.params);
    }

    if (files.length > 0) {
      const fileConditions = files
        .map(() => `(af.path = ? OR (af.path >= ? AND af.path < ?))`)
        .join(" OR ");
      hitSources.push(
        `SELECT a.problem AS problem, 1 AS overlap, 0 AS score
         FROM attempt_files af
         JOIN attempts a ON a.id = af.attempt_id
         WHERE (${fileConditions}) AND ${scopeA.clause}`,
      );
      for (const file of files) {
        hitParams.push(file, `${file}/`, `${file}0`);
      }
      hitParams.push(...scopeA.params);
    }

    const rows = db
      .prepare(
        `WITH hits(problem, overlap, score) AS (${hitSources.join(" UNION ALL ")})
         SELECT r.id
         FROM hits
         JOIN records r ON r.id = hits.problem
         WHERE r.kind = 'problem' AND ${statusClause} AND ${scopeR.clause}
         GROUP BY r.id
         ORDER BY MAX(hits.overlap) DESC, MIN(hits.score), r.updated DESC, r.id
         LIMIT ?`,
      )
      .all(...hitParams, ...scopeR.params, limit) as Array<{ readonly id: string }>;

    return rows
      .map((row) => state.problems.get(row.id))
      .filter((item): item is KiokuProblem => item !== undefined);
  } finally {
    db.close();
  }
}

export interface GitRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export const runGitCommand = Effect.fn("KiokuStorage.runGitCommand")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  options: { readonly readOnly?: boolean } = {},
) {
  return yield* Effect.tryPromise({
    try: () =>
      new Promise<GitRunResult>((resolve, reject) => {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          ...(options.readOnly ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
        };
        NodeChildProcess.execFile(
          "git",
          args,
          { cwd, env, timeout: GIT_TIMEOUT_MS, windowsHide: true },
          (error, stdout, stderr) => {
            if (!error) {
              resolve({ exitCode: 0, stdout: String(stdout), stderr: String(stderr) });
              return;
            }
            const code =
              typeof error === "object" && error !== null && "code" in error
                ? (error as { readonly code?: unknown }).code
                : undefined;
            if (typeof code === "number") {
              resolve({ exitCode: code, stdout: String(stdout), stderr: String(stderr) });
              return;
            }
            reject(error);
          },
        );
      }),
    catch: (cause) =>
      new KiokuMemoryError({
        code: "git",
        operation: "git",
        reason: "Failed to execute git command in Kioku repository.",
        cause,
      }),
  });
});

export function unconfiguredGitSyncStatus(): KiokuGitSyncStatus {
  return {
    configured: false,
    repoDir: null,
    isGitRepo: false,
    branch: null,
    dirtyCount: 0,
    aheadCount: 0,
    behindCount: 0,
    hasRemote: false,
    lastError: null,
  };
}

export const inspectGitSyncStatus = Effect.fn("KiokuStorage.inspectGitSyncStatus")(function* (
  repoDir: string,
) {
  if (!NodeFS.existsSync(repoDir)) {
    return {
      configured: true,
      repoDir,
      isGitRepo: false,
      branch: null,
      dirtyCount: 0,
      aheadCount: 0,
      behindCount: 0,
      hasRemote: false,
      lastError: "Kioku repository directory does not exist.",
    } satisfies KiokuGitSyncStatus;
  }

  const inside = yield* runGitCommand(repoDir, ["rev-parse", "--is-inside-work-tree"], {
    readOnly: true,
  });
  if (inside.exitCode !== 0 || inside.stdout.trim() !== "true") {
    return {
      configured: true,
      repoDir,
      isGitRepo: false,
      branch: null,
      dirtyCount: 0,
      aheadCount: 0,
      behindCount: 0,
      hasRemote: false,
      lastError: null,
    } satisfies KiokuGitSyncStatus;
  }

  const branchRes = yield* runGitCommand(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"], {
    readOnly: true,
  });
  const branch =
    branchRes.exitCode === 0 && branchRes.stdout.trim().length > 0 ? branchRes.stdout.trim() : null;

  const statusRes = yield* runGitCommand(repoDir, ["status", "--porcelain"], { readOnly: true });
  const dirtyCount =
    statusRes.exitCode === 0
      ? statusRes.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0).length
      : 0;

  const remoteRes = yield* runGitCommand(repoDir, ["remote"], { readOnly: true });
  const hasRemote =
    remoteRes.exitCode === 0 &&
    remoteRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .some((line) => line.length > 0);

  let aheadCount = 0;
  let behindCount = 0;
  const countsRes = yield* runGitCommand(
    repoDir,
    ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
    { readOnly: true },
  );
  if (countsRes.exitCode === 0) {
    const parts = countsRes.stdout.trim().split(/\s+/);
    if (parts.length === 2) {
      const ahead = Number.parseInt(parts[0] ?? "0", 10);
      const behind = Number.parseInt(parts[1] ?? "0", 10);
      if (Number.isFinite(ahead)) aheadCount = ahead;
      if (Number.isFinite(behind)) behindCount = behind;
    }
  }

  return {
    configured: true,
    repoDir,
    isGitRepo: true,
    branch,
    dirtyCount,
    aheadCount,
    behindCount,
    hasRemote,
    lastError: null,
  } satisfies KiokuGitSyncStatus;
});

export function factLinksFromState(state: FoldedKiokuState): ReadonlyArray<KiokuFactLink> {
  return [...state.factLinks.values()];
}

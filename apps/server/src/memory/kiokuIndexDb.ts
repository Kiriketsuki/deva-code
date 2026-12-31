/**
 * The `kioku.db` v5 index of Python kioku (`kioku/index.py`). The schema, the column order and the
 * `st_*` JSON are the same as Python writes. A database that Deva writes hashes the same as one
 * that `kioku rebuild` writes, and either writer can read the other's file.
 *
 * Deva adds nothing to this file. Deva-only fields live in `deva-meta.jsonl`.
 */
import * as NodeSqlite from "node:sqlite";

import {
  compareKeys,
  resolveAlias,
  waitingAnomalies,
  type RawAttempt,
  type RawFact,
  type RawFactLink,
  type RawKiokuState,
  type RawProblem,
  type RawSirkeLoop,
  type RawSirkeRecord,
} from "./kiokuFold.ts";
import { encodeSortedJson, PythonFloat } from "./kiokuIds.ts";
import type { RawKiokuView } from "./kiokuState.ts";

export const KIOKU_DB_NAME = "kioku.db";
export const KIOKU_STATE_VERSION = "5";

export interface IndexSegmentRow {
  readonly name: string;
  readonly inode: string;
  readonly offset: number;
  readonly windowHash: string;
  readonly lines: number;
}

const SCHEMA_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE records (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, type TEXT NOT NULL,
  name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL,
  account TEXT NOT NULL, repo TEXT NOT NULL, status TEXT NOT NULL,
  created TEXT NOT NULL, updated TEXT NOT NULL, extra TEXT NOT NULL);
CREATE TABLE attempts (
  id TEXT PRIMARY KEY, problem TEXT NOT NULL, author TEXT NOT NULL,
  round TEXT NOT NULL, sample TEXT NOT NULL, accepted INTEGER NOT NULL,
  backfilled INTEGER NOT NULL, what TEXT NOT NULL, files TEXT NOT NULL,
  predicted TEXT NOT NULL, domain TEXT NOT NULL, account TEXT NOT NULL,
  repo TEXT NOT NULL, created TEXT NOT NULL, observation TEXT,
  axis TEXT NOT NULL DEFAULT '', assumption TEXT NOT NULL DEFAULT '');
CREATE TABLE attempt_files (
  attempt_id TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (attempt_id, path));
CREATE INDEX attempt_files_path ON attempt_files (path);
CREATE INDEX attempts_problem ON attempts (problem);
CREATE TABLE fact_links (
  from_id TEXT NOT NULL, to_id TEXT NOT NULL, edge_type TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '', weight REAL NOT NULL DEFAULT 1.0,
  account TEXT NOT NULL, repo TEXT NOT NULL, actor TEXT NOT NULL,
  created TEXT NOT NULL, updated TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, edge_type));
CREATE INDEX fact_links_to ON fact_links (to_id);
CREATE INDEX fact_links_scope ON fact_links (account, repo);
CREATE TABLE sirke_loops (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL DEFAULT '', title TEXT NOT NULL,
  status TEXT NOT NULL, account TEXT NOT NULL, repo TEXT NOT NULL,
  author TEXT NOT NULL, summary TEXT NOT NULL, problem_id TEXT,
  attempt_id TEXT, max_depth INTEGER NOT NULL DEFAULT 3,
  max_depth_seen INTEGER NOT NULL DEFAULT 0, budget INTEGER NOT NULL DEFAULT 6,
  spoke_count INTEGER NOT NULL DEFAULT 0, record_count INTEGER NOT NULL DEFAULT 1,
  winner_record_id TEXT, best_record_id TEXT, legacy_id TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE INDEX sirke_loops_scope ON sirke_loops (account, repo);
CREATE INDEX sirke_loops_problem ON sirke_loops (problem_id);
CREATE TABLE sirke_records (
  id TEXT PRIMARY KEY, sirke_id TEXT NOT NULL, parent_record_id TEXT,
  op TEXT NOT NULL, kind TEXT NOT NULL, depth INTEGER NOT NULL,
  axis TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, author TEXT NOT NULL,
  summary TEXT NOT NULL, findings TEXT NOT NULL DEFAULT '[]',
  evidence TEXT NOT NULL DEFAULT '[]', assumption TEXT NOT NULL DEFAULT '',
  scores TEXT, problem_id TEXT, attempt_id TEXT, winner_record_id TEXT,
  best_record_id TEXT, legacy_id TEXT NOT NULL DEFAULT '',
  account TEXT NOT NULL, repo TEXT NOT NULL, created TEXT NOT NULL);
CREATE INDEX sirke_records_loop ON sirke_records (sirke_id, created);
CREATE INDEX sirke_records_parent ON sirke_records (parent_record_id);
CREATE INDEX sirke_records_problem ON sirke_records (problem_id);
CREATE INDEX sirke_records_attempt ON sirke_records (attempt_id);
CREATE TABLE aliases (alias TEXT PRIMARY KEY, target TEXT NOT NULL);
CREATE TABLE anomalies (seq INTEGER PRIMARY KEY, text TEXT NOT NULL);
CREATE VIRTUAL TABLE records_fts USING fts5(
  name, description, body, tokenize='porter unicode61');
CREATE VIRTUAL TABLE attempts_fts USING fts5(
  what, assumption, missed, fixed, tokenize='porter unicode61');
CREATE TABLE st_facts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_problems (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_attempts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_fact_links (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_sirke_loops (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_sirke_records (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE st_seen (eid TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE st_orphans (missing TEXT NOT NULL, eid TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (missing, eid)) WITHOUT ROWID;
CREATE TABLE st_anomalies (text TEXT NOT NULL);
CREATE TABLE st_broken (text TEXT NOT NULL);
CREATE TABLE st_segments (name TEXT PRIMARY KEY, inode TEXT NOT NULL,
  offset INTEGER NOT NULL, window TEXT NOT NULL, lines INTEGER NOT NULL);
`;

const sortedEntries = <V>(map: ReadonlyMap<string, V>): Array<readonly [string, V]> =>
  [...map.entries()].toSorted(([a], [b]) => compareKeys(a, b));

function insertStateRows<V>(
  db: NodeSqlite.DatabaseSync,
  table: string,
  values: ReadonlyMap<string, V>,
): void {
  const insert = db.prepare(`INSERT INTO ${table} (id, data) VALUES (?, ?)`);
  for (const [id, value] of values.entries()) insert.run(id, encodeSortedJson(value));
}

function factRows(db: NodeSqlite.DatabaseSync, facts: ReadonlyMap<string, RawFact>): void {
  const insert = db.prepare(
    `INSERT INTO records (id, kind, type, name, description, body, account, repo, status, created, updated, extra)
     VALUES (?, 'fact', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const rowid = db.prepare(`SELECT rowid FROM records WHERE id = ?`);
  const fts = db.prepare(
    `INSERT INTO records_fts (rowid, name, description, body) VALUES (?, ?, ?, ?)`,
  );
  for (const [id, fact] of sortedEntries(facts)) {
    const extra = { source: fact.source, retired: fact.retired, actor: fact.actor };
    insert.run(
      id,
      fact.type,
      fact.name,
      fact.description,
      fact.body,
      fact.account,
      fact.repo,
      fact.retired ? "retired" : "active",
      fact.created,
      fact.updated,
      encodeSortedJson(extra),
    );
    const row = rowid.get(id) as { readonly rowid: number };
    fts.run(row.rowid, fact.name, fact.description, fact.body);
  }
}

function problemRows(db: NodeSqlite.DatabaseSync, problems: ReadonlyMap<string, RawProblem>): void {
  const insert = db.prepare(
    `INSERT INTO records (id, kind, type, name, description, body, account, repo, status, created, updated, extra)
     VALUES (?, 'problem', 'problem', ?, '', ?, ?, ?, ?, ?, ?, ?)`,
  );
  const rowid = db.prepare(`SELECT rowid FROM records WHERE id = ?`);
  const fts = db.prepare(
    `INSERT INTO records_fts (rowid, name, description, body) VALUES (?, ?, ?, ?)`,
  );
  for (const [id, problem] of sortedEntries(problems)) {
    const extra = {
      slug: problem.slug,
      domain: problem.domain,
      opened_round: problem.opened_round,
      source: problem.source,
      status_reason: problem.status_reason,
      cites: problem.cites,
      actor: problem.actor,
    };
    insert.run(
      id,
      problem.name,
      problem.notes,
      problem.account,
      problem.repo,
      problem.status,
      problem.created,
      problem.updated,
      encodeSortedJson(extra),
    );
    const row = rowid.get(id) as { readonly rowid: number };
    // Python indexes the slug in the description column of the search table.
    fts.run(row.rowid, problem.name, problem.slug, problem.notes);
  }
}

function attemptRows(
  db: NodeSqlite.DatabaseSync,
  attempts: ReadonlyMap<string, RawAttempt>,
  aliases: ReadonlyMap<string, string>,
): void {
  const insert = db.prepare(
    `INSERT INTO attempts (id, problem, author, round, sample, accepted, backfilled, what, files,
       predicted, domain, account, repo, created, observation, axis, assumption)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const rowid = db.prepare(`SELECT rowid FROM attempts WHERE id = ?`);
  const insertFile = db.prepare(
    `INSERT OR IGNORE INTO attempt_files (attempt_id, path) VALUES (?, ?)`,
  );
  const fts = db.prepare(
    `INSERT INTO attempts_fts (rowid, what, assumption, missed, fixed) VALUES (?, ?, ?, ?, ?)`,
  );
  for (const [id, attempt] of sortedEntries(attempts)) {
    const observation = attempt.observation;
    insert.run(
      id,
      resolveAlias(aliases, attempt.problem),
      attempt.author,
      attempt.round,
      attempt.sample || "",
      attempt.accepted ? 1 : 0,
      attempt.backfilled ? 1 : 0,
      attempt.what,
      encodeSortedJson(attempt.files),
      encodeSortedJson(attempt.predicted),
      attempt.domain,
      attempt.account,
      attempt.repo,
      attempt.created,
      observation !== null ? encodeSortedJson(observation) : null,
      attempt.axis,
      attempt.assumption,
    );
    for (const path of attempt.files) insertFile.run(id, path);
    const row = rowid.get(id) as { readonly rowid: number };
    fts.run(
      row.rowid,
      attempt.what,
      attempt.assumption,
      observation !== null ? observation.missed.join("\n") : "",
      observation !== null ? observation.fixed.join("\n") : "",
    );
  }
}

function factLinkRows(db: NodeSqlite.DatabaseSync, links: ReadonlyMap<string, RawFactLink>): void {
  const insert = db.prepare(
    `INSERT INTO fact_links (from_id, to_id, edge_type, note, weight, account, repo, actor, created, updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [, link] of sortedEntries(links)) {
    insert.run(
      link.from_id,
      link.to_id,
      link.edge_type,
      link.note,
      link.weight,
      link.account,
      link.repo,
      link.actor,
      link.created,
      link.updated,
    );
  }
}

function sirkeLoopRows(
  db: NodeSqlite.DatabaseSync,
  loops: ReadonlyMap<string, RawSirkeLoop>,
): void {
  const insert = db.prepare(
    `INSERT INTO sirke_loops (id, slug, title, status, account, repo, author, summary, problem_id,
       attempt_id, max_depth, max_depth_seen, budget, spoke_count, record_count, winner_record_id,
       best_record_id, legacy_id, created, updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [id, loop] of sortedEntries(loops)) {
    insert.run(
      id,
      loop.slug,
      loop.title,
      loop.status,
      loop.account,
      loop.repo,
      loop.author,
      loop.summary,
      loop.problem_id,
      loop.attempt_id,
      loop.max_depth,
      loop.max_depth_seen,
      loop.budget,
      loop.spoke_count,
      loop.record_count,
      loop.winner_record_id,
      loop.best_record_id,
      loop.legacy_id,
      loop.created,
      loop.updated,
    );
  }
}

function sirkeRecordRows(
  db: NodeSqlite.DatabaseSync,
  records: ReadonlyMap<string, RawSirkeRecord>,
): void {
  const insert = db.prepare(
    `INSERT INTO sirke_records (id, sirke_id, parent_record_id, op, kind, depth, axis, status, author,
       summary, findings, evidence, assumption, scores, problem_id, attempt_id, winner_record_id,
       best_record_id, legacy_id, account, repo, created)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [id, record] of sortedEntries(records)) {
    insert.run(
      id,
      record.sirke_id,
      record.parent_record_id,
      record.op,
      record.kind,
      record.depth,
      record.axis,
      record.status,
      record.author,
      record.summary,
      encodeSortedJson(record.findings),
      encodeSortedJson(record.evidence),
      record.assumption,
      record.scores !== null ? encodeSortedJson(record.scores) : null,
      record.problem_id,
      record.attempt_id,
      record.winner_record_id,
      record.best_record_id,
      record.legacy_id,
      record.account,
      record.repo,
      record.created,
    );
  }
}

/** Write the whole index into an empty database, in one transaction. Mirrors `index._full`. */
export function writeIndexDatabase(
  db: NodeSqlite.DatabaseSync,
  state: RawKiokuState,
  segmentRows: ReadonlyArray<IndexSegmentRow>,
  signature: string,
  replace = false,
): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    // A private assignment pins the index inode. Rebuild its known schema atomically in place.
    if (replace) {
      for (const [, name] of SCHEMA_SQL.matchAll(/^CREATE (?:VIRTUAL )?TABLE (\w+)/gm)) {
        db.exec("DROP TABLE IF EXISTS " + name);
      }
    }
    db.exec(SCHEMA_SQL);
    insertStateRows(db, "st_facts", state.facts);
    insertStateRows(db, "st_problems", state.problems);
    insertStateRows(db, "st_attempts", state.attempts);
    // Python converts the weight with `float()`, so its state JSON reads `1.0`, not `1`.
    insertStateRows(
      db,
      "st_fact_links",
      new Map(
        [...state.factLinks].map(([key, link]) => [
          key,
          { ...link, weight: new PythonFloat(link.weight) },
        ]),
      ),
    );
    insertStateRows(db, "st_sirke_loops", state.sirkeLoops);
    insertStateRows(db, "st_sirke_records", state.sirkeRecords);
    const insertSeen = db.prepare(`INSERT INTO st_seen (eid) VALUES (?)`);
    for (const eid of state.seen) insertSeen.run(eid);
    const insertOrphan = db.prepare(`INSERT INTO st_orphans (missing, eid, data) VALUES (?, ?, ?)`);
    for (const [missing, events] of state.orphans.entries()) {
      for (const event of events) insertOrphan.run(missing, event.eid, encodeSortedJson(event));
    }
    const insertAnomaly = db.prepare(`INSERT INTO st_anomalies (text) VALUES (?)`);
    for (const text of state.anomalies) insertAnomaly.run(text);
    const insertBroken = db.prepare(`INSERT INTO st_broken (text) VALUES (?)`);
    for (const text of state.broken) insertBroken.run(text);
    const insertSegment = db.prepare(
      `INSERT INTO st_segments (name, inode, offset, window, lines) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const row of segmentRows) {
      insertSegment.run(row.name, row.inode, row.offset, row.windowHash, row.lines);
    }

    attemptRows(db, state.attempts, state.aliases);
    factRows(db, state.facts);
    factLinkRows(db, state.factLinks);
    problemRows(db, state.problems);
    sirkeLoopRows(db, state.sirkeLoops);
    sirkeRecordRows(db, state.sirkeRecords);

    const insertAlias = db.prepare(`INSERT INTO aliases (alias, target) VALUES (?, ?)`);
    for (const [alias, target] of sortedEntries(state.aliases)) insertAlias.run(alias, target);
    db.exec(`INSERT INTO anomalies (text) SELECT text FROM (
        SELECT text FROM st_anomalies UNION ALL
        SELECT eid || ': ' || json_extract(data, '$.op') || ' names unknown record ' || missing
        FROM st_orphans) ORDER BY text`);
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
      // The original failure matters more than a failed rollback.
    }
    throw error;
  }
}

function parseRows<V>(db: NodeSqlite.DatabaseSync, table: string): Map<string, V> {
  const rows = db.prepare(`SELECT id, data FROM ${table}`).all() as Array<{
    readonly id: string;
    readonly data: string;
  }>;
  return new Map(rows.map((row) => [row.id, JSON.parse(row.data) as V]));
}

/**
 * Read the state from `kioku.db` without touching the event segments. Returns null when the
 * index is missing, has another version, or does not match `expectedSignature`. The meta check
 * and every read run in one read transaction, so a concurrent rebuild cannot mix two versions.
 */
export function readIndexState(dbPath: string, expectedSignature: string): RawKiokuView | null {
  let db: NodeSqlite.DatabaseSync | null = null;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { open: true, readOnly: true });
    db.exec("BEGIN");
    try {
      const meta = new Map(
        (
          db
            .prepare(`SELECT key, value FROM meta WHERE key IN ('version', 'signature', 'broken')`)
            .all() as Array<{ readonly key: string; readonly value: string }>
        ).map((row) => [row.key, row.value]),
      );
      if (
        meta.get("version") !== KIOKU_STATE_VERSION ||
        meta.get("signature") !== expectedSignature
      ) {
        return null;
      }
      const aliases = new Map(
        (
          db.prepare(`SELECT alias, target FROM aliases`).all() as Array<{
            readonly alias: string;
            readonly target: string;
          }>
        ).map((row) => [row.alias, row.target]),
      );
      const anomalies = (
        db.prepare(`SELECT text FROM anomalies ORDER BY text`).all() as Array<{
          readonly text: string;
        }>
      ).map((row) => row.text);
      return {
        facts: parseRows<RawFact>(db, "st_facts"),
        problems: parseRows<RawProblem>(db, "st_problems"),
        attempts: parseRows<RawAttempt>(db, "st_attempts"),
        factLinks: parseRows<RawFactLink>(db, "st_fact_links"),
        sirkeLoops: parseRows<RawSirkeLoop>(db, "st_sirke_loops"),
        sirkeRecords: parseRows<RawSirkeRecord>(db, "st_sirke_records"),
        aliases,
        anomalies,
        broken: JSON.parse(meta.get("broken") ?? "[]") as Array<string>,
      };
    } finally {
      db.exec("COMMIT");
    }
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** The view of a freshly folded state. It matches what `readIndexState` returns for that state. */
export function viewOfState(state: RawKiokuState): RawKiokuView {
  return {
    facts: state.facts,
    problems: state.problems,
    attempts: state.attempts,
    factLinks: state.factLinks,
    sirkeLoops: state.sirkeLoops,
    sirkeRecords: state.sirkeRecords,
    aliases: state.aliases,
    anomalies: [...state.anomalies, ...waitingAnomalies(state)].toSorted(compareKeys),
    broken: state.broken,
  };
}

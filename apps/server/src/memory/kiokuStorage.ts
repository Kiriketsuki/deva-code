// oxlint-disable effecttsgo/node-builtin-import -- Kioku storage requires atomic filesystem appends, SQLite v5 indexing, and git CLI execution.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import {
  type KiokuFact,
  type KiokuFactType,
  type KiokuGitSyncStatus,
  type KiokuProblem,
} from "@deva/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { KiokuMemoryError } from "./KiokuMemoryError.ts";
import { validateKiokuEvent, type KiokuEvent } from "./kiokuEvents.ts";
import { foldRawEvents } from "./kiokuFold.ts";
import { encodeJsonlEvent } from "./kiokuIds.ts";
import {
  KIOKU_DB_NAME,
  readIndexState,
  viewOfState,
  writeIndexDatabase,
  type IndexSegmentRow,
} from "./kiokuIndexDb.ts";
import {
  KIOKU_DB_LOCK_NAME,
  KIOKU_LOG_LOCK_NAME,
  withKiokuLock,
  type KiokuLockOptions,
} from "./kiokuLock.ts";
import {
  appendMetaLines,
  KIOKU_META_NAME,
  readMetaOverlay,
  type KiokuMetaLine,
  type KiokuMetaOverlay,
} from "./kiokuMeta.ts";
import { toFoldedState, type FoldedKiokuState, type RawKiokuView } from "./kiokuState.ts";

const DEFAULT_ROTATE_BYTES = 50 * 1024 * 1024;

const SEGMENT_RE = /^events(?:-(\d{4}))?\.jsonl$/;
const WINDOW_BYTES = 64 * 1024;
const GIT_TIMEOUT_MS = 20_000;
const RENAME_ATTEMPTS = 10;
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function rotateBytesLimit(): number {
  const raw = process.env.KIOKU_ROTATE_BYTES || process.env.SIM_ROTATE_BYTES;
  if (!raw) return DEFAULT_ROTATE_BYTES;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ROTATE_BYTES;
}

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

interface ReadSegmentsResult {
  readonly events: ReadonlyArray<KiokuEvent>;
  readonly broken: ReadonlyArray<string>;
  readonly segmentRows: ReadonlyArray<IndexSegmentRow>;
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
  const segmentRows: Array<IndexSegmentRow> = [];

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

const storageError = (operation: string, reason: string, cause: unknown) =>
  new KiokuMemoryError({ code: "storage", operation, reason, cause });

/**
 * Validate and append events. The caller holds `.kioku.lock`.
 * Metadata lines go first, so an event never exists without its metadata.
 * A torn last line gets a leading newline, and the segment rotates at 50 MiB.
 */
export const appendEventsLocked = Effect.fn("KiokuStorage.appendEventsLocked")(function* (
  repoDir: string,
  events: ReadonlyArray<KiokuEvent>,
  meta: ReadonlyArray<KiokuMetaLine> = [],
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

  return yield* Effect.try({
    try: () => {
      appendMetaLines(repoDir, meta);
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
      storageError("appendEvents", "Failed to append events to Kioku JSONL segment.", cause),
  });
});

// The fold deduplicates by ID. Compare every raw line before it can hide a conflicting retry.
export function reconcilePrivateEvent(
  repoDir: string,
  line: string,
  expected: ReadonlyMap<string, { digest: string; required: boolean }>,
  append: boolean,
  platform: NodeJS.Platform,
) {
  const files = listSegmentPaths(repoDir);
  const seen = new Set<string>();
  const payload = Buffer.from(line);
  let target: string | undefined;
  let offset = 0;
  for (const file of files) {
    const bytes = NodeFS.readFileSync(file);
    let start = 0;
    while (start < bytes.length) {
      const end = bytes.indexOf(10, start);
      if (end === -1) {
        const tail = bytes.subarray(start);
        if (
          !append ||
          file !== files.at(-1) ||
          target ||
          !payload.subarray(0, tail.length).equals(tail)
        )
          return false;
        target = file;
        offset = tail.length;
        break;
      }
      const raw = bytes.subarray(start, end + 1);
      const digest = NodeCrypto.createHash("sha256").update(raw).digest("hex");
      const known = expected.get(digest);
      if (!known || seen.has(digest)) return false;
      seen.add(digest);
      if (raw.equals(payload)) {
        target = file;
        offset = payload.length;
      }
      start = end + 1;
    }
  }
  for (const record of expected.values()) {
    if (record.required && !seen.has(record.digest)) return false;
  }
  if (!append) return offset === payload.length;
  const fd = NodeFS.openSync(target ?? selectTargetSegment(repoDir), "a", 0o600);
  try {
    if (offset < payload.length) NodeFS.writeFileSync(fd, payload.subarray(offset));
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
  if (platform !== "win32") {
    const directory = NodeFS.openSync(repoDir, "r");
    try {
      NodeFS.fsyncSync(directory);
    } finally {
      NodeFS.closeSync(directory);
    }
  }
  return true;
}

function writeIndexFile(
  tmpPath: string,
  events: ReadonlyArray<KiokuEvent>,
  broken: ReadonlyArray<string>,
  segmentRows: ReadonlyArray<IndexSegmentRow>,
  signature: string,
): RawKiokuView {
  const state = foldRawEvents(events, broken);
  NodeFS.rmSync(tmpPath, { force: true });
  const db = new NodeSqlite.DatabaseSync(tmpPath);
  try {
    writeIndexDatabase(db, state, segmentRows, signature);
  } finally {
    // Windows forbids renaming an open SQLite handle, so close before the rename.
    db.close();
  }
  return viewOfState(state);
}

/** Windows can refuse a rename while a scanner or a reader holds the target. Retry briefly. */
const renameIndexWithRetry = Effect.fn("KiokuStorage.renameIndexWithRetry")(function* (
  tmpPath: string,
  dbPath: string,
) {
  for (let attempt = 1; ; attempt += 1) {
    const failure = yield* Effect.sync((): unknown => {
      try {
        NodeFS.renameSync(tmpPath, dbPath);
        return null;
      } catch (error) {
        return error;
      }
    });
    if (failure === null) return;
    const code = (failure as NodeJS.ErrnoException).code ?? "";
    if (attempt >= RENAME_ATTEMPTS || !RENAME_RETRY_CODES.has(code)) {
      return yield* storageError(
        "syncIndex",
        "Failed to replace the Kioku SQLite v5 index.",
        failure,
      );
    }
    yield* Effect.sleep(Duration.millis(25 * attempt));
  }
});

const loadOverlay = (repoDir: string, operation: string) =>
  Effect.try({
    try: (): KiokuMetaOverlay => readMetaOverlay(repoDir),
    catch: (cause) =>
      storageError(operation, `Failed to read ${KIOKU_META_NAME}. Refusing to guess.`, cause),
  });

/**
 * Ensure `kioku.db` (STATE_VERSION = "5") matches the segments and return the mapped state.
 * When the saved index matches the segment signature, this reads the rows and never folds.
 * The overlay is read after the index, and metadata is appended before its event,
 * so every visible event has its metadata.
 */
export const syncIndexAndLoadState = Effect.fn("KiokuStorage.syncIndexAndLoadState")(function* (
  repoDir: string,
  options: { readonly forceRebuild?: boolean; readonly lockOptions?: KiokuLockOptions } = {},
) {
  const dbPath = NodePath.join(repoDir, KIOKU_DB_NAME);
  const signature = yield* Effect.try({
    try: () => {
      if (!options.lockOptions?.existingOnly) NodeFS.mkdirSync(repoDir, { recursive: true });
      else NodeFS.accessSync(repoDir);
      return computeSegmentSignature(repoDir);
    },
    catch: (cause) =>
      storageError("syncIndex", "Failed to inspect Kioku segment directory.", cause),
  });

  const finish = (view: RawKiokuView): Effect.Effect<FoldedKiokuState, KiokuMemoryError> =>
    loadOverlay(repoDir, "loadState").pipe(Effect.map((overlay) => toFoldedState(view, overlay)));

  if (!options.forceRebuild) {
    const saved = readIndexState(dbPath, signature);
    if (saved !== null) return yield* finish(saved);
    if (options.lockOptions?.existingOnly) {
      return yield* storageError("syncIndex", "Missing or stale Kioku index.", undefined);
    }
  }

  const rebuilt = yield* withKiokuLock(
    repoDir,
    KIOKU_DB_LOCK_NAME,
    "syncIndex",
    Effect.gen(function* () {
      const built = yield* Effect.try({
        try: () => {
          const currentSig = computeSegmentSignature(repoDir);
          if (!options.forceRebuild) {
            const saved = readIndexState(dbPath, currentSig);
            if (saved !== null) return { view: saved, tmpPath: null };
          }
          const { events, broken, segmentRows } = readAllSegments(repoDir);
          if (options.lockOptions?.existingOnly) {
            NodeFS.accessSync(dbPath);
            const db = new NodeSqlite.DatabaseSync(dbPath);
            try {
              db.exec("PRAGMA synchronous = EXTRA");
              writeIndexDatabase(db, foldRawEvents(events, broken), segmentRows, currentSig, true);
            } finally {
              db.close();
            }
            const view = readIndexState(dbPath, currentSig);
            if (!view) throw new Error("Cannot verify private index.");
            return { view, tmpPath: null };
          }
          const tmpPath = NodePath.join(repoDir, `${KIOKU_DB_NAME}-tmp${process.pid}`);
          const view = writeIndexFile(tmpPath, events, broken, segmentRows, currentSig);
          return { view, tmpPath };
        },
        catch: (cause) =>
          storageError("syncIndex", "Failed to rebuild Kioku SQLite v5 index.", cause),
      });
      if (built.tmpPath !== null) yield* renameIndexWithRetry(built.tmpPath, dbPath);
      return built.view;
    }),
    options.lockOptions,
  );
  return yield* finish(rebuilt);
});

/** Only a verified provisioning operation may initialize a private index. */
export function initializeEmptyKiokuIndex(repoDir: string) {
  const path = NodePath.join(repoDir, KIOKU_DB_NAME);
  if (!NodeFS.lstatSync(path, { throwIfNoEntry: false })) {
    NodeFS.closeSync(NodeFS.openSync(path, "wx", 0o600));
    const db = new NodeSqlite.DatabaseSync(path);
    try {
      writeIndexDatabase(db, foldRawEvents([], []), [], "");
    } finally {
      db.close();
    }
  }
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    // The folded view omits event IDs, pending references and search rows.
    for (const table of [
      "records",
      "attempts",
      "attempt_files",
      "records_fts",
      "attempts_fts",
      "fact_links",
      "sirke_loops",
      "sirke_records",
      "st_seen",
      "st_orphans",
      "st_segments",
    ]) {
      if (db.prepare("SELECT 1 FROM " + table + " LIMIT 1").get())
        throw new Error("Expected an empty Kioku index.");
    }
  } finally {
    db.close();
  }
}

/** Bind the native index and log lock to one root. Only personal stores may create on open. */
export function bindKiokuStorage(repoDir: string, existingOnly = false) {
  const lockOptions = { existingOnly };
  return {
    load: (forceRebuild = false) => syncIndexAndLoadState(repoDir, { forceRebuild, lockOptions }),
    withLogLock: <A, E, R>(operation: string, task: Effect.Effect<A, E, R>) =>
      withKiokuLock(repoDir, KIOKU_LOG_LOCK_NAME, operation, task, lockOptions),
  };
}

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
    // Python kioku stores a Deva decision fact as type "project". The overlay decides after the query.
    if (input.type !== undefined) {
      clauses.push("r.type = ?");
      params.push(input.type === "decision" ? "project" : input.type);
    }
    if (!input.includeRetired) {
      clauses.push("r.status = 'active'");
    }
    const limit = Math.max(1, Math.min(200, input.limit ?? 20));
    const overlayTyped = input.type === "project" || input.type === "decision";
    params.push(overlayTyped ? 200 : limit);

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
      if (fact && (input.type === undefined || fact.type === input.type)) results.push(fact);
      if (results.length >= limit) break;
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
  // The Deva overlay stays local, so it never counts as an unsynced change.
  const dirtyCount =
    statusRes.exitCode === 0
      ? statusRes.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.endsWith(KIOKU_META_NAME)).length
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

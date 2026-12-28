// oxlint-disable effecttsgo/node-builtin-import -- the link guard works on literal Node paths.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { protoFields } from "./AntigravityConfig.ts";
import { antigravityManagedPath, antigravityProfileRoot } from "./AntigravityProfilePaths.ts";

const isNativeSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));
const decodeSessionMetadata = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ cwd: Schema.String })),
);

// Field numbers from the runtime's TrajectoryMetadata proto in trajectory_metadata_blob.
const TRAJECTORY_WORKSPACES = 1;
const WORKSPACE_URI = 1;
const TRAJECTORY_SESSION_ID = 6;
const TRAJECTORY_WORKSPACE_URIS = 7;
const MAX_METADATA_BLOB_BYTES = 1024 * 1024;

// The database comes first: while a process on Windows holds it, no other file of the session goes.
// `.meta` is next, because `.meta` alone looks like a session that can resume.
const CONVERSATION_SUFFIXES = [".db", ".meta", ".db-wal", ".db-shm", ".db-journal"];
// Not `.system_generated/subagents`: without the database, only this list names the subagents.
const RUNTIME_FOLDERS = [
  ...["logs", "steps", "tasks", "messages"].map((name) => [".system_generated", name]),
  [".tempmediaStorage"],
];
// Messages of a settled thread name smaller files of the agent, so those stay.
const MAX_KEPT_FILE_BYTES = 1024 * 1024;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function decodeTrajectoryOwnership(blob: Uint8Array):
  | {
      readonly sessionId: string | undefined;
      readonly workspaceUris: ReadonlyArray<string>;
    }
  | undefined {
  try {
    let sessionId: string | undefined;
    const workspaceUris: Array<string> = [];
    for (const [field, value] of protoFields(blob)) {
      if (field === TRAJECTORY_SESSION_ID && sessionId === undefined) {
        const decoded = utf8Decoder.decode(value).trim();
        if (decoded.length > 0) sessionId = decoded;
      } else if (field === TRAJECTORY_WORKSPACES) {
        for (const [nestedField, nestedValue] of protoFields(value)) {
          if (nestedField !== WORKSPACE_URI) continue;
          const uri = utf8Decoder.decode(nestedValue).trim();
          if (uri.length > 0) workspaceUris.push(uri);
        }
      } else if (field === TRAJECTORY_WORKSPACE_URIS) {
        const uri = utf8Decoder.decode(value).trim();
        if (uri.length > 0) workspaceUris.push(uri);
      }
    }
    return { sessionId, workspaceUris };
  } catch {
    return undefined;
  }
}

async function readDatabaseWorkspacePaths(
  profileDirectory: string,
  sessionId: string,
): Promise<ReadonlyArray<string> | undefined> {
  const profileRoot = await antigravityProfileRoot(profileDirectory);
  if (profileRoot === undefined) return undefined;
  const databasePath = (
    await antigravityManagedPath(
      profileRoot,
      ["antigravity-acp", "conversations", `${sessionId}.db`],
      "file",
    )
  )?.path;
  if (databasePath === undefined) return undefined;

  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 100");
    const rows = database
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE length(data) <= ? LIMIT 2")
      .all(MAX_METADATA_BLOB_BYTES);
    if (rows.length !== 1) return undefined;
    const row = rows[0];
    if (
      row === null ||
      typeof row !== "object" ||
      !("data" in row) ||
      !(row.data instanceof Uint8Array)
    ) {
      return undefined;
    }
    const metadata = decodeTrajectoryOwnership(row.data);
    if (
      metadata === undefined ||
      metadata.workspaceUris.length === 0 ||
      (metadata.sessionId !== undefined && metadata.sessionId !== sessionId)
    ) {
      return undefined;
    }
    return metadata.workspaceUris.map((uri) => NodeURL.fileURLToPath(uri));
  } catch {
    return undefined;
  } finally {
    database?.close();
  }
}

// The runtime may store the resolved path (macOS `/var` -> `/private/var`) or another drive-letter case.
const pathKey = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
) {
  const resolved = yield* fs
    .realPath(target)
    .pipe(Effect.orElseSucceed(() => path.resolve(target)));
  return path.sep === "\\" ? resolved.toLowerCase() : resolved;
});

/**
 * Whether `cwd` is every (or, with `some`, one) workspace the runtime recorded for the native
 * session; `undefined` when it recorded none we can read.
 */
const sessionWorkspaceMatches = Effect.fnUntraced(function* (input: {
  readonly profileDirectory: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly some?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = path.join(
    input.profileDirectory,
    "antigravity-acp",
    "conversations",
    input.sessionId,
  );
  if (yield* fs.exists(`${base}.meta`)) {
    const metadata = yield* fs
      .readFileString(`${base}.meta`)
      .pipe(Effect.flatMap(decodeSessionMetadata));
    return metadata.cwd === input.cwd;
  }
  // Antigravity CLI 1.5+ writes no `.meta` sidecar; workspace URIs live in the session DB.
  const workspacePaths = yield* Effect.promise(() =>
    readDatabaseWorkspacePaths(input.profileDirectory, input.sessionId),
  );
  if (workspacePaths === undefined || workspacePaths.length === 0) return undefined;
  const cwdKey = yield* pathKey(fs, path, input.cwd);
  for (const workspacePath of workspacePaths) {
    const matches = (yield* pathKey(fs, path, workspacePath)) === cwdKey;
    if (matches === (input.some === true)) return matches;
  }
  return input.some !== true;
});

/**
 * The runtime binds a session's workspace at session/new and ignores the cwd sent with
 * session/resume, so a session recorded for another workspace cannot be resumed in `cwd`.
 * A session without a conversation file cannot resume either. The hourly clean-up removes it.
 */
export const antigravitySessionCannotResume = Effect.fn("antigravitySessionCannotResume")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessionId: string;
    readonly cwd: string;
  }) {
    if (!isNativeSessionId(input.sessionId)) return false;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const conversations = path.join(input.profileDirectory, "antigravity-acp", "conversations");
    const base = path.join(conversations, input.sessionId);
    if (!(yield* fs.exists(`${base}.db`)) && !(yield* fs.exists(`${base}.meta`))) return true;
    return (yield* sessionWorkspaceMatches({ ...input, some: true })) === false;
  },
  Effect.orElseSucceed(() => false),
);

/** Call after the process closes. The unique temporary cwd proves which session we own. */
export const removeAntigravitySessionFiles = Effect.fn("removeAntigravitySessionFiles")(
  function* (input: {
    readonly profileDirectory: string;
    readonly sessionId: string | undefined;
    readonly cwd: string;
  }) {
    const { sessionId } = input;
    if (sessionId === undefined || !isNativeSessionId(sessionId)) {
      return;
    }
    if ((yield* sessionWorkspaceMatches({ ...input, sessionId })) !== true) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const acpDirectory = path.join(input.profileDirectory, "antigravity-acp");
    const base = path.join(acpDirectory, "conversations", sessionId);

    for (const suffix of CONVERSATION_SUFFIXES) {
      yield* fs.remove(`${base}${suffix}`, { force: true });
    }
    yield* fs.remove(path.join(acpDirectory, "brain", sessionId), {
      recursive: true,
      force: true,
    });
    yield* fs.remove(path.join(acpDirectory, "annotations", `${sessionId}.pbtxt`), {
      force: true,
    });
  },
  Effect.catch(() => Effect.logWarning("Could not remove temporary Antigravity session files.")),
);

/**
 * `everything` of a session, only what the `runtime` made plus large files, or `nothing` to measure it.
 * A `subagent` is like `runtime`, but its inbox stays: "Subagent work" finds the launch in there.
 */
export type AntigravitySessionSweep = "everything" | "runtime" | "subagent" | "nothing";

interface SweepResult {
  readonly bytes: number;
  /** False when a file was in use or the sweep stopped, so a later sweep has work. */
  readonly complete: boolean;
}

const isRemoved = (removal: Promise<void>) =>
  removal.then(
    () => true,
    (cause: NodeJS.ErrnoException) => cause.code === "ENOENT",
  );

const keepsSmallFiles = (sweep: AntigravitySessionSweep) =>
  sweep === "runtime" || sweep === "subagent";

const isAbsent = (path: string) =>
  NodeFSP.lstat(path).then(
    () => false,
    (cause: NodeJS.ErrnoException) => cause.code === "ENOENT",
  );

/** `folder` passed the link guard. Each entry passes it too, so the sweep never enters a link. */
async function sweepFolder(
  folder: string,
  sweep: AntigravitySessionSweep,
  signal: AbortSignal,
): Promise<SweepResult> {
  let bytes = 0;
  let complete = true;
  const names = await NodeFSP.readdir(folder).catch(() => undefined);
  for (const name of names ?? []) {
    if (signal.aborted) return { bytes, complete: false };
    const child = await antigravityManagedPath(folder, [name], "directory");
    if (child !== undefined) {
      const inner = await sweepFolder(child.path, sweep, signal);
      bytes += inner.bytes;
      complete = inner.complete && complete;
      if (sweep === "everything" && !(await isRemoved(NodeFSP.rmdir(child.path)))) complete = false;
      continue;
    }
    // A link has no size here. Its removal leaves the target alone.
    const size = (await antigravityManagedPath(folder, [name], "file"))?.info.size ?? 0;
    if (keepsSmallFiles(sweep) && size <= MAX_KEPT_FILE_BYTES) continue;
    if (sweep === "nothing" || (await isRemoved(NodeFSP.unlink(NodePath.join(folder, name))))) {
      bytes += size;
    } else {
      complete = false;
    }
  }
  return { bytes, complete: complete && names !== undefined };
}

async function sweepSession(
  profileDirectory: string,
  sessionId: string,
  sweep: AntigravitySessionSweep,
  usageSaved: boolean,
  signal: AbortSignal,
): Promise<SweepResult> {
  const root = await antigravityProfileRoot(profileDirectory);
  if (root === undefined || !isNativeSessionId(sessionId)) return { bytes: 0, complete: true };
  // Only a certain "not there" proves that no unsaved database is left. Other errors prove nothing.
  const database = NodePath.join(root, "antigravity-acp", "conversations", `${sessionId}.db`);
  if (sweep !== "nothing" && !usageSaved && !(await isAbsent(database))) {
    return { bytes: 0, complete: false };
  }
  let bytes = 0;
  for (const segments of [
    ...CONVERSATION_SUFFIXES.map((suffix) => ["conversations", `${sessionId}${suffix}`]),
    ["annotations", `${sessionId}.pbtxt`],
  ]) {
    const file = await antigravityManagedPath(root, ["antigravity-acp", ...segments], "file");
    if (file === undefined) continue;
    if (sweep !== "nothing" && !(await isRemoved(NodeFSP.unlink(file.path)))) {
      return { bytes, complete: false };
    }
    bytes += file.info.size;
  }
  const brainSegments = ["antigravity-acp", "brain", sessionId];
  let complete = true;
  // The runtime folders go as a whole. The rest of the folder follows the rule of the sweep.
  for (const subfolder of keepsSmallFiles(sweep) ? [...RUNTIME_FOLDERS, []] : [[]]) {
    if (sweep === "subagent" && subfolder.at(-1) === "messages") continue;
    const segments = [...brainSegments, ...subfolder];
    const folder = await antigravityManagedPath(root, segments, "directory");
    if (folder === undefined) continue;
    const whole = subfolder.length > 0 || sweep === "everything";
    const swept = await sweepFolder(folder.path, whole ? "everything" : sweep, signal);
    bytes += swept.bytes;
    complete = swept.complete && complete;
    if (whole && !(await isRemoved(NodeFSP.rmdir(folder.path)))) complete = false;
  }
  return { bytes, complete };
}

/**
 * The caller proves that no open thread and no live process uses the session. Without `usageSaved`,
 * a session that has a database stays, because the Usage page reads its tokens only from there.
 */
export const sweepAntigravitySession = Effect.fn("sweepAntigravitySession")(
  (
    profileDirectory: string,
    sessionId: string,
    sweep: AntigravitySessionSweep,
    usageSaved: boolean,
  ) =>
    Effect.promise((signal) =>
      sweepSession(profileDirectory, sessionId, sweep, usageSaved, signal),
    ),
);

/**
 * All sessions in the profile by id, each with the path of its conversation database if it has one.
 * Undefined if a folder exists and cannot be read, because a missing session can be a parent in use.
 */
export const listAntigravitySessions = Effect.fn("listAntigravitySessions")(
  (profileDirectory: string) =>
    Effect.promise(async () => {
      const sessions = new Map<string, string | undefined>();
      const root = await antigravityProfileRoot(profileDirectory);
      if (root === undefined) return undefined;
      // A sweep ends with the brain folder, so an annotation is never alone.
      for (const name of ["conversations", "brain"]) {
        const path = NodePath.join(root, "antigravity-acp", name);
        const folder = await antigravityManagedPath(root, ["antigravity-acp", name], "directory");
        const entries = folder && (await NodeFSP.readdir(path).catch(() => undefined));
        if (entries === undefined && !(await isAbsent(path))) return undefined;
        for (const entry of entries ?? []) {
          const id = entry.split(".", 1)[0]!;
          if (!isNativeSessionId(id)) continue;
          const isDatabase = name === "conversations" && entry === `${id}.db`;
          if (isDatabase) sessions.set(id, NodePath.join(path, entry));
          else if (!sessions.has(id)) sessions.set(id, undefined);
        }
      }
      return sessions;
    }),
);

/**
 * The subagent sessions that a session lists, or undefined if the list exists and cannot be read.
 * Only this list proves the parent of a session that no thread names.
 */
export const listAntigravitySubagents = Effect.fn("listAntigravitySubagents")(
  (profileDirectory: string, sessionId: string) =>
    Effect.promise(async (): Promise<ReadonlyArray<string> | undefined> => {
      const root = await antigravityProfileRoot(profileDirectory);
      if (root === undefined) return undefined;
      const segments = ["antigravity-acp", "brain", sessionId, ".system_generated", "subagents"];
      if (await isAbsent(NodePath.join(root, ...segments))) return [];
      const folder = await antigravityManagedPath(root, segments, "directory");
      if (folder === undefined) return undefined;
      const names = await NodeFSP.readdir(folder.path).catch(() => undefined);
      return names
        ?.filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -".json".length))
        .filter(isNativeSessionId);
    }),
);

const warnRuntimeTempLeftovers = Effect.logWarning(
  "Could not remove leftover Antigravity runtime temp files.",
);

/**
 * Sweep only private runtimes before launch; Windows does not protect live extracted data files from deletion.
 * Moves leftovers aside and returns their slow deletion (seconds on Windows) to run off the startup path.
 */
export const retireAntigravityRuntimeTempDirs = Effect.fn("retireAntigravityRuntimeTempDirs")(
  function* (tempDirectory: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = path.dirname(tempDirectory);
    const prefix = `${path.basename(tempDirectory)}.old-`;
    if (yield* fs.exists(tempDirectory)) {
      yield* fs.makeTempDirectory({ directory: parent, prefix }).pipe(
        Effect.flatMap((retired) => fs.rename(tempDirectory, path.join(retired, "runtime"))),
        Effect.catch(() => fs.remove(tempDirectory, { recursive: true, force: true })),
      );
    }
    const entries = yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []));
    return Effect.forEach(
      entries.filter((entry) => entry.startsWith(prefix)),
      (entry) =>
        fs
          .remove(path.join(parent, entry), { recursive: true, force: true })
          .pipe(Effect.catch(() => warnRuntimeTempLeftovers)),
      { discard: true },
    );
  },
  Effect.catch(() => warnRuntimeTempLeftovers.pipe(Effect.as(Effect.void))),
);

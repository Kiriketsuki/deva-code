// oxlint-disable effecttsgo/node-builtin-import -- lstat, O_NOFOLLOW reads and positional tails prove read-only confinement.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { antigravityManagedPath } from "../provider/acp/AntigravityProfilePaths.ts";
import {
  backgroundStopOf,
  conversationSegments,
  EMPTY_BOARD_AGGREGATE,
  foldBoardLines,
  isActorSegment,
  isFlatConversationId,
  isHintSegment,
  isLeafSegment,
  isRealmSegment,
  parseJsonRecord,
  parseRoster,
  summarizeTranscriptLines,
  type SwarmBoardAggregate,
  type SwarmRoster,
  type TranscriptSummary,
} from "./SwarmBoardParsing.ts";

/**
 * Read-only access to `<profile>/antigravity-acp/brain/`. Every path goes through
 * `antigravityManagedPath`, which refuses links, and every open uses O_RDONLY with O_NOFOLLOW.
 * Nothing here creates, locks or writes a file.
 */

const BRAIN = ["antigravity-acp", "brain"] as const;
const SWARM = [".system_generated", "swarm"] as const;
const ROSTER_MAX_BYTES = 512 * 1024;
export const SIDE_FILE_MAX_BYTES = 64 * 1024;
const UNDELIVERED_MAX_BYTES = 512 * 1024;
const UNDELIVERED_MAX_ENTRIES = 256;
const TRANSCRIPT_TAIL_WINDOWS = [256 * 1024, 512 * 1024, 1024 * 1024] as const;
const BOARD_CHUNK_BYTES = 1024 * 1024;
/** A single board line longer than this is skipped rather than buffered. */
const BOARD_MAX_LINE_BYTES = 4 * 1024 * 1024;
const ANCHOR_BYTES = 64;
const ROSTER_SCAN_TTL_MS = 3000;
const ROSTER_SCAN_MAX_ENTRIES = 4096;
const CACHE_LIMIT = 512;
const READ_FLAGS = NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0);

export interface FileStamp {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

export const stampKey = (stamp: FileStamp | undefined) =>
  stamp === undefined ? "-" : `${stamp.dev}:${stamp.ino}:${stamp.size}:${stamp.mtimeMs}`;

const stampOf = (info: NodeFS.Stats): FileStamp => ({
  dev: info.dev,
  ino: info.ino,
  size: info.size,
  mtimeMs: info.mtimeMs,
});

function remember<K, V>(cache: Map<K, V>, key: K, value: V): V {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return value;
}

interface BoardCacheEntry {
  readonly stamp: FileStamp;
  readonly rosterKey: string;
  readonly readOffset: number;
  readonly head: Buffer;
  readonly tail: Buffer;
  readonly aggregate: SwarmBoardAggregate;
}

/** Per-service caches. The service owns one, so no state lives at module scope. */
export interface SwarmFileCaches {
  readonly rosters: Map<string, { readonly key: string; readonly roster: SwarmRoster | null }>;
  readonly boards: Map<string, BoardCacheEntry>;
  readonly transcripts: Map<string, { readonly key: string; readonly summary: TranscriptSummary }>;
  scan: {
    readonly builtAtMs: number;
    readonly profileRoot: string;
    readonly ids: ReadonlyArray<string>;
  } | null;
}

export const makeSwarmFileCaches = (): SwarmFileCaches => ({
  rosters: new Map(),
  boards: new Map(),
  transcripts: new Map(),
  scan: null,
});

export interface ManagedFile {
  readonly path: string;
  readonly stamp: FileStamp;
}

/** A file or folder below `brain/<conversation>/`, proven link-free; undefined otherwise. */
export async function brainEntry(
  profileRoot: string,
  conversationId: string,
  relative: ReadonlyArray<string>,
  kind: "file" | "directory",
): Promise<ManagedFile | undefined> {
  const segments = conversationSegments(conversationId);
  if (segments === null) return undefined;
  const found = await antigravityManagedPath(
    profileRoot,
    [...BRAIN, ...segments, ...relative],
    kind,
  ).catch(() => undefined);
  return found === undefined ? undefined : { path: found.path, stamp: stampOf(found.info) };
}

export const swarmFile = (profileRoot: string, swarmId: string, name: string) =>
  brainEntry(profileRoot, swarmId, [...SWARM, name], "file");

/** The brain folder of one conversation, lexically; used as a containment root. */
export function brainFolderOf(profileRoot: string, conversationId: string): string | null {
  const segments = conversationSegments(conversationId);
  return segments === null ? null : NodePath.join(profileRoot, ...BRAIN, ...segments);
}

/** Opens without following a link and proves the descriptor is the file that was checked. */
async function openChecked(file: ManagedFile) {
  const handle = await NodeFSP.open(file.path, READ_FLAGS);
  const info = await handle.stat();
  if (!info.isFile() || info.dev !== file.stamp.dev || info.ino !== file.stamp.ino) {
    await handle.close();
    return undefined;
  }
  return { handle, info };
}

async function readRange(handle: NodeFSP.FileHandle, start: number, length: number) {
  const buffer = Buffer.alloc(Math.max(0, length));
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
    if (bytesRead <= 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

/** The whole file as UTF-8 when it is at most `maxBytes`, else undefined. */
export async function readSmallFile(
  file: ManagedFile | undefined,
  maxBytes: number,
): Promise<string | undefined> {
  if (file === undefined || file.stamp.size > maxBytes) return undefined;
  const opened = await openChecked(file).catch(() => undefined);
  if (opened === undefined) return undefined;
  try {
    if (opened.info.size > maxBytes) return undefined;
    return (await readRange(opened.handle, 0, opened.info.size)).toString("utf8");
  } finally {
    await opened.handle.close();
  }
}

async function readRosterCached(
  caches: SwarmFileCaches,
  file: ManagedFile | undefined,
): Promise<SwarmRoster | null> {
  if (file === undefined) return null;
  const key = stampKey(file.stamp);
  const hit = caches.rosters.get(file.path);
  if (hit?.key === key) return hit.roster;
  const text = await readSmallFile(file, ROSTER_MAX_BYTES);
  const roster = text === undefined ? null : parseRoster(text);
  return remember(caches.rosters, file.path, { key, roster }).roster;
}

export interface BoardRead {
  readonly aggregate: SwarmBoardAggregate;
  readonly key: string;
}

export async function readBoardCached(
  caches: SwarmFileCaches,
  file: ManagedFile | undefined,
  roster: SwarmRoster,
  rosterKey: string,
): Promise<BoardRead> {
  if (file === undefined) return { aggregate: EMPTY_BOARD_AGGREGATE, key: "-" };
  const hit = caches.boards.get(file.path);
  if (
    hit !== undefined &&
    hit.rosterKey === rosterKey &&
    stampKey(hit.stamp) === stampKey(file.stamp)
  ) {
    return { aggregate: hit.aggregate, key: `${stampKey(hit.stamp)}:${hit.readOffset}` };
  }
  const opened = await openChecked(file).catch(() => undefined);
  if (opened === undefined) return { aggregate: EMPTY_BOARD_AGGREGATE, key: "-" };
  try {
    const { handle, info } = opened;
    const append =
      hit !== undefined &&
      hit.rosterKey === rosterKey &&
      hit.stamp.ino === info.ino &&
      info.size >= hit.readOffset &&
      (await anchorsMatch(handle, hit));
    const start = append ? hit.readOffset : 0;
    const folded = await foldFrom(
      handle,
      start,
      info.size,
      roster,
      append ? hit.aggregate : EMPTY_BOARD_AGGREGATE,
    );
    const entry: BoardCacheEntry = {
      stamp: stampOf(info),
      rosterKey,
      readOffset: folded.readOffset,
      head: await readRange(handle, 0, Math.min(ANCHOR_BYTES, folded.readOffset)),
      tail: await readRange(
        handle,
        Math.max(0, folded.readOffset - ANCHOR_BYTES),
        Math.min(ANCHOR_BYTES, folded.readOffset),
      ),
      aggregate: folded.aggregate,
    };
    remember(caches.boards, file.path, entry);
    return { aggregate: entry.aggregate, key: `${stampKey(entry.stamp)}:${entry.readOffset}` };
  } finally {
    await opened.handle.close();
  }
}

async function anchorsMatch(handle: NodeFSP.FileHandle, hit: BoardCacheEntry): Promise<boolean> {
  const head = await readRange(handle, 0, hit.head.length);
  if (!head.equals(hit.head)) return false;
  const tail = await readRange(handle, hit.readOffset - hit.tail.length, hit.tail.length);
  return tail.equals(hit.tail);
}

async function foldFrom(
  handle: NodeFSP.FileHandle,
  start: number,
  end: number,
  roster: SwarmRoster,
  initial: SwarmBoardAggregate,
) {
  let aggregate = initial;
  let position = start;
  let readOffset = start;
  let pending: Buffer = Buffer.alloc(0);
  let skipping = false;
  while (position < end) {
    const chunk = await readRange(handle, position, Math.min(BOARD_CHUNK_BYTES, end - position));
    if (chunk.length === 0) break;
    const chunkStart = position;
    position += chunk.length;
    const lastNewline = chunk.lastIndexOf(0x0a);
    if (lastNewline < 0) {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length > BOARD_MAX_LINE_BYTES) {
        pending = Buffer.alloc(0);
        skipping = true;
      }
      continue;
    }
    const complete = Buffer.concat([pending, chunk.subarray(0, lastNewline + 1)]);
    pending = Buffer.from(chunk.subarray(lastNewline + 1));
    readOffset = chunkStart + lastNewline + 1;
    const lines = complete.toString("utf8").split("\n");
    // The first line belongs to an over-long line already dropped.
    if (skipping) lines.shift();
    skipping = false;
    aggregate = foldBoardLines(aggregate, roster, lines);
  }
  return { aggregate, readOffset };
}

export async function readTranscriptSummaryCached(
  caches: SwarmFileCaches,
  file: ManagedFile | undefined,
): Promise<TranscriptSummary | undefined> {
  if (file === undefined) return undefined;
  const key = stampKey(file.stamp);
  const hit = caches.transcripts.get(file.path);
  if (hit?.key === key) return hit.summary;
  const opened = await openChecked(file).catch(() => undefined);
  if (opened === undefined) return undefined;
  try {
    const summary = await summarizeTail(opened.handle, opened.info.size);
    return summary === undefined
      ? undefined
      : remember(caches.transcripts, file.path, { key, summary }).summary;
  } finally {
    await opened.handle.close();
  }
}

async function summarizeTail(handle: NodeFSP.FileHandle, size: number) {
  for (const [index, window] of TRANSCRIPT_TAIL_WINDOWS.entries()) {
    const start = Math.max(0, size - window);
    const text = (await readRange(handle, start, size - start)).toString("utf8");
    const lines = text.split("\n");
    // A tail starts mid-line; the first piece is not a whole step.
    if (start > 0) lines.shift();
    const nonEmpty = lines.filter((line) => line.trim().length > 0);
    const lastWindow = start === 0 || index === TRANSCRIPT_TAIL_WINDOWS.length - 1;
    const summary = summarizeTranscriptLines(nonEmpty, {
      totalLines: nonEmpty.length,
      requireBoundary: !lastWindow,
    });
    if (summary !== null) return summary;
  }
  return undefined;
}

/**
 * Background commands whose end notice waits in `messages/undelivered/`. Such a notice does
 * not wake the member, so the transcript alone still shows the command running.
 */
export async function activeBackgroundCommands(
  profileRoot: string,
  conversationId: string,
  commands: ReadonlyArray<readonly [string, string]>,
): Promise<ReadonlyArray<readonly [string, string]>> {
  if (commands.length === 0) return commands;
  const messages = [".system_generated", "messages"];
  const folder = await brainEntry(
    profileRoot,
    conversationId,
    [...messages, "undelivered"],
    "directory",
  );
  if (folder === undefined) return commands;
  const entries = await NodeFSP.readdir(folder.path).catch(() => [] as Array<string>);
  const active = new Set(commands.map(([taskId]) => taskId));
  for (const entry of entries.slice(0, UNDELIVERED_MAX_ENTRIES)) {
    const id = entry.endsWith(".json") ? entry.slice(0, -5) : entry;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) continue;
    const file = await brainEntry(profileRoot, conversationId, [...messages, `${id}.json`], "file");
    const text = await readSmallFile(file, UNDELIVERED_MAX_BYTES);
    const message = text === undefined ? null : parseJsonRecord(text);
    if (message === null) continue;
    const stop = backgroundStopOf(
      typeof message.sender === "string" ? message.sender : "",
      typeof message.content === "string" ? message.content : "",
    );
    if (stop.all) return [];
    if (stop.taskId && active.delete(stop.taskId) && active.size === 0) return [];
  }
  return commands.filter(([taskId]) => active.has(taskId));
}

async function directoryNames(path: string): Promise<ReadonlyArray<string>> {
  const entries = await NodeFSP.readdir(path, { withFileTypes: true }).catch(() => []);
  // Dirents describe the entry itself, so a link is never listed as a folder.
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function qualifiedScopes(profileRoot: string): Promise<ReadonlyArray<string>> {
  const brain = NodePath.join(profileRoot, ...BRAIN);
  const scopes: Array<string> = [];
  for (const version of ["v1", "v2"] as const) {
    for (const realm of (await directoryNames(NodePath.join(brain, version))).filter(
      isRealmSegment,
    )) {
      const realmPath = NodePath.join(brain, version, realm);
      for (const actor of (await directoryNames(realmPath)).filter(isActorSegment)) {
        if (version === "v1") {
          scopes.push(`v1/${realm}/${actor}`);
          continue;
        }
        const hints = (await directoryNames(NodePath.join(realmPath, actor))).filter(isHintSegment);
        scopes.push(...hints.map((hint) => `v2/${realm}/${actor}/${hint}`));
      }
    }
  }
  return scopes;
}

async function qualifiedIds(profileRoot: string, leaf?: string): Promise<ReadonlyArray<string>> {
  const brain = NodePath.join(profileRoot, ...BRAIN);
  const ids: Array<string> = [];
  for (const scope of await qualifiedScopes(profileRoot)) {
    const leaves =
      leaf === undefined ? await directoryNames(NodePath.join(brain, ...scope.split("/"))) : [leaf];
    ids.push(...leaves.filter(isLeafSegment).map((name) => `${scope}/${name}`));
    if (ids.length > ROSTER_SCAN_MAX_ENTRIES) break;
  }
  return ids;
}

/** Swarm ids (conversations owning `members.json`), rescanned at most every 3 s. */
async function swarmIds(
  caches: SwarmFileCaches,
  profileRoot: string,
  nowMs: number,
): Promise<ReadonlyArray<string>> {
  const scan = caches.scan;
  if (
    scan !== null &&
    scan.profileRoot === profileRoot &&
    nowMs - scan.builtAtMs < ROSTER_SCAN_TTL_MS
  ) {
    return scan.ids;
  }
  const flat = (await directoryNames(NodePath.join(profileRoot, ...BRAIN))).filter(
    isFlatConversationId,
  );
  const candidates = [...flat, ...(await qualifiedIds(profileRoot))].slice(
    0,
    ROSTER_SCAN_MAX_ENTRIES,
  );
  const ids: Array<string> = [];
  for (const id of candidates) {
    if ((await swarmFile(profileRoot, id, "members.json")) !== undefined) ids.push(id);
  }
  caches.scan = { builtAtMs: nowMs, profileRoot, ids };
  return ids;
}

export interface LocatedSwarm {
  readonly swarmId: string;
  readonly roster: SwarmRoster | null;
  readonly rosterFile: ManagedFile;
}

export async function locateSwarm(
  caches: SwarmFileCaches,
  profileRoot: string,
  conversationId: string,
  nowMs: number,
): Promise<LocatedSwarm | null> {
  if (conversationSegments(conversationId) === null) return null;
  const owned = await swarmFile(profileRoot, conversationId, "members.json");
  if (owned !== undefined) {
    return {
      swarmId: conversationId,
      rosterFile: owned,
      roster: await readRosterCached(caches, owned),
    };
  }
  if (isFlatConversationId(conversationId)) {
    const matches: Array<LocatedSwarm> = [];
    for (const id of await qualifiedIds(profileRoot, conversationId)) {
      const file = await swarmFile(profileRoot, id, "members.json");
      if (file !== undefined)
        matches.push({
          swarmId: id,
          rosterFile: file,
          roster: await readRosterCached(caches, file),
        });
    }
    if (matches.length > 1) return null;
    if (matches[0] !== undefined) return matches[0];
  }
  for (const id of await swarmIds(caches, profileRoot, nowMs)) {
    const file = await swarmFile(profileRoot, id, "members.json");
    const roster = await readRosterCached(caches, file);
    if (
      file !== undefined &&
      roster?.members.some((member) => member.conversationId === conversationId)
    ) {
      return { swarmId: id, rosterFile: file, roster };
    }
  }
  return null;
}

// oxlint-disable effecttsgo/node-builtin-import -- The overlay file needs atomic appends and a torn-tail repair.
/**
 * `deva-meta.jsonl` holds the Deva-only fields that the Python kioku event schemas reject.
 * It is append-only and local, so `syncGit` never stages it. A caller appends a line under
 * the same `.kioku.lock` as its event and before that event, so no event lacks its metadata.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { encodeSortedJson } from "./kiokuIds.ts";

export const KIOKU_META_NAME = "deva-meta.jsonl";

export type KiokuMetaLine =
  | {
      readonly v: 1;
      readonly kind: "fact_type";
      readonly id: string;
      /** `ts` of the `fact.put` event that this line annotates. */
      readonly ts: string;
      readonly fact_type: "decision";
    }
  | {
      readonly v: 1;
      readonly kind: "sirke_record";
      readonly id: string;
      readonly branch?: string;
      readonly thread_id?: string;
    }
  | {
      readonly v: 1;
      readonly kind: "sirke_loop";
      readonly id: string;
      readonly thread_id: string;
    };

export interface KiokuRecordMeta {
  readonly branch: string | null;
  readonly threadId: string | null;
}

export interface KiokuMetaOverlay {
  /** Fact ID to the `ts` of the latest `fact.put` that Deva marked as a decision. */
  readonly decisionFacts: ReadonlyMap<string, string>;
  readonly recordMeta: ReadonlyMap<string, KiokuRecordMeta>;
  readonly loopThreads: ReadonlyMap<string, string>;
}

const EMPTY_META_OVERLAY: KiokuMetaOverlay = {
  decisionFacts: new Map(),
  recordMeta: new Map(),
  loopThreads: new Map(),
};

function metaPath(repoDir: string): string {
  return NodePath.join(repoDir, KIOKU_META_NAME);
}

function parseMetaLine(text: string): KiokuMetaLine {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("line is not a JSON object");
  }
  const line = parsed as Record<string, unknown>;
  if (line.v !== 1 || typeof line.id !== "string" || line.id.length === 0) {
    throw new Error("line needs v=1 and a string id");
  }
  switch (line.kind) {
    case "fact_type":
      if (typeof line.ts !== "string" || line.fact_type !== "decision") {
        throw new Error("fact_type line needs ts and fact_type=decision");
      }
      return line as unknown as KiokuMetaLine;
    case "sirke_record":
      if (
        (line.branch !== undefined && typeof line.branch !== "string") ||
        (line.thread_id !== undefined && typeof line.thread_id !== "string")
      ) {
        throw new Error("sirke_record line needs string branch and thread_id");
      }
      return line as unknown as KiokuMetaLine;
    case "sirke_loop":
      if (typeof line.thread_id !== "string") {
        throw new Error("sirke_loop line needs a string thread_id");
      }
      return line as unknown as KiokuMetaLine;
    default:
      throw new Error(`unknown kind ${String(line.kind)}`);
  }
}

/**
 * Read the overlay. A missing file is an empty overlay. A read error or a bad complete line
 * throws, because an empty overlay would hide a branch and open the push guard.
 * A last line without a newline is a torn write and is ignored.
 */
export function readMetaOverlay(repoDir: string): KiokuMetaOverlay {
  let raw: Buffer;
  try {
    raw = NodeFS.readFileSync(metaPath(repoDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_META_OVERLAY;
    throw error;
  }
  const complete = raw.subarray(0, raw.lastIndexOf(0x0a) + 1).toString("utf8");
  const decisionFacts = new Map<string, string>();
  const recordMeta = new Map<string, KiokuRecordMeta>();
  const loopThreads = new Map<string, string>();
  const lines = complete.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const text = (lines[index] ?? "").trim();
    if (text.length === 0) continue;
    let line: KiokuMetaLine;
    try {
      line = parseMetaLine(text);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "invalid line";
      throw new Error(`${KIOKU_META_NAME}:${index + 1}: ${reason}`, { cause: error });
    }
    if (line.kind === "fact_type") {
      const known = decisionFacts.get(line.id);
      if (known === undefined || line.ts > known) decisionFacts.set(line.id, line.ts);
    } else if (line.kind === "sirke_record") {
      recordMeta.set(line.id, {
        branch: line.branch ?? null,
        threadId: line.thread_id ?? null,
      });
    } else {
      loopThreads.set(line.id, line.thread_id);
    }
  }
  return { decisionFacts, recordMeta, loopThreads };
}

/**
 * Append lines. The caller holds `.kioku.lock`. A torn tail from an earlier crash is cut off
 * first, so the new line never joins a half line.
 */
export function appendMetaLines(repoDir: string, lines: ReadonlyArray<KiokuMetaLine>): void {
  if (lines.length === 0) return;
  const target = metaPath(repoDir);
  NodeFS.mkdirSync(repoDir, { recursive: true });
  const fd = NodeFS.openSync(target, "a+", 0o644);
  try {
    const size = NodeFS.fstatSync(fd).size;
    if (size > 0) {
      const existing = Buffer.alloc(size);
      NodeFS.readSync(fd, existing, 0, size, 0);
      const keep = existing.lastIndexOf(0x0a) + 1;
      if (keep < size) NodeFS.ftruncateSync(fd, keep);
    }
    const payload = Buffer.from(
      lines.map((line) => `${encodeSortedJson(line)}\n`).join(""),
      "utf8",
    );
    let written = 0;
    while (written < payload.length) {
      written += NodeFS.writeSync(fd, payload, written, payload.length - written);
    }
  } finally {
    NodeFS.closeSync(fd);
  }
}

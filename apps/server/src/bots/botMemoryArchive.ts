// oxlint-disable effecttsgo/node-builtin-import -- Seal bounded native segments and verify their exact bytes before staging.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { BotStoreId, BotRef } from "@deva/contracts";
import * as Schema from "effect/Schema";

import { isValidKiokuTs, kiokuIdPattern, newKiokuId } from "../memory/kiokuIds.ts";
import { KIOKU_META_NAME } from "../memory/kiokuMeta.ts";
import { listSegmentPaths } from "../memory/kiokuStorage.ts";
import { encodePrivateFact, safeFactText } from "./botPrivateFact.ts";
import { botPreferenceKey } from "./botPreferenceKey.ts";

export const maxArchiveBytes = 32 * 1024 * 1024;
export const maxEvents = 10000;
const header = Buffer.from("BotMemory\x01");
const sha = (data: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");
const id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_.:-]{1,256}$/));
const natural = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const time = Schema.String.check(Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/));
const evidence = Schema.Struct({
  runId: id,
  runRevision: positive,
  messageId: id,
  messageRevision: positive,
  start: Schema.Literal(0),
  end: positive,
  ordinal: natural,
});
const policy = Schema.Struct({
  event_id: id,
  event_ts: Schema.String,
  event_digest: Schema.String,
  fact_id: id,
  revision: positive,
  changes: natural,
  audience_id: id,
  sensitivity: Schema.Literal("private"),
  project_id: Schema.NullOr(id),
  status: Schema.Literals(["active", "superseded", "retired"]),
  preference_key: Schema.String,
  source_kind: Schema.Literals(["private_auto", "manual"]),
  source_id: id,
  ordinal: natural,
  evidence_json: Schema.NullOr(Schema.String),
  updated_at: time,
  expires_at: Schema.NullOr(time),
});
export type PolicyRow = typeof policy.Type;
type ArchiveOwner = BotRef & { storeId: BotStoreId; generation: number };
const file = Schema.Struct({ name: Schema.String, text: Schema.String });
type Entry = typeof file.Type;
const contents = Schema.Struct({
  manifest: Schema.Struct({
    version: Schema.Literal(1),
    homeEnvironmentId: id,
    botId: id,
    storeId: id,
    generation: positive,
    facts: natural,
    entries: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        bytes: natural,
        records: natural,
        sha256: Schema.String,
      }),
    ),
  }),
  files: Schema.Array(file).check(Schema.isMaxLength(1026)),
});
const strict = { onExcessProperty: "error" } as const;
const decode = Schema.decodeUnknownSync(contents, strict);
const decodeRow = Schema.decodeUnknownSync(policy, strict);
const decodeEvidence = Schema.decodeUnknownSync(evidence, strict);
const decodeOverlay = Schema.decodeUnknownSync(
  Schema.Struct({
    v: Schema.Literal(1),
    kind: Schema.Literal("fact_type"),
    id,
    ts: Schema.String,
    fact_type: Schema.Literal("decision"),
  }),
  strict,
);

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Cannot verify the Bot archive.");
}
function lines(text: string) {
  if (!text) return [];
  check(text.endsWith("\n"));
  const records = text.slice(0, -1).split("\n");
  check(
    records.length <= maxEvents && records.every((line) => line.length > 0 && line.length <= 16384),
  );
  return records;
}
const segmentName = (index: number) =>
  index === 0 ? "events.jsonl" : "events-" + String(index + 1).padStart(4, "0") + ".jsonl";
function describe(entry: Entry) {
  return {
    name: entry.name,
    bytes: Buffer.byteLength(entry.text),
    records: lines(entry.text).length,
    sha256: sha(entry.text),
  };
}
function validate(row: PolicyRow, body: string) {
  check(
    kiokuIdPattern("F").test(row.fact_id) &&
      kiokuIdPattern("E").test(row.event_id) &&
      isValidKiokuTs(row.event_ts) &&
      safeFactText(body) &&
      botPreferenceKey(body) === row.preference_key,
  );
  for (const at of [row.updated_at, row.expires_at]) if (at) check(Number.isFinite(Date.parse(at)));
  if (row.source_kind === "manual") check(row.ordinal === 0 && row.evidence_json === null);
  else {
    check(row.evidence_json && row.project_id);
    const ref = decodeEvidence(JSON.parse(row.evidence_json));
    check(ref.runId === row.source_id && ref.ordinal === row.ordinal && ref.end === body.length);
  }
}

function verify(owner: ArchiveOwner, archive: typeof contents.Type) {
  const { manifest, files } = archive;
  check(
    manifest.botId === owner.botId &&
      manifest.homeEnvironmentId === owner.homeEnvironmentId &&
      manifest.generation === owner.generation &&
      manifest.storeId === owner.storeId &&
      manifest.entries.length === files.length,
  );
  for (const [index, entry] of files.entries()) {
    const actual = describe(entry);
    const expected = manifest.entries[index]!;
    check(
      actual.name === expected.name &&
        actual.bytes === expected.bytes &&
        actual.records === expected.records &&
        actual.sha256 === expected.sha256,
    );
  }
  const ledger = files.at(-1);
  check(ledger?.name === "policy.jsonl");
  const rows = lines(ledger.text).map((line) => decodeRow(JSON.parse(line)));
  const pending = new Map(rows.map((row) => [row.event_id, row]));
  check(pending.size === rows.length);
  const overlay = files.at(-2)?.name === KIOKU_META_NAME ? files.at(-2) : undefined;
  const segments = files.slice(0, overlay ? -2 : -1);
  check(segments.length <= 1024);
  const latest = new Map<string, PolicyRow>();
  const events: Array<PolicyRow & { body: string; index: number }> = [];
  const references = new Set<string>();
  for (const [index, entry] of segments.entries()) {
    check(entry.name === segmentName(index) && entry.text);
    for (const line of lines(entry.text)) {
      const event: unknown = JSON.parse(line);
      check(
        typeof event === "object" &&
          event &&
          "eid" in event &&
          typeof event.eid === "string" &&
          "body" in event &&
          typeof event.body === "string",
      );
      const row = pending.get(event.eid);
      check(row && pending.delete(event.eid));
      validate(row, event.body);
      const raw = line + "\n";
      check(
        row.event_id.startsWith("b-" + owner.storeId + ".") &&
          sha(raw) === row.event_digest &&
          encodePrivateFact({
            ...row,
            store_id: owner.storeId,
            body: event.body,
          }) === raw,
      );
      const prior = latest.get(row.fact_id);
      check(
        prior
          ? prior.status === "superseded" &&
              prior.revision + prior.changes + 1 === row.revision &&
              prior.event_ts < row.event_ts &&
              prior.audience_id === row.audience_id &&
              prior.project_id === row.project_id
          : row.revision === 1,
      );
      references.add(row.fact_id + "@" + row.event_ts);
      latest.set(row.fact_id, row);
      events.push({ ...row, body: event.body, index });
    }
  }
  check(!pending.size && latest.size === manifest.facts);
  for (const row of latest.values()) check(row.status !== "superseded");
  if (overlay) {
    for (const line of lines(overlay.text)) {
      const meta = decodeOverlay(JSON.parse(line));
      check(references.delete(meta.id + "@" + meta.ts));
    }
  }
  return { events, overlay, segments };
}

// The writer holds the native lock. An interrupted append can exist on disk before publication.
export function snapshot(
  root: string,
  owner: ArchiveOwner,
  rows: readonly PolicyRow[],
  excluded: ReadonlySet<string>,
) {
  const files: Entry[] = [];
  const paths = listSegmentPaths(root);
  check(paths.length <= 1024 && rows.length <= maxEvents);
  let remaining = maxArchiveBytes;
  function read(path: string) {
    remaining -= NodeFS.statSync(path).size;
    check(remaining >= 0);
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      NodeFS.readFileSync(path),
    );
  }
  for (const [index, path] of paths.entries()) {
    check(NodePath.basename(path) === segmentName(index));
    const committed = lines(read(path)).filter((line) => !excluded.has(sha(line + "\n")));
    if (committed.length)
      files.push({ name: segmentName(files.length), text: committed.join("\n") + "\n" });
  }
  const meta = NodePath.join(root, KIOKU_META_NAME);
  if (NodeFS.existsSync(meta)) files.push({ name: KIOKU_META_NAME, text: read(meta) });
  files.push({
    name: "policy.jsonl",
    text: rows.map((row) => JSON.stringify(row) + "\n").join(""),
  });
  const archive = decode({
    manifest: {
      version: 1,
      ...owner,
      facts: new Set(rows.map((row) => row.fact_id)).size,
      entries: files.map(describe),
    },
    files,
  });
  verify(owner, archive);
  return archive;
}

export function sealArchive(archive: typeof contents.Type, key: NodeCrypto.KeyObject) {
  const raw = Buffer.from(JSON.stringify(archive));
  check(raw.length + header.length + 28 <= maxArchiveBytes);
  const nonce = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(header);
  const bytes = Buffer.concat([
    header,
    nonce,
    cipher.update(raw),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { bytes, archiveId: sha(bytes) };
}

export function openArchive(
  bytes: Buffer,
  key: NodeCrypto.KeyObject,
  owner: ArchiveOwner,
  storeId: BotStoreId,
) {
  const offset = header.length;
  check(
    bytes.length > offset + 28 &&
      bytes.length <= maxArchiveBytes &&
      bytes.subarray(0, offset).equals(header),
  );
  const decipher = NodeCrypto.createDecipheriv(
    "aes-256-gcm",
    key,
    bytes.subarray(offset, offset + 12),
  );
  decipher.setAAD(header);
  decipher.setAuthTag(bytes.subarray(-16));
  const raw = Buffer.concat([decipher.update(bytes.subarray(offset + 12, -16)), decipher.final()]);
  const archive = decode(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
  const { events, segments, overlay } = verify(owner, archive);
  const files = segments.map(({ name }) => ({ name, text: "" }));
  // Retained stores still own their event IDs. Preserve the logical fact and its entire revision history.
  const restored = events.map((row) => {
    const event_id = newKiokuId("E", "b-" + storeId);
    const line = encodePrivateFact({ ...row, store_id: storeId, event_id });
    check(line);
    files[row.index]!.text += line;
    return { ...row, event_id, event_digest: sha(line) };
  });
  if (overlay) files.push({ ...overlay });
  return { files, restored, archiveId: sha(bytes) };
}

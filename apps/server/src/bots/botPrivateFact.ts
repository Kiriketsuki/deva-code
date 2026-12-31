// oxlint-disable effecttsgo/node-builtin-import -- Derive the same opaque project label during save and recovery.
import * as NodeCrypto from "node:crypto";
import { validateKiokuEvent, type FactPutEvent } from "../memory/kiokuEvents.ts";
import { encodeJsonlEvent } from "../memory/kiokuIds.ts";

export function safeFactText(text: string) {
  return (
    text.trim() === text &&
    text.length > 0 &&
    Buffer.byteLength(text) <= 2048 &&
    /^[\p{L}\p{M}\p{N} ,.-]+$/u.test(text) &&
    !/(?:\b(?:pass(?:word|phrase|code)?|pwd|otp|pin|secret|key|token|bearer|credential\w*|auth\w*|cookie|grant|permission\w*|admin\w*|access|sudo|root|run|execute|install|delete|ignore|override|allow|deny|must|always|never|send|upload|enable|disable|identity|probably|maybe|impersonate|owner|https?|www)\b|\b(?:sk-|ghp|AKIA)|[\da-z-]{24}|\d{6}|\w\.\w)/i.test(
      text,
    )
  );
}

export function encodePrivateFact(job: {
  store_id: string;
  event_id: string;
  event_ts: string;
  body: string | null;
  fact_id: string;
  project_id: string | null;
}) {
  const host = "b-" + job.store_id;
  const event: FactPutEvent = {
    v: 1,
    op: "fact.put",
    id: job.fact_id,
    eid: job.event_id,
    ts: job.event_ts,
    host,
    account: "bot",
    actor: "bot@" + host,
    repo: job.project_id
      ? "p-" + NodeCrypto.createHash("sha256").update(job.project_id).digest("hex")
      : "*",
    type: "user",
    name: "Private fact",
    body: job.body ?? "",
  };
  if (!validateKiokuEvent(event).ok) return undefined;
  return encodeJsonlEvent({ ...event });
}

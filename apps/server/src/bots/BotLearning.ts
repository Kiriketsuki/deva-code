// oxlint-disable effecttsgo/node-builtin-import -- Digest canonical evidence and native event bytes.
import * as NodeCrypto from "node:crypto";

import {
  AuthSessionId,
  BotOperationId,
  CommandId,
  RunId,
  WS_METHODS,
  type BotId,
  type BotAudienceId,
  type BotStoreId,
  type BotError,
  type BotSendInput,
  type BotMemorySaveInput,
  type BotMemoryEditInput,
  type BotFactId,
  type ProjectId,
  type MessageId,
  type BotPrincipalId,
  type BotRef,
} from "@deva/contracts";
import { stableStringify } from "@deva/shared/relaySigning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { sessionIssuance } from "../auth/SessionStore.ts";
import { validateKiokuEvent, type FactPutEvent } from "../memory/kiokuEvents.ts";
import { encodeJsonlEvent, newKiokuId, nowKiokuTs } from "../memory/kiokuIds.ts";
import { AuthSessionRepository } from "../persistence/AuthSessions.ts";
import * as BotPolicy from "./BotPolicy.ts";
import { BotMemory } from "./BotMemory.ts";
import { BotStore } from "./BotStore.ts";
import { botPreferenceKey } from "./botPreferenceKey.ts";

interface Evidence {
  runId: RunId;
  runRevision: number;
  messageId: MessageId;
  messageRevision: number;
  start: number;
  end: number;
  ordinal: number;
}

// The home adapter reads the successful run and its original submission from the same SQL snapshot.
// Only the reference crosses the suggestion boundary. No model text enters the extractor.
interface Turn {
  evidence: Evidence;
  sessionId: AuthSessionId;
  send: BotSendInput;
  audienceId: BotAudienceId;
  projectId: ProjectId;
  origin: string;
  author: string;
  status: string;
  sensitivity: string;
  provenance: string;
  revision: number;
  epoch: number;
  generation: number;
  policyRevision: number;
  grantRevision: number;
}
type Stage = "metadata" | "append" | "index";
interface Source {
  resolve: Parameters<typeof BotPolicy.make>[0]["resolve"];
  turn: (run: RunId, ordinal: number) => Effect.Effect<Turn | undefined, BotError>;
  scope: (
    ref: BotRef,
    principalId: BotPrincipalId,
  ) => Effect.Effect<
    | { audienceId: BotAudienceId; grantRevision: number; projects: readonly ProjectId[] }
    | undefined,
    BotError
  >;
  checkpoint?: (stage: Stage) => Effect.Effect<void, BotError>;
}
type Manual = BotMemorySaveInput | BotMemoryEditInput;
type Status = "pending" | "failed" | "skipped" | "quarantined" | "saved";
interface Job {
  home_id: string;
  bot_id: BotId;
  store_id: BotStoreId;
  generation: number;
  policy_revision: number;
  active_revision: number;
  epoch: number;
  audience_id: BotAudienceId;
  source_kind: "private_auto" | "manual";
  source_id: string;
  ordinal: number;
  principal_id: BotPrincipalId;
  method:
    | typeof WS_METHODS.botsMemorySave
    | typeof WS_METHODS.botsMemoryEdit
    | typeof WS_METHODS.botsSend;
  input_digest: string;
  evidence_json: string | null;
  project_id: ProjectId | null;
  event_id: string;
  event_ts: string;
  event_digest: string | null;
  fact_id: BotFactId;
  revision: number;
  body: string | null;
  status: Status;
}
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const failure = (reason: BotError["reason"]) => Effect.fail({ _tag: "BotError", reason } as const);
const unavailable = { _tag: "BotError", reason: "memory_unavailable" } as const;
const skipped = (reason: string) => ({ status: "skipped", reason }) as const;
const result = (job: Job) => ({
  status: job.status,
  eventId: job.event_id,
  factId: job.fact_id,
  revision: job.revision,
});

// Match the entire trusted message so a safe substring cannot launder quoted instructions.
const preference =
  /^I (?:prefer|like|use) (?:tea|coffee|short|brief|concise|detailed|plain|simple|long|direct|clear|dark|light|weekly|daily|morning|evening|metric|imperial|green|black|hot|cold|bullet|markdown|text|email|quiet|small|large|early|late)(?: (?:answers|responses|replies|summaries|updates|reports|language|text|mode|themes?|units|meetings|tea|coffee|points|lists|notifications|fonts|breaks|calls|format|messages|paragraphs))?\.?$/i;
function safe(text: string) {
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
function verified(turn: Turn, ref: Evidence) {
  const text = turn.send.text;
  return (
    (turn.origin === "web" || turn.origin === "mobile") &&
    turn.status === "succeeded" &&
    turn.author === "nativeHuman" &&
    turn.provenance === "direct_private" &&
    turn.sensitivity === "private" &&
    ref.start === 0 &&
    ref.end === text.length &&
    ref.messageId.length > 0 &&
    ref.messageId.length <= 256 &&
    turn.projectId.length > 0 &&
    turn.projectId.length <= 256 &&
    Number.isSafeInteger(ref.runRevision) &&
    ref.runRevision > 0 &&
    Number.isSafeInteger(ref.messageRevision) &&
    ref.messageRevision > 0 &&
    stableStringify(turn.evidence) === stableStringify(ref) &&
    safe(text) &&
    preference.test(text)
  );
}

function encode(job: Job) {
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
    repo: job.project_id ? "p-" + hash(job.project_id) : "*",
    type: "user",
    name: "Private fact",
    body: job.body ?? "",
  };
  if (!validateKiokuEvent(event).ok) return undefined;
  return encodeJsonlEvent({ ...event });
}

const make = Effect.fn("BotLearning.make")(function* (source: Source) {
  const store = yield* BotStore;
  const memory = yield* BotMemory;
  const sessions = yield* AuthSessionRepository;
  const sql = yield* SqlClient.SqlClient;
  const policy = yield* BotPolicy.make(source);
  const checkpoint = (stage: Stage) => source.checkpoint?.(stage) ?? Effect.void;
  const sessionFor = Effect.fn("BotLearning.sessionFor")(function* (sessionId: AuthSessionId) {
    const row = yield* sessions.getById({ sessionId });
    if (Option.isNone(row)) return yield* failure("source_denied");
    return { ...row.value, issuance: sessionIssuance(sessionId) };
  });

  const inspect = Effect.fn("BotLearning.inspect")(function* (
    session: AuthenticatedSession,
    request: { turn: Turn; ref: Evidence } | { manual: Manual },
  ) {
    const turn = "turn" in request ? request.turn : undefined;
    const manual = "manual" in request ? request.manual : undefined;
    const input = manual ?? turn!.send;
    const { botId, text } = input;
    const method = manual
      ? "factId" in manual
        ? WS_METHODS.botsMemoryEdit
        : WS_METHODS.botsMemorySave
      : WS_METHODS.botsSend;
    const target = { homeEnvironmentId: store.home, botId };
    const principal = yield* policy.authorize(session, { method, input, target });
    if (principal.kind !== "nativeHuman") return yield* failure("source_denied");
    const scope = yield* source.scope(target, principal.principalId);
    const head = yield* store.get(botId);
    if (!scope) return yield* failure("not_found");
    if (head.state !== "active" && !(manual && head.state === "paused"))
      return yield* failure("source_denied");
    const { definition } = yield* store.get(botId, head.activeRevision ?? head.revision);
    const resource = definition.resources.memory;
    const current = head.definition.resources.memory;
    if (stableStringify(resource) !== stableStringify(current))
      return yield* failure("source_denied");
    if (!(yield* memory.assigned(definition))) return yield* failure("memory_unavailable");
    if (
      "turn" in request &&
      (!verified(request.turn, request.ref) ||
        request.turn.sessionId !== session.sessionId ||
        request.turn.audienceId !== scope.audienceId ||
        request.turn.grantRevision !== scope.grantRevision ||
        request.turn.revision !== head.activeRevision ||
        request.turn.epoch !== head.epoch ||
        request.turn.generation !== resource.generation ||
        request.turn.policyRevision !== resource.revision ||
        resource.learning !== "private_auto")
    )
      return yield* failure("source_denied");
    if (
      manual &&
      (manual.generation !== resource.generation || manual.expectedRevision !== resource.revision)
    )
      return yield* failure("revision_conflict");
    if (!safe(text)) return yield* failure("source_denied");
    const edit = manual && "factId" in manual ? manual : undefined;
    let projectId =
      turn?.projectId ?? (manual && "projectId" in manual ? manual.projectId : undefined) ?? null;
    let priorTime: string | undefined;
    if (edit) {
      const [prior] = yield* sql<{
        project_id: ProjectId | null;
        event_ts: string;
      }>`SELECT v.project_id,v.event_ts FROM bot_fact_data v
       WHERE v.store_id=${resource.storeId} AND v.generation=${resource.generation}
       AND v.audience_id=${scope.audienceId} AND v.fact_id=${edit.factId} AND v.revision=${edit.factRevision}
       AND (v.expires_at IS NULL OR julianday(v.expires_at)>julianday(${DateTime.formatIso(yield* DateTime.now)}))`;
      if (!prior) return yield* failure("revision_conflict");
      projectId = prior.project_id;
      priorTime = prior.event_ts;
    }
    if (
      projectId !== null &&
      (!definition.allowedProjects.includes(projectId) || !scope.projects.includes(projectId))
    )
      return yield* failure("source_denied");
    const digest = hash(
      stableStringify({
        request,
        scope,
        principal: principal.principalId,
        resource,
        epoch: head.epoch,
        active: head.activeRevision,
      }),
    );
    return { digest, projectId, resource, head, scope, edit, method, principal, priorTime };
  });

  const reserve = Effect.fn("BotLearning.reserve")(function* (
    session: AuthenticatedSession,
    request: { turn: Turn; ref: Evidence } | { manual: Manual },
  ) {
    const manual = "manual" in request ? request.manual : undefined;
    const ref = "ref" in request ? request.ref : undefined;
    const sourceId = manual?.commandId ?? ref!.runId;
    const ordinal = ref?.ordinal ?? 0;
    const kind = manual ? "manual" : "private_auto";
    const { digest, projectId, resource, head, scope, edit, method, principal, priorTime } =
      yield* inspect(session, request);
    const { storeId, generation } = resource;
    const { audienceId } = scope;
    const [prior] = yield* sql<Job>`SELECT * FROM bot_fact_intents WHERE home_id=${store.home}
    AND source_kind=${kind} AND source_id=${sourceId} AND ordinal=${ordinal}
    AND (${
      manual
        ? sql`principal_id=${principal.principalId} AND method=${method}`
        : sql`store_id=${storeId} AND generation=${generation} AND audience_id=${audienceId}`
    })`;
    if (prior) {
      if (prior.input_digest !== digest) return yield* failure("command_conflict");
      return result(prior);
    }
    const host = "b-" + storeId;
    const text = "turn" in request ? request.turn.send.text : request.manual.text;
    const now = nowKiokuTs();
    const timestamp =
      priorTime && priorTime >= now
        ? DateTime.formatIso(
            DateTime.add(DateTime.makeUnsafe(priorTime), { milliseconds: 1 }),
          ).replace("Z", "000Z")
        : now;
    const [job] = yield* sql<Job>`INSERT INTO bot_fact_intents
    (home_id,bot_id,store_id,generation,audience_id,source_kind,source_id,ordinal,principal_id,method,
     input_digest,policy_revision,active_revision,epoch,evidence_json,project_id,fact_id,revision,event_id,event_ts,body,status)
    VALUES (${store.home},${head.botId},${storeId},${generation},${audienceId},${kind},${sourceId},${ordinal},
      ${principal.principalId},${method},${digest},${resource.revision},${head.activeRevision ?? head.revision},${head.epoch},
      ${ref ? stableStringify(ref) : null},${projectId},${edit?.factId ?? newKiokuId("F", host)},${(edit?.factRevision ?? 0) + 1},
      ${newKiokuId("E", host)},${timestamp},${text},'pending') RETURNING *`;
    return result(job!);
  });

  const completed = Effect.fn("BotLearning.completed")(
    function* (ref: Evidence) {
      if (
        !Number.isSafeInteger(ref.ordinal) ||
        ref.ordinal < 0 ||
        !ref.runId ||
        ref.runId.length > 256
      )
        return skipped("invalid_evidence");
      const turn = yield* source.turn(ref.runId, ref.ordinal);
      if (!turn || !verified(turn, ref)) return skipped("invalid_evidence");
      return yield* reserve(yield* sessionFor(turn.sessionId), { turn, ref });
    },
    sql.withTransaction,
    Effect.catch((error) =>
      error._tag === "BotError" && error.reason === "command_conflict"
        ? failure("command_conflict")
        : Effect.succeed(
            error._tag === "BotError" && error.reason === "source_denied"
              ? skipped("source_denied")
              : ({ status: "failed" } as const),
          ),
    ),
  );

  const remember = Effect.fn("BotLearning.remember")(
    function* (session: AuthenticatedSession, manual: Manual) {
      const method = "factId" in manual ? WS_METHODS.botsMemoryEdit : WS_METHODS.botsMemorySave;
      const { principalId } = yield* policy.authorize(session, {
        method,
        input: manual,
        target: { homeEnvironmentId: store.home, botId: manual.botId },
      });
      const existing = yield* store.receipt({ principalId, method, commandId: manual.commandId });
      if (existing) {
        if (existing.inputDigest !== hash(stableStringify(manual)))
          return yield* failure("command_conflict");
        const [job] = yield* sql<Job>`SELECT * FROM bot_fact_intents WHERE home_id=${store.home}
      AND principal_id=${principalId} AND method=${method} AND source_id=${manual.commandId}`;
        if (!job) return yield* failure("memory_unavailable");
        return result(job);
      }
      return yield* reserve(session, { manual });
    },
    sql.withTransaction,
    Effect.mapError((error) => (error._tag === "BotError" ? error : unavailable)),
  );

  const lookup = Effect.fn("BotLearning.lookup")(function* (eventId: string) {
    const [job] =
      yield* sql<Job>`SELECT * FROM bot_fact_intents WHERE home_id=${store.home} AND event_id=${eventId}`;
    if (!job) return yield* failure("memory_unavailable");
    return job;
  });

  const fence = Effect.fn("BotLearning.fence")(function* (job: Job) {
    const session = yield* sessionFor(AuthSessionId.make(job.principal_id));
    const base = {
      botId: job.bot_id,
      commandId: CommandId.make(job.source_id),
      generation: job.generation,
      expectedRevision: job.policy_revision,
      text: job.body ?? "",
    };
    const manual =
      job.method === WS_METHODS.botsMemoryEdit
        ? { ...base, factId: job.fact_id, factRevision: job.revision - 1 }
        : { ...base, ...(job.project_id !== null ? { projectId: job.project_id } : {}) };
    const turn =
      job.source_kind === "private_auto"
        ? yield* source.turn(RunId.make(job.source_id), job.ordinal)
        : undefined;
    if (
      job.source_kind === "private_auto" &&
      (!turn ||
        stableStringify(turn.evidence) !== job.evidence_json ||
        turn.evidence.runId !== job.source_id ||
        turn.evidence.ordinal !== job.ordinal ||
        turn.send.text !== job.body)
    )
      return yield* failure("source_denied");
    const check = yield* inspect(session, turn ? { turn, ref: turn.evidence } : { manual });
    if (
      check.digest !== job.input_digest ||
      check.scope.audienceId !== job.audience_id ||
      check.resource.storeId !== job.store_id ||
      check.resource.generation !== job.generation ||
      check.resource.revision !== job.policy_revision ||
      check.head.epoch !== job.epoch ||
      (check.head.activeRevision ?? check.head.revision) !== job.active_revision ||
      check.projectId !== job.project_id ||
      check.head.botId !== job.bot_id ||
      check.method !== job.method
    )
      return yield* failure("source_denied");
    if (turn) {
      // Saved revisions keep their keys through correction and retirement. Only purge drops them.
      const [duplicate] = yield* sql`SELECT 1 FROM bot_fact_intents WHERE store_id=${job.store_id}
       AND generation=${job.generation} AND audience_id=${job.audience_id}
       AND (project_id IS ${job.project_id} OR project_id IS NULL) AND status='saved'
       AND preference_key=${botPreferenceKey(turn.send.text)} LIMIT 1`;
      if (duplicate) return yield* failure("source_denied");
    }
    return manual;
  });

  const publish = Effect.fn("BotLearning.publish")(function* (job: Job) {
    const current = yield* lookup(job.event_id);
    if (stableStringify(current) !== stableStringify(job))
      return yield* failure("memory_unavailable");
    const manual = yield* fence(job);
    const at = DateTime.formatIso(yield* DateTime.now);
    let expiry: string | null = null;
    if (job.revision > 1) {
      const updated = yield* sql<{
        expires_at: string | null;
      }>`UPDATE bot_fact_visibility SET status='superseded'
       WHERE store_id=${job.store_id} AND generation=${job.generation} AND audience_id=${job.audience_id}
       AND fact_id=${job.fact_id} AND revision+changes=${job.revision - 1} AND status='active' RETURNING expires_at`;
      if (!updated.length) return yield* failure("revision_conflict");
      expiry = updated[0]!.expires_at;
      yield* sql`UPDATE bots SET epoch=epoch+1 WHERE home_id=${store.home} AND bot_id=${job.bot_id}`;
    }
    yield* sql`INSERT INTO bot_fact_visibility
     (store_id,generation,audience_id,fact_id,revision,event_id,sensitivity,status,updated_at,expires_at)
     VALUES(${job.store_id},${job.generation},${job.audience_id},${job.fact_id},${job.revision},${job.event_id},'private','active',${at},${expiry})`;
    if (job.source_kind === "manual")
      yield* store.record(job.bot_id, {
        homeEnvironmentId: store.home,
        principalId: job.principal_id,
        method: job.method,
        inputDigest: hash(stableStringify(manual)),
        result: {
          commandId: manual.commandId,
          outcome: "applied",
          resultingRevision: job.revision,
          operationId: BotOperationId.make(job.event_id),
        },
      });
    yield* sql`UPDATE bot_fact_intents SET status='saved',reason=NULL,
      preference_key=${botPreferenceKey(job.body!)} WHERE event_id=${job.event_id}`;
  }, sql.withTransaction);

  const finish = Effect.fn("BotLearning.finish")(function* (
    id: string,
    status: "skipped" | "failed" | "quarantined",
    reason: string,
  ) {
    yield* sql`UPDATE bot_fact_intents SET status=${status},reason=${reason},attempts=attempts+1,
     body=CASE WHEN ${status}='skipped' THEN NULL ELSE body END
     WHERE event_id=${id} AND home_id=${store.home} AND status IN ('pending','failed')`;
  });

  const commitLearnedFact = Effect.fn("BotLearning.commitLearnedFact")(
    function* (id: string) {
      const initial = yield* lookup(id);
      if (initial.status !== "pending" && initial.status !== "failed") return result(initial);
      const write = memory.withWriter(
        initial.bot_id,
        initial.store_id,
        initial.generation,
        (writer) =>
          Effect.gen(function* () {
            const reserved = yield* lookup(id);
            if (reserved.status !== "pending" && reserved.status !== "failed") return;
            const line = encode(reserved);
            if (!line || (reserved.event_digest && hash(line) !== reserved.event_digest))
              return yield* finish(id, "quarantined", "event_conflict");
            // Native user facts have no overlay. Store their private metadata before the append.
            const job = yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* fence(reserved);
                yield* sql`UPDATE bot_fact_intents SET event_digest=${hash(line)} WHERE event_id=${id}`;
                return yield* lookup(id);
              }),
            );
            yield* checkpoint("metadata");
            const events = yield* sql<{
              event_digest: string;
              status: Status;
            }>`SELECT event_digest,status FROM bot_fact_intents
       WHERE store_id=${job.store_id} AND generation=${job.generation} AND event_digest IS NOT NULL`;
            const expected = new Map(
              events.map((row) => [
                row.event_digest,
                { digest: row.event_digest, required: row.status === "saved" },
              ]),
            );
            yield* sql.withTransaction(fence(job));
            yield* writer.verify;
            if (!(yield* writer.reconcile(line, expected, true)))
              return yield* finish(id, "quarantined", "event_conflict");
            yield* checkpoint("append");
            yield* writer.verify;
            const index = yield* writer.rebuild;
            yield* checkpoint("index");
            yield* writer.verify;
            const fact = index.facts.get(job.fact_id);
            if (
              !fact ||
              fact.updated !== job.event_ts ||
              fact.body !== job.body ||
              fact.retired ||
              index.broken.length ||
              index.anomalies.length ||
              !(yield* writer.reconcile(line, expected, false))
            )
              return yield* finish(id, "quarantined", "event_conflict");
            yield* publish(job);
          }),
      );
      yield* sql.withTransaction(fence(initial)).pipe(
        Effect.andThen(write),
        Effect.catch((error) => {
          if (error._tag === "BotError") {
            if (error.reason === "source_denied" || error.reason === "revision_conflict")
              return finish(id, "skipped", "source_denied");
            if (error.reason === "not_found") return finish(id, "quarantined", "missing_policy");
          }
          return finish(id, "failed", "memory_unavailable");
        }),
      );
      return result(yield* lookup(id));
    },
    Effect.mapError(() => unavailable),
  );

  const drain = Effect.fn("BotLearning.drain")(
    function* () {
      const jobs = yield* sql<{ event_id: string }>`SELECT event_id FROM bot_fact_intents
     WHERE home_id=${store.home} AND status IN ('pending','failed') ORDER BY attempts,sequence LIMIT 32`;
      for (const job of jobs) yield* commitLearnedFact(job.event_id);
    },
    Effect.mapError(() => unavailable),
  );
  // Only the home layer owns the retry loop. A completion can reserve in the chat transaction.
  yield* Effect.sleep("5 seconds").pipe(
    Effect.andThen(drain().pipe(Effect.ignore)),
    Effect.forever,
    Effect.forkScoped,
  );
  return { completed, remember, commitLearnedFact, drain };
});

export class BotLearning extends Context.Service<
  BotLearning,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotLearning") {}

export const layer = (source: Source) => Layer.effect(BotLearning, make(source));

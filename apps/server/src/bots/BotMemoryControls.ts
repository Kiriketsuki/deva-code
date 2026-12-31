// oxlint-disable effecttsgo/node-builtin-import -- Generate opaque store, operation and confirmation identifiers.
import * as NodeCrypto from "node:crypto";

import {
  BotOperationId,
  type BotStoreId,
  WS_METHODS,
  type BotDefinition,
  type BotError,
  type BotId,
  type BotMemoryClearInput,
  type BotMemoryEditInput,
  type BotMemoryFactInput,
  type BotMemoryOperationInput,
  type BotMemoryPurgeInput,
  type BotMemorySaveInput,
  type BotMemorySetPolicyInput,
  type BotPrincipalId,
  type BotReceipt,
  type BotReceiptInput,
  type BotRpcMethod,
} from "@deva/contracts";
import { stableStringify } from "@deva/shared/relaySigning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { BotLearning } from "./BotLearning.ts";
import { BotMemory } from "./BotMemory.ts";
import * as BotPolicy from "./BotPolicy.ts";
import { BotStore } from "./BotStore.ts";
import { bounded, digest, failure, makeViews, type ViewSource } from "./botMemoryViews.ts";

type Session = AuthenticatedSession;
type Command = BotMemoryOperationInput;
type Key = BotReceiptInput & { principalId: BotPrincipalId };
type Head = Effect.Success<ReturnType<BotStore["Service"]["get"]>>;
type Resource = BotDefinition["resources"]["memory"];
type Removal = BotMemoryPurgeInput | BotMemoryClearInput;
interface Source extends ViewSource {
  // The archive adapter removes only the immutable copy ID registered for this generation.
  removeBackup: (storeId: BotStoreId, copyId: string) => Effect.Effect<void, BotError>;
}

const make = Effect.fn("BotMemoryControls.make")(function* (source: Source) {
  const store = yield* BotStore;
  const memory = yield* BotMemory;
  const learning = yield* BotLearning;
  const sql = yield* SqlClient.SqlClient;
  const policy = yield* BotPolicy.make(source);
  const views = yield* makeViews(source);
  const home = store.home;
  const target = (botId: BotId) => ({ homeEnvironmentId: home, botId });

  const current = Effect.fn("BotMemoryControls.current")(function* (input: Command) {
    const head = yield* store.get(input.botId);
    const resource = head.definition.resources.memory;
    if (resource.revision !== input.expectedRevision || resource.generation !== input.generation)
      return yield* failure("revision_conflict");
    return { head, resource };
  });
  const prior = Effect.fn("BotMemoryControls.prior")(function* (key: Key, input: Command) {
    const receipt = yield* store.receipt(key);
    if (receipt && receipt.inputDigest !== digest(input)) return yield* failure("command_conflict");
    return receipt?.result;
  });
  const commit = Effect.fn("BotMemoryControls.commit")(function* (
    session: Session,
    method: BotRpcMethod,
    input: Command,
    apply: (
      key: Key,
      head: Head,
      resource: Resource,
    ) => Effect.Effect<number, BotError | import("effect/sql/SqlError").SqlError>,
  ) {
    return yield* policy.commit(
      session,
      { method, input, target: target(input.botId) },
      ({ principalId }) =>
        Effect.gen(function* () {
          const key = { principalId, method, commandId: input.commandId };
          const previous = yield* prior(key, input);
          if (previous) return previous;
          const { head, resource } = yield* current(input);
          const revision = yield* apply(key, head, resource);
          const result: BotReceipt = {
            commandId: input.commandId,
            outcome: "applied",
            resultingRevision: revision,
          };
          yield* store.record(input.botId, {
            homeEnvironmentId: home,
            principalId,
            method,
            inputDigest: digest(input),
            result,
          });
          return result;
        }),
    );
  }, Effect.mapError(bounded));

  const write = Effect.fn("BotMemoryControls.write")(function* (
    session: Session,
    input: BotMemorySaveInput | BotMemoryEditInput,
  ) {
    const job = yield* learning.remember(session, input);
    const saved = yield* learning.commitLearnedFact(job.eventId);
    if (saved.status !== "saved")
      return yield* failure(
        saved.status === "skipped" ? "revision_conflict" : "memory_unavailable",
      );
    return {
      commandId: input.commandId,
      outcome: "applied",
      resultingRevision: saved.revision,
      operationId: BotOperationId.make(saved.eventId),
    } satisfies BotReceipt;
  });
  const save = Effect.fn("BotMemoryControls.save")(function* (
    session: Session,
    input: BotMemorySaveInput,
  ) {
    if ("factId" in input) return yield* failure("invalid_input");
    return yield* write(session, input);
  });
  const edit = Effect.fn("BotMemoryControls.edit")(function* (
    session: Session,
    input: BotMemoryEditInput,
  ) {
    if (!("factId" in input)) return yield* failure("invalid_input");
    return yield* write(session, input);
  });

  const changeStatus = Effect.fn("BotMemoryControls.changeStatus")(function* (
    session: Session,
    input: BotMemoryFactInput,
    retire: boolean,
  ) {
    return yield* commit(
      session,
      retire ? WS_METHODS.botsMemoryRetire : WS_METHODS.botsMemoryReactivate,
      input,
      () =>
        Effect.gen(function* () {
          const { botId, factId, factRevision, generation, expectedRevision } = input;
          const view = yield* views.access(session, {
            botId,
            generation,
            expectedRevision,
            factId,
          });
          const now = yield* DateTime.now;
          const updated =
            yield* sql`UPDATE bot_fact_visibility SET status=${retire ? "retired" : "active"},
        changes=changes+1,updated_at=${DateTime.formatIso(now)} WHERE event_id IN (
          SELECT event_id FROM bot_fact_current WHERE ${views.visible(view, now)}
          AND status=${retire ? "active" : "retired"} AND fact_id=${factId} AND revision=${factRevision}
        ) RETURNING event_id`;
          if (!updated.length) return yield* failure("revision_conflict");
          yield* sql`UPDATE bots SET epoch=epoch+1 WHERE home_id=${home} AND bot_id=${botId}`;
          return factRevision + 1;
        }),
    );
  });

  const fence = Effect.fn("BotMemoryControls.fence")(function* (resource: Resource) {
    yield* sql`UPDATE bot_fact_intents SET status='skipped',body=NULL,reason='policy_changed'
      WHERE store_id=${resource.storeId} AND status IN ('pending','failed')`;
  });
  const revise = Effect.fn("BotMemoryControls.revise")(function* (
    key: Key,
    head: Head,
    next: Resource,
  ) {
    const change = (definition: BotDefinition, revision: number) => ({
      ...definition,
      revision,
      resources: { ...definition.resources, memory: next },
    });
    const epoch = head.epoch + 1;
    let revision = head.revision + 1;
    // Never activate unrelated staged profile edits when the manager changes memory.
    if (head.activeRevision && head.activeRevision !== head.revision) {
      const active = yield* store.get(head.botId, head.activeRevision);
      yield* store.save(key, change(active.definition, revision), revision, epoch);
      revision++;
    }
    yield* store.save(
      key,
      change(head.definition, revision),
      head.activeRevision ? head.revision + 1 : null,
      epoch,
    );
    return next.revision;
  });
  const setPolicy = Effect.fn("BotMemoryControls.setPolicy")(function* (
    session: Session,
    input: BotMemorySetPolicyInput,
  ) {
    return yield* commit(session, WS_METHODS.botsMemorySetPolicy, input, (key, head, resource) =>
      Effect.gen(function* () {
        if (!(yield* memory.assigned(head.definition))) return yield* failure("memory_unavailable");
        yield* fence(resource);
        return yield* revise(key, head, {
          ...resource,
          revision: resource.revision + 1,
          recall: input.recall,
          learning: input.learning,
        });
      }),
    );
  });

  const selection = Effect.fn("BotMemoryControls.selection")(function* (input: Removal) {
    const purge = "generations" in input;
    const generations = purge ? input.generations : [input.generation];
    const rows = yield* sql<{
      store_id: BotStoreId;
      generation: number;
    }>`SELECT store_id,generation FROM (
      SELECT home_id,bot_id,generation,store_id FROM bot_memory_provisions
      UNION ALL SELECT home_id,bot_id,generation,store_id FROM bot_memory_revocations
      ) WHERE home_id=${home} AND bot_id=${input.botId} AND generation<=${input.generation}
        AND ${sql.in("generation", generations)} ORDER BY generation`;
    if (rows.length !== generations.length) return yield* failure("generation_conflict");
    const copies =
      purge && input.managedBackups
        ? yield* sql<{ store_id: BotStoreId; copy_id: string }>`
      SELECT store_id,copy_id FROM bot_memory_backups WHERE ${sql.in(
        "store_id",
        rows.map((r) => r.store_id),
      )}
      ORDER BY store_id,copy_id`
        : [];
    return { rows, copies };
  });
  const confirm = Effect.fn("BotMemoryControls.confirm")(
    function* (
      session: Session,
      request:
        | Omit<BotMemoryClearInput, "confirmationDigest">
        | Omit<BotMemoryPurgeInput, "confirmationDigest">,
    ) {
      const method =
        "generations" in request ? WS_METHODS.botsMemoryPurge : WS_METHODS.botsMemoryClear;
      const input = { ...request, confirmationDigest: NodeCrypto.randomUUID() };
      const { principalId } = yield* policy.authorize(session, {
        method,
        input,
        target: target(input.botId),
      });
      const { head } = yield* current(input);
      const scope = yield* selection(input);
      const now = yield* DateTime.now;
      yield* sql`DELETE FROM bot_memory_confirmations WHERE expires_at<=${DateTime.formatIso(now)}`;
      yield* sql`INSERT INTO bot_memory_confirmations(token,home_id,bot_id,principal_id,digest,expires_at)
      VALUES(${input.confirmationDigest},${home},${input.botId},${principalId},${digest([method, input, scope, head.epoch])},
        ${DateTime.formatIso(DateTime.add(now, { minutes: 5 }))})`;
      return {
        confirmationDigest: input.confirmationDigest,
        generations: scope.rows.map((r) => r.generation),
        backups: scope.copies.map((r) => r.copy_id),
      };
    },
    sql.withTransaction,
    Effect.mapError(bounded),
  );
  const consume = Effect.fn("BotMemoryControls.consume")(function* (
    key: Key,
    input: Removal,
    head: Head,
  ) {
    const scope = yield* selection(input);
    const confirmed =
      yield* sql`DELETE FROM bot_memory_confirmations WHERE token=${input.confirmationDigest}
      AND home_id=${home} AND bot_id=${input.botId} AND principal_id=${key.principalId}
      AND digest=${digest([key.method, input, scope, head.epoch])} AND expires_at>${DateTime.formatIso(yield* DateTime.now)}
      RETURNING token`;
    if (!confirmed.length) return yield* failure("approval_stale");
    return scope;
  });

  const rotate = Effect.fn("BotMemoryControls.rotate")(function* (
    session: Session,
    input: BotMemoryClearInput | Command,
  ) {
    const clear = "confirmationDigest" in input;
    const method = clear ? WS_METHODS.botsMemoryClear : WS_METHODS.botsMemoryProvisionEmpty;
    const { botId, generation } = input;
    const next = generation + 1;
    const staged = yield* policy.commit(
      session,
      { method, input, target: target(botId) },
      ({ principalId }) =>
        Effect.gen(function* () {
          const key = { principalId, commandId: input.commandId, method };
          const previous = yield* prior(key, input);
          if (previous) return { previous };
          const { head, resource } = yield* current(input);
          const [revoked] =
            yield* sql`SELECT 1 FROM bot_memory_revocations WHERE store_id=${resource.storeId}`;
          if (clear === !!revoked) return yield* failure("memory_unavailable");
          const [pending] = yield* sql<{ operationId: string; storeId: BotStoreId; stage: string }>`
        SELECT operation_id AS operationId,store_id AS storeId,stage FROM bot_memory_provisions
        WHERE home_id=${home} AND bot_id=${botId} AND generation=${next}`;
          const stage = digest([key, input]);
          if (pending?.stage !== stage) {
            if (clear) yield* consume(key, input, head);
            if (!pending) {
              if (clear) {
                const [old] = yield* sql<{ identity: string }>`DELETE FROM bot_memory_assignments
              WHERE home_id=${home} AND bot_id=${botId} AND generation=${generation} RETURNING identity`;
                if (!old) return yield* failure("memory_unavailable");
                yield* sql`UPDATE bot_memory_provisions SET retained_identity=${old.identity} WHERE store_id=${resource.storeId}`;
              }
              yield* fence(resource);
              yield* sql`UPDATE bots SET epoch=epoch+1 WHERE home_id=${home} AND bot_id=${botId}`;
              yield* sql`INSERT INTO bot_memory_provisions (home_id,bot_id,generation,store_id,operation_id,stage)
            VALUES(${home},${botId},${next},${NodeCrypto.randomUUID()},${NodeCrypto.randomUUID()},${stage})`;
            } else {
              yield* sql`UPDATE bot_memory_provisions SET stage=${stage} WHERE store_id=${pending.storeId}`;
            }
          }
          const [row] = yield* sql<{
            operationId: string;
            storeId: BotStoreId;
          }>`SELECT operation_id AS operationId,store_id AS storeId
        FROM bot_memory_provisions WHERE home_id=${home} AND bot_id=${botId} AND generation=${next}`;
          return { row: { ...row!, generation: next, identity: null }, stage, key };
        }),
    );
    if (staged.previous) return staged.previous;
    const { row, stage, key } = staged;
    yield* memory.stageEmpty(botId, row, (identity) =>
      commit(session, method, input, (owner, head, resource) =>
        Effect.gen(function* () {
          const claimed =
            yield* sql`UPDATE bot_memory_provisions SET stage=NULL WHERE store_id=${row.storeId}
        AND stage=${stage} AND operation_id=${row.operationId} RETURNING store_id`;
          if (!claimed.length) return yield* failure("command_conflict");
          yield* sql`INSERT INTO bot_memory_assignments(home_id,bot_id,generation,identity)
        VALUES(${home},${botId},${next},${identity})`;
          return yield* revise(owner, head, {
            ...resource,
            storeId: row.storeId,
            generation: next,
            revision: resource.revision + 1,
          });
        }),
      ).pipe(Effect.asVoid),
    );
    const result = yield* prior(key, input);
    if (!result) return yield* failure("memory_unavailable");
    return result;
  }, Effect.mapError(bounded));

  const revoke = Effect.fn("BotMemoryControls.revoke")(function* (
    botId: BotId,
    storeId: BotStoreId,
    generation: number,
  ) {
    const [root] = yield* sql<{
      identity: string | null;
      operation_id: string;
    }>`SELECT COALESCE(p.retained_identity,a.identity) AS identity,p.operation_id
      FROM bot_memory_provisions p LEFT JOIN bot_memory_assignments a USING(home_id,bot_id,generation)
      WHERE p.home_id=${home} AND p.bot_id=${botId} AND p.store_id=${storeId} AND p.generation=${generation}`;
    if (!root) return;
    if (!root.identity) return yield* failure("memory_unavailable");
    yield* sql`INSERT INTO bot_memory_revocations(home_id,bot_id,generation,store_id,operation_id,identity)
      VALUES(${home},${botId},${generation},${storeId},${root.operation_id},${root.identity})`;
    yield* sql`DELETE FROM bot_memory_assignments WHERE home_id=${home} AND bot_id=${botId} AND generation=${generation}`;
    yield* sql`DELETE FROM bot_memory_citations WHERE store_id=${storeId}`;
    yield* sql`DELETE FROM bot_receipts WHERE home_id=${home} AND bot_id=${botId}
      AND (principal_id,method,command_id) IN (SELECT principal_id,method,source_id FROM bot_fact_intents
        WHERE store_id=${storeId} AND source_kind='manual')`;
    yield* sql`DELETE FROM bot_fact_visibility WHERE store_id=${storeId}`;
    yield* sql`DELETE FROM bot_fact_intents WHERE store_id=${storeId}`;
    yield* sql`DELETE FROM bot_memory_provisions WHERE store_id=${storeId}`;
  });

  const purge = Effect.fn("BotMemoryControls.purge")(function* (
    session: Session,
    input: BotMemoryPurgeInput,
  ) {
    const method = WS_METHODS.botsMemoryPurge;
    const { botId, commandId } = input;
    const plan = yield* policy.commit(
      session,
      { method, input, target: target(botId) },
      ({ principalId }) =>
        Effect.gen(function* () {
          const key = { principalId, method, commandId };
          const previous = yield* prior(key, input);
          if (previous) return { previous };
          const { head, resource } = yield* current(input);
          const scope = yield* consume(key, input, head);
          const [stage] =
            yield* sql`SELECT 1 FROM bot_memory_provisions WHERE home_id=${home} AND bot_id=${botId} AND stage IS NOT NULL`;
          if (stage) return yield* failure("revision_conflict");
          for (const row of scope.rows) yield* revoke(botId, row.store_id, row.generation);
          const revision = yield* revise(key, head, {
            ...resource,
            revision: resource.revision + 1,
          });
          // A crash between revocation and cleanup must never leave a successful receipt.
          const result: BotReceipt = {
            commandId,
            outcome: "uncertain",
            reason: "memory_unavailable",
            resultingRevision: revision,
          };
          yield* store.record(botId, {
            homeEnvironmentId: home,
            principalId,
            method,
            inputDigest: digest(input),
            result,
          });
          return { scope, result, principalId };
        }),
    );
    if (plan.previous) return plan.previous;
    let complete = true;
    for (const row of plan.scope.rows) {
      if (!(yield* Effect.isSuccess(memory.removeRevoked(botId, row.generation)))) complete = false;
    }
    for (const copy of plan.scope.copies) {
      if (yield* Effect.isSuccess(source.removeBackup(copy.store_id, copy.copy_id))) {
        yield* sql`DELETE FROM bot_memory_backups WHERE store_id=${copy.store_id} AND copy_id=${copy.copy_id}`;
      } else complete = false;
    }
    if (!complete) return plan.result;
    const result: BotReceipt = {
      commandId,
      outcome: "applied",
      resultingRevision: plan.result.resultingRevision!,
    };
    yield* sql`UPDATE bot_receipts SET result_json=${stableStringify(result)}
      WHERE home_id=${home} AND principal_id=${plan.principalId} AND method=${method} AND command_id=${commandId}`;
    return result;
  }, Effect.mapError(bounded));

  return {
    list: views.list,
    get: views.get,
    openView: views.openView,
    save,
    edit,
    setPolicy,
    confirm,
    purge,
    retire: (session: Session, input: BotMemoryFactInput) => changeStatus(session, input, true),
    reactivate: (session: Session, input: BotMemoryFactInput) =>
      changeStatus(session, input, false),
    clear: (session: Session, input: BotMemoryClearInput) =>
      "confirmationDigest" in input ? rotate(session, input) : failure("invalid_input"),
    provisionEmpty: (session: Session, input: Command) =>
      "confirmationDigest" in input ? failure("invalid_input") : rotate(session, input),
  };
});

export class BotMemoryControls extends Context.Service<
  BotMemoryControls,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotMemoryControls") {}
export const layer = (source: Source) => Layer.effect(BotMemoryControls, make(source));

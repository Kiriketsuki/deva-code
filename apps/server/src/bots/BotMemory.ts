// oxlint-disable effecttsgo/node-builtin-import -- Opaque operation and Kioku host identifiers.
import * as NodeCrypto from "node:crypto";

import type { BotDefinition, BotError, BotId, BotStoreId } from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { newKiokuId } from "../memory/kiokuIds.ts";
import { KIOKU_DB_LOCK_NAME, withKiokuLock } from "../memory/kiokuLock.ts";
import {
  bindKiokuStorage,
  initializeEmptyKiokuIndex,
  reconcilePrivateEvent,
} from "../memory/kiokuStorage.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotStore from "./BotStore.ts";
import { snapshot, type PolicyRow, type openArchive } from "./botMemoryArchive.ts";
import { botMemoryRoot } from "./botMemoryRoot.ts";

interface Locations {
  readonly runtime: string;
  readonly workspaces: readonly string[];
  readonly guestDisks: readonly string[];
}

type Restore = ReturnType<typeof openArchive>;
interface Provision {
  readonly storeId: BotStoreId;
  readonly generation: number;
  readonly operationId: string;
  readonly identity: string | null;
}

const unavailable = { _tag: "BotError", reason: "memory_unavailable" } as const;
const disk = <A>(run: () => A) => Effect.try({ try: run, catch: () => unavailable });

const make = Effect.fn("BotMemory.make")(function* (locations: Effect.Effect<Locations, BotError>) {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BotStore.BotStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const provisioning = yield* Semaphore.make(1);

  // The draft and its operation commit together. No filesystem work runs in this transaction.
  const reserve = Effect.fn("BotMemory.reserve")(
    function* (botId: BotId) {
      const { definition } = yield* store.get(botId);
      const { storeId, generation } = definition.resources.memory;
      yield* sql`INSERT INTO bot_memory_provisions (home_id,bot_id,store_id,generation,operation_id)
      VALUES (${store.home},${botId},${storeId},${generation},${NodeCrypto.randomUUID()})`;
    },
    Effect.mapError(() => unavailable),
  );

  const lookup = Effect.fn("BotMemory.lookup")(
    function* (definition: BotDefinition) {
      const { storeId, generation } = definition.resources.memory;
      const [row] = yield* sql<Provision>`
      SELECT p.store_id AS storeId,p.generation,p.operation_id AS operationId,a.identity
      FROM bot_memory_provisions p LEFT JOIN bot_memory_assignments a
        USING (home_id,bot_id,generation)
      WHERE p.home_id=${store.home} AND p.bot_id=${definition.ref.botId}
        AND p.store_id=${storeId} AND p.generation=${generation} AND p.retained_identity IS NULL
        AND NOT EXISTS (SELECT 1 FROM bot_memory_revocations r WHERE r.store_id=p.store_id)`;
      if (!row || definition.ref.homeEnvironmentId !== store.home)
        return yield* Effect.fail(unavailable);
      return row;
    },
    Effect.mapError(() => unavailable),
  );

  const assigned = Effect.fn("BotMemory.assigned")(
    function* (definition: BotDefinition) {
      return (yield* lookup(definition)).identity !== null;
    },
    Effect.orElseSucceed(() => false),
  );

  const resolve = Effect.fn("BotMemory.resolve")(function* (botId: BotId, provision: Provision) {
    const { runtime, workspaces, guestDisks } = yield* locations;
    const personal = (yield* settings.getSettings).kiokuRepoDir?.trim();
    const { storeId, generation, operationId } = provision;
    return botMemoryRoot(
      home,
      platform,
      [runtime, ...workspaces, ...guestDisks, ...(personal ? [personal] : [])],
      { homeEnvironmentId: store.home, botId, storeId, generation, operationId },
    );
  });

  const open = Effect.fn("BotMemory.open")(
    function* (
      botId: BotId,
      create: boolean,
      stage?: {
        row: Provision;
        restore?: Restore;
        afterCreate?: () => void;
        publish: (identity: string) => Effect.Effect<void, BotError>;
      },
    ) {
      const row = stage?.row ?? (yield* lookup((yield* store.get(botId)).definition));
      const pending = row.identity === null;
      if (pending && (!create || (!stage && row.generation !== 1)))
        return yield* Effect.fail(unavailable);
      const directory = yield* resolve(botId, row);
      if (pending) yield* disk(() => directory.prepare(stage?.afterCreate));
      else if ((yield* disk(directory.verify)) !== row.identity)
        return yield* Effect.fail(unavailable);
      const storage = bindKiokuStorage(directory.root, true);
      return yield* storage.withLogLock(
        "botMemory",
        Effect.gen(function* () {
          if (pending) {
            yield* withKiokuLock(
              directory.root,
              KIOKU_DB_LOCK_NAME,
              "botMemory",
              disk(() => {
                directory.verify(true);
                initializeEmptyKiokuIndex(directory.root);
              }),
              { existingOnly: true },
            );
          }
          const identity = yield* disk(directory.verify);
          if (!pending && identity !== row.identity) return yield* Effect.fail(unavailable);
          const restore = stage?.restore;
          if (restore) yield* disk(() => directory.writeArchive(restore.files));
          const state = yield* storage.load(!!restore);
          if (restore) {
            const current = restore.restored.filter((row) => row.status !== "superseded");
            if (
              state.facts.size !== current.length ||
              state.broken.length ||
              state.anomalies.length
            )
              return yield* Effect.fail(unavailable);
            for (const row of current) {
              const fact = state.facts.get(row.fact_id);
              if (!fact || fact.body !== row.body || fact.updated !== row.event_ts || fact.retired)
                return yield* Effect.fail(unavailable);
            }
          }
          if (
            pending &&
            !restore &&
            (state.facts.size ||
              state.attempts.size ||
              state.problems.size ||
              state.factLinks.size ||
              state.sirkeLoops.size ||
              state.sirkeRecords.size ||
              state.aliases.size ||
              state.anomalies.length ||
              state.broken.length)
          )
            return yield* Effect.fail(unavailable);
          const latest = yield* resolve(botId, row);
          if ((yield* disk(latest.verify)) !== identity) return yield* Effect.fail(unavailable);
          if (stage) yield* stage.publish(identity);
          else
            yield* sql.withTransaction(
              Effect.gen(function* () {
                const current = yield* lookup((yield* store.get(botId)).definition);
                if (
                  row.operationId !== current.operationId ||
                  (!pending && current.identity !== identity)
                )
                  return yield* Effect.fail(unavailable);
                if (current.identity === null) {
                  yield* sql`INSERT INTO bot_memory_assignments (home_id,bot_id,generation,identity)
            VALUES (${store.home},${botId},${row.generation},${identity})`;
                } else if (current.identity !== identity) return yield* Effect.fail(unavailable);
              }),
            );
          const host = "b-" + row.storeId;
          return {
            storeId: row.storeId,
            generation: row.generation,
            nextEvent: () => ({
              account: "bot",
              host,
              actor: "bot@" + host,
              eid: newKiokuId("E", host),
            }),
          };
        }),
      );
    },

    Effect.mapError((error) => (error._tag === "BotError" ? error : unavailable)),
  );

  const stageEmpty = Effect.fn("BotMemory.stageEmpty")(function* (
    botId: BotId,
    row: Provision,
    publish: (identity: string) => Effect.Effect<void, BotError>,
  ) {
    yield* provisioning.withPermits(1)(open(botId, true, { row, publish }));
  });

  const stageRestore = Effect.fn("BotMemory.stageRestore")(function* (
    botId: BotId,
    row: Provision,
    restore: Restore,
    publish: (identity: string) => Effect.Effect<void, BotError>,
  ) {
    const directory = yield* resolve(botId, row);
    let staged = false;
    let committed = false;
    yield* open(botId, true, {
      row,
      restore,
      publish: Effect.fn("BotMemory.activate")(function* (identity: string) {
        yield* publish(identity);
        committed = true;
      }, Effect.uninterruptible),
      afterCreate: () => {
        staged = true;
      },
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() =>
          staged && !committed ? disk(directory.discardStage).pipe(Effect.ignore) : Effect.void,
        ),
      ),
    );
  });

  const removeRevoked = Effect.fn("BotMemory.removeRevoked")(
    function* (botId: BotId, generation: number) {
      const [row] =
        yield* sql<Provision>`SELECT store_id AS storeId,generation,operation_id AS operationId,identity
      FROM bot_memory_revocations WHERE home_id=${store.home} AND bot_id=${botId} AND generation=${generation}
      AND identity IS NOT NULL`;
      if (!row) return;
      const directory = yield* resolve(botId, row);
      if (yield* disk(directory.exists)) {
        if ((yield* disk(directory.verify)) !== row.identity)
          return yield* Effect.fail(unavailable);
        yield* bindKiokuStorage(directory.root, true).withLogLock(
          "botPurge",
          Effect.gen(function* () {
            const latest = yield* resolve(botId, row);
            yield* disk(() => latest.remove(row.identity));
          }),
        );
      }
      yield* sql`UPDATE bot_memory_revocations SET identity=NULL,operation_id=NULL
      WHERE store_id=${row.storeId} AND home_id=${store.home}`;
    },
    Effect.mapError(() => unavailable),
  );

  const provisionEmpty = Effect.fn("BotMemory.provisionEmpty")(function* (botId: BotId) {
    yield* provisioning.withPermits(1)(open(botId, true));
  });
  const openExisting = Effect.fn("BotMemory.openExisting")(function* (botId: BotId) {
    return yield* open(botId, false);
  });
  const withWriter = Effect.fn("BotMemory.withWriter")(function* <A, E>(
    botId: BotId,
    storeId: BotStoreId,
    generation: number,
    run: (writer: {
      verify: Effect.Effect<void, BotError>;
      snapshot: (
        rows: readonly PolicyRow[],
        excluded: ReadonlySet<string>,
      ) => Effect.Effect<ReturnType<typeof snapshot>, BotError>;
      reconcile: (
        line: string,
        expected: ReadonlyMap<string, { digest: string; required: boolean }>,
        append: boolean,
      ) => Effect.Effect<boolean, BotError>;
      rebuild: Effect.Effect<import("../memory/kiokuState.ts").FoldedKiokuState, BotError>;
    }) => Effect.Effect<A, E>,
  ) {
    const row = yield* lookup((yield* store.get(botId)).definition);
    if (!row.identity || row.storeId !== storeId || row.generation !== generation)
      return yield* Effect.fail(unavailable);
    const { root } = yield* resolve(botId, row);
    const verify = Effect.gen(function* () {
      const directory = yield* resolve(botId, row);
      const current = yield* lookup((yield* store.get(botId)).definition);
      if (
        current.operationId !== row.operationId ||
        current.identity !== row.identity ||
        directory.root !== root ||
        (yield* disk(directory.verify)) !== row.identity
      )
        return yield* Effect.fail(unavailable);
    }).pipe(Effect.mapError(() => unavailable));
    yield* verify;
    const native = bindKiokuStorage(root, true);
    return yield* native.withLogLock(
      "botFact",
      Effect.gen(function* () {
        yield* verify;
        return yield* run({
          verify,
          snapshot: (rows, excluded) =>
            disk(() =>
              snapshot(
                root,
                { homeEnvironmentId: store.home, botId, storeId, generation },
                rows,
                excluded,
              ),
            ),
          reconcile: (line, expected, append) =>
            disk(() => reconcilePrivateEvent(root, line, expected, append, platform)),
          rebuild: native.load(true).pipe(Effect.mapError(() => unavailable)),
        });
      }),
    );
  });
  return {
    reserve,
    assigned,
    provisionEmpty,
    openExisting,
    withWriter,
    stageEmpty,
    stageRestore,
    removeRevoked,
  };
});

export class BotMemory extends Context.Service<
  BotMemory,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotMemory") {}

export const layer = (locations: Effect.Effect<Locations, BotError>) =>
  Layer.effect(BotMemory, make(locations));

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as PgClient from "@effect/sql-pg/PgClient";
import { PGlite } from "@electric-sql/pglite";
import * as EffectPostgres from "drizzle-orm/effect-postgres";
import { drizzle } from "drizzle-orm/pglite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import * as SqlError from "effect/sql/SqlError";

import * as RelayDb from "../db.ts";

const MIGRATIONS_TABLE = "__deva_relay_migrations";

const toSqlError = (cause: unknown) =>
  SqlError.isSqlError(cause)
    ? cause
    : new SqlError.SqlError({
        reason: new SqlError.UnknownError({
          cause,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      });

// Matches CloudflareApiPause's SQL transaction stripping prefix so helpers running outside a
// transaction do not re-acquire the single PGlite connection lock.
const TxDepth = Context.Reference<number>("effect/sql/SqlClient/TransactionConnection/pglite", {
  defaultValue: () => 0,
});

const HoldsLock = Context.Reference<boolean>("deva-relay/persistence/NodeRelayDb/HoldsLock", {
  defaultValue: () => false,
});

const execPgliteSql = (pg: PGlite, sqlText: string) =>
  Effect.tryPromise({
    try: () => pg.exec(sqlText),
    catch: toSqlError,
  }).pipe(Effect.asVoid);

export const makeWithTransaction = (pg: PGlite, lock: Semaphore.Semaphore) => {
  let savepointCounter = 0;

  return <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | SqlError.SqlError, R> =>
    Effect.gen(function* () {
      const depth = yield* TxDepth;
      const holdsLock = yield* HoldsLock;
      if (depth === 0 && !holdsLock) {
        return yield* lock.withPermits(1)(
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              yield* execPgliteSql(pg, "BEGIN");
              const exit = yield* Effect.exit(
                restore(effect).pipe(
                  Effect.provideService(TxDepth, 1),
                  Effect.provideService(HoldsLock, true),
                ),
              );
              if (Exit.isSuccess(exit)) {
                yield* execPgliteSql(pg, "COMMIT");
                return exit.value;
              }
              yield* execPgliteSql(pg, "ROLLBACK").pipe(Effect.ignore);
              return yield* Effect.failCause(exit.cause);
            }),
          ),
        );
      }

      const sp = `sp_${++savepointCounter}`;
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* execPgliteSql(pg, `SAVEPOINT ${sp}`);
          const exit = yield* Effect.exit(
            restore(effect).pipe(Effect.provideService(TxDepth, depth + 1)),
          );
          if (Exit.isSuccess(exit)) {
            yield* execPgliteSql(pg, `RELEASE SAVEPOINT ${sp}`);
            return exit.value;
          }
          yield* execPgliteSql(pg, `ROLLBACK TO SAVEPOINT ${sp}`).pipe(Effect.ignore);
          return yield* Effect.failCause(exit.cause);
        }),
      );
    });
};

// Wrap PGlite Promise-based Drizzle builders as Effects sharing one connection lock.
export const asEffects = (
  value: object,
  withTransaction: ReturnType<typeof makeWithTransaction>,
  lock: Semaphore.Semaphore,
): unknown => {
  const isThenable = typeof (value as { readonly then?: unknown }).then === "function";
  let cachedEffect: Effect.Effect<unknown, SqlError.SqlError> | undefined;
  const getEffect = () =>
    (cachedEffect ??= Effect.gen(function* () {
      const holdsLock = yield* HoldsLock;
      const runQuery = Effect.tryPromise({
        try: () => value as PromiseLike<unknown>,
        catch: toSqlError,
      });
      return holdsLock ? yield* runQuery : yield* lock.withPermits(1)(runQuery);
    }));

  return new Proxy(value, {
    has(target, key) {
      if (Reflect.has(target, key)) return true;
      return isThenable && Reflect.has(getEffect(), key);
    },
    get(target, key) {
      if (key === "$client") {
        const rawClient: unknown = Reflect.get(target, key);
        return typeof rawClient === "object" && rawClient !== null
          ? new Proxy(rawClient, {
              get(clientTarget, clientKey) {
                if (clientKey === "withTransaction") return withTransaction;
                return Reflect.get(clientTarget, clientKey);
              },
            })
          : rawClient;
      }
      if (isThenable && !Reflect.has(target, key)) {
        const effect = getEffect();
        if (Reflect.has(effect, key)) {
          const effectMember: unknown = Reflect.get(effect, key, effect);
          return typeof effectMember === "function" ? effectMember.bind(effect) : effectMember;
        }
      }
      const member: unknown = Reflect.get(target, key);
      if (typeof member !== "function") return member;
      return (...args: Array<unknown>) => {
        const result: unknown = member.apply(target, args);
        return typeof result === "object" && result !== null
          ? asEffects(result, withTransaction, lock)
          : result;
      };
    },
  });
};

const readMigrations = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const migrationsDir = yield* path.fromFileUrl(
    new URL("../../migrations/postgres/", import.meta.url),
  );
  const names = (yield* fs.readDirectory(migrationsDir)).toSorted();
  const migrations: Array<{ readonly name: string; readonly sql: string }> = [];
  for (const name of names) {
    const filePath = path.join(migrationsDir, name, "migration.sql");
    if (yield* fs.exists(filePath)) {
      const sql = yield* fs.readFileString(filePath);
      migrations.push({ name, sql });
    }
  }
  return migrations;
});

function splitStatements(sqlText: string): ReadonlyArray<string> {
  return sqlText
    .split("--> statement-breakpoint")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

const applyPgliteMigrations = Effect.fn("NodeRelayDb.applyPgliteMigrations")(function* (
  pg: PGlite,
) {
  yield* execPgliteSql(
    pg,
    `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" ("name" text PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())`,
  );
  const existing = yield* Effect.tryPromise({
    try: () => pg.query<{ readonly name: string }>(`SELECT name FROM "${MIGRATIONS_TABLE}"`),
    catch: toSqlError,
  });
  const applied = new Set(existing.rows.map((row) => row.name));
  const migrations = yield* readMigrations;
  for (const migration of migrations) {
    if (applied.has(migration.name)) {
      continue;
    }
    yield* execPgliteSql(pg, "BEGIN");
    const runResult = yield* Effect.gen(function* () {
      for (const statement of splitStatements(migration.sql)) {
        yield* execPgliteSql(pg, statement);
      }
      yield* Effect.tryPromise({
        try: () =>
          pg.query(
            `INSERT INTO "${MIGRATIONS_TABLE}" ("name") VALUES ($1) ON CONFLICT DO NOTHING`,
            [migration.name],
          ),
        catch: toSqlError,
      });
    }).pipe(Effect.exit);
    if (Exit.isSuccess(runResult)) {
      yield* execPgliteSql(pg, "COMMIT");
    } else {
      yield* execPgliteSql(pg, "ROLLBACK").pipe(Effect.ignore);
      return yield* Effect.failCause(runResult.cause);
    }
  }
});

let migratedSnapshotPromise: Promise<File | Blob> | undefined;

const loadMigratedSnapshot = () => {
  migratedSnapshotPromise ??= Effect.runPromise(
    Effect.gen(function* () {
      const pg = yield* Effect.promise(() => PGlite.create());
      try {
        const migrations = yield* readMigrations;
        for (const migration of migrations) {
          yield* Effect.promise(() => pg.exec(migration.sql));
        }
        return yield* Effect.promise(() => pg.dumpDataDir("none"));
      } finally {
        yield* Effect.promise(() => pg.close()).pipe(Effect.ignore);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  return migratedSnapshotPromise;
};

/**
 * In-memory PGlite database layer for tests and stories.
 */
export const makeInMemoryPgliteRelayDb = Effect.gen(function* () {
  const snapshot = yield* Effect.promise(loadMigratedSnapshot);
  const pg = yield* Effect.acquireRelease(
    Effect.promise(() => PGlite.create({ loadDataDir: snapshot })),
    (client) => Effect.promise(() => client.close()),
  );
  const db = drizzle({ client: pg });
  const lock = Semaphore.makeUnsafe(1);
  const withTransaction = makeWithTransaction(pg, lock);
  const effectDb = asEffects(db, withTransaction, lock) as RelayDb.RelayDb["Service"];
  const layerDb = Layer.succeed(RelayDb.RelayDb, effectDb);
  return {
    pg,
    db,
    effectDb,
    layer: Layer.merge(layerDb, RelayDb.RelayTransactions.layer.pipe(Layer.provide(layerDb))),
  };
});

/**
 * Persistent file-backed PGlite layer stored under `<dataDir>/pgdata` (zero external DB required).
 */
export const layerFilePglite = (dataDir: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const pgDataDir = path.join(dataDir, "pgdata");
      yield* fs.makeDirectory(pgDataDir, { recursive: true });
      const pg = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => PGlite.create({ dataDir: pgDataDir }),
          catch: toSqlError,
        }),
        (client) => Effect.promise(() => client.close()).pipe(Effect.ignore),
      );
      yield* applyPgliteMigrations(pg);
      const db = drizzle({ client: pg });
      const lock = Semaphore.makeUnsafe(1);
      const withTransaction = makeWithTransaction(pg, lock);
      const effectDb = asEffects(db, withTransaction, lock) as RelayDb.RelayDb["Service"];
      const layerDb = Layer.succeed(RelayDb.RelayDb, effectDb);
      return Layer.merge(layerDb, RelayDb.RelayTransactions.layer.pipe(Layer.provide(layerDb)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

/**
 * PostgreSQL layer backed by `@effect/sql-pg` with idempotent migration application at startup.
 */
export const layerPostgres = (databaseUrl: string) => {
  const layerPg = PgClient.layer({ url: Redacted.make(databaseUrl) });
  const layerDb = Layer.effect(
    RelayDb.RelayDb,
    Effect.gen(function* () {
      const pgClient = yield* PgClient.PgClient;
      yield* pgClient.unsafe(
        `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" ("name" text PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())`,
      ).withoutTransform;
      const appliedRows = yield* pgClient.unsafe<{ readonly name: string }>(
        `SELECT name FROM "${MIGRATIONS_TABLE}"`,
      ).withoutTransform;
      const applied = new Set(appliedRows.map((row) => row.name));
      const migrations = yield* readMigrations;
      for (const migration of migrations) {
        if (applied.has(migration.name)) {
          continue;
        }
        yield* pgClient.withTransaction(
          Effect.gen(function* () {
            for (const statement of splitStatements(migration.sql)) {
              yield* pgClient.unsafe(statement).withoutTransform;
            }
            yield* pgClient.unsafe(
              `INSERT INTO "${MIGRATIONS_TABLE}" ("name") VALUES ($1) ON CONFLICT DO NOTHING`,
              [migration.name],
            ).withoutTransform;
          }),
        );
      }
      return yield* EffectPostgres.makeWithDefaults().pipe(
        Effect.provideService(PgClient.PgClient, pgClient),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ).pipe(Layer.provide(layerPg));
  return Layer.merge(layerDb, RelayDb.RelayTransactions.layer.pipe(Layer.provide(layerDb)));
};

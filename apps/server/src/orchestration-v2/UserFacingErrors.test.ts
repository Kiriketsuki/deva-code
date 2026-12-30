import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";

import { toPersistenceSqlError } from "../persistence/Errors.ts";
import { isRecoverableDatabaseError, userFacingDispatchErrorMessage } from "./UserFacingErrors.ts";

describe("userFacingDispatchErrorMessage", () => {
  it("keeps unknown SQL failures contextual without exposing driver text or parameters", () => {
    const cause = Object.assign(new Error("private-query-data"), { errcode: 1 });
    const error = new SqlError({ reason: classifySqliteError(cause) });
    const message = userFacingDispatchErrorMessage({
      cause: toPersistenceSqlError("OrchestrationEventStore.append:query")(error),
    });

    assert.include(message, "server could not complete this database request");
    assert.include(message, "server logs");
    assert.notInclude(message, "private-query-data");
  });
});

describe("isRecoverableDatabaseError", () => {
  const sqliteError = (errcode: number, message = "sqlite failure") =>
    new SqlError({
      reason: classifySqliteError(Object.assign(new Error(message), { errcode })),
    });

  it("classifies transient SQLite I/O, lock, memory, and availability errors by type", () => {
    for (const errcode of [5, 6, 7, 8, 10, 266, 778, 13, 14, 15]) {
      const wrapped = {
        cause: Cause.fail({
          cause: toPersistenceSqlError("EventSink.write")(sqliteError(errcode)),
        }),
      };
      assert.isTrue(isRecoverableDatabaseError(wrapped), `expected errcode ${errcode} recoverable`);
    }
  });

  it("rejects corrupt, constraint, syntax, and non-SQL errors even when text mentions SQLITE_IOERR", () => {
    for (const errcode of [1, 11, 19, 21, 26, 2067]) {
      assert.isFalse(
        isRecoverableDatabaseError(sqliteError(errcode, "SQLITE_IOERR")),
        `expected errcode ${errcode} non-recoverable`,
      );
    }
    assert.isFalse(isRecoverableDatabaseError(new Error("SQLITE_IOERR: disk I/O error")));
    assert.isFalse(
      isRecoverableDatabaseError({
        cause: new Error(
          "The Deva Code server could not read or write its database (SQLITE_IOERR)",
        ),
      }),
    );
  });
});

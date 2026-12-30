import { PROVIDER_DISPLAY_NAMES, type ProviderDriverKind } from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";
import * as SqlError from "effect/sql/SqlError";

const GENERIC_ERROR_PREFIXES = [
  "Failed to dispatch orchestration V2 command",
  "Failed to dispatch orchestration command ",
  "Provider adapter failed while dispatching orchestration command ",
];

const SQLITE_RECOVERY_MESSAGES: Readonly<Record<number, string>> = {
  5: "The Deva Code server database is busy (SQLITE_BUSY). Wait a moment, then retry. If this keeps happening, check for another Deva Code process using the same data directory on the server.",
  6: "The Deva Code server database is locked (SQLITE_LOCKED). Wait a moment, then retry. If this keeps happening, check the server logs for the process holding the database lock.",
  7: "The Deva Code server ran out of memory while using its database (SQLITE_NOMEM). Retry once; if it still fails, free memory on the machine running the server and check the server logs.",
  8: "The Deva Code server database is read-only (SQLITE_READONLY). On the machine running the server, check that its data directory is writable and its disk is mounted read-write, then retry.",
  10: "The Deva Code server could not read or write its database (SQLITE_IOERR). On the machine running the server, check free disk space and disk health, then retry. If it still fails, check the server logs.",
  11: "The Deva Code server database appears damaged (SQLITE_CORRUPT). Preserve the server data directory and check the server logs before restoring a database backup.",
  13: "The Deva Code server could not save this change because its database or disk is full (SQLITE_FULL). Free space on the machine running the server, then retry. If space is available, check the server logs for a database size limit.",
  14: "The Deva Code server could not open a database file (SQLITE_CANTOPEN). On the machine running the server, check free disk space and that its data and temporary directories exist and are writable, then retry. If it still fails, check the server logs.",
  26: "The Deva Code server could not read its database file (SQLITE_NOTADB). Preserve the server data directory and check the configured database path and server logs before restoring a database backup.",
};

// Primary SQLite result codes that indicate a transient storage or resource failure
// rather than a corrupt database, schema bug, or constraint violation.
const RECOVERABLE_SQLITE_PRIMARY_CODES = new Set([5, 6, 7, 8, 10, 13, 14, 15]);
const RECOVERABLE_SQL_ERROR_TAGS = new Set<SqlError.SqlError["reason"]["_tag"]>([
  "LockTimeoutError",
  "ConnectionError",
  "DeadlockError",
  "SerializationError",
  "StatementTimeoutError",
]);

function sqlitePrimaryErrorCode(root: unknown): number | undefined {
  let cause: unknown = root;
  const seen = new Set<unknown>();
  while (cause !== undefined && cause !== null && !seen.has(cause)) {
    seen.add(cause);
    if (Cause.isCause(cause)) {
      cause = Cause.squash(cause);
      continue;
    }
    if (!Predicate.isObject(cause)) return undefined;
    // node:sqlite uses extended result codes; their low byte is the primary code.
    const rawCode =
      typeof cause.errcode === "number" && Number.isInteger(cause.errcode) && cause.errcode > 0
        ? cause.errcode
        : typeof cause.errno === "number" && Number.isInteger(cause.errno) && cause.errno > 0
          ? cause.errno
          : undefined;
    if (rawCode !== undefined) return rawCode & 0xff;
    cause = cause.cause;
  }
  return undefined;
}

function isRecoverableSqlError(error: SqlError.SqlError): boolean {
  if (RECOVERABLE_SQL_ERROR_TAGS.has(error.reason._tag)) return true;
  if (error.reason._tag !== "UnknownError") return false;
  const code = sqlitePrimaryErrorCode(error.reason.cause) ?? sqlitePrimaryErrorCode(error.cause);
  return code !== undefined && RECOVERABLE_SQLITE_PRIMARY_CODES.has(code);
}

/** True when a failure chain contains a recoverable SQLite I/O, lock, memory, or availability error. */
export function isRecoverableDatabaseError(cause: unknown): boolean {
  const seen = new Set<unknown>();
  let value = cause;
  while (value !== undefined && value !== null && !seen.has(value)) {
    seen.add(value);
    if (Cause.isCause(value)) {
      value = Cause.squash(value);
      continue;
    }
    if (!Predicate.isObject(value)) return false;
    if (SqlError.isSqlError(value)) return isRecoverableSqlError(value);
    value = value.cause;
  }
  return false;
}

function databaseErrorMessage(value: unknown): string | undefined {
  if (!SqlError.isSqlError(value)) return undefined;

  const code = sqlitePrimaryErrorCode(value.cause);
  if (code !== undefined) {
    const message = SQLITE_RECOVERY_MESSAGES[code];
    if (message !== undefined) return message;
  }

  return "The Deva Code server could not complete this database request. Retry once; if it still fails, check the server logs for the database error.";
}

export function userFacingDatabaseErrorMessage(cause: unknown): string | undefined {
  const seen = new Set<unknown>();
  let value = cause;
  while (Predicate.isObject(value) && !seen.has(value)) {
    seen.add(value);
    const message = databaseErrorMessage(value);
    if (message !== undefined) return message;
    value = value.cause;
  }
  return undefined;
}

const CAPABILITY_REJECTION_MESSAGES: Record<string, (provider: string) => string> = {
  queued_messages: (p) => `${p} cannot queue messages behind an active run.`,
  active_steering: (p) =>
    `${p} cannot redirect an active run. Stop it first, then send the message.`,
  interrupt_restart_steering: (p) =>
    `${p} cannot redirect an active run. Stop it first, then send the message.`,
  interrupt: (p) => `${p} cannot stop a run once it has started.`,
  native_fork: (p) => `${p} cannot fork this thread natively.`,
  fork_from_turn: (p) => `${p} cannot fork from an earlier point in this thread.`,
  rollback: (p) =>
    `${p} cannot rewind its conversation, so this checkpoint cannot be restored on this thread.`,
  rollback_snapshot: (p) =>
    `${p} did not report its rewound conversation state, so the checkpoint was not restored.`,
  context_handoff: (p) => `${p} cannot receive the context handoff needed for this switch.`,
  strong_terminal_status: (p) =>
    `${p} cannot confirm when its runs finish reliably enough for this.`,
};

function providerDisplayName(instanceId: string): string {
  const known = PROVIDER_DISPLAY_NAMES[instanceId as ProviderDriverKind];
  if (known !== undefined) return known;
  const trimmed = instanceId.replace(/Agent$/i, "").trim();
  if (trimmed.length === 0) return instanceId;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function policyRejectionMessage(value: unknown): string | undefined {
  if (!Predicate.isObject(value) || typeof value.providerInstanceId !== "string") return undefined;
  const provider = providerDisplayName(value.providerInstanceId);
  if (value._tag === "CommandPolicyCapabilityUnsupportedError") {
    const capability = typeof value.capability === "string" ? value.capability : "";
    return CAPABILITY_REJECTION_MESSAGES[capability]?.(provider);
  }
  return undefined;
}

function textValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function messageFrom(value: unknown): string | undefined {
  if (typeof value === "string") {
    return textValue(value);
  }
  const friendly = policyRejectionMessage(value);
  if (friendly !== undefined) {
    return friendly;
  }
  if (value instanceof Error) {
    return textValue(value.message);
  }
  if (!Predicate.isObject(value)) {
    return undefined;
  }
  return textValue(value.detail) ?? textValue(value.message);
}

function isGenericErrorMessage(message: string): boolean {
  return GENERIC_ERROR_PREFIXES.some((prefix) => message.startsWith(prefix));
}

function collectErrorMessages(value: unknown, seen: Set<unknown>): ReadonlyArray<string> {
  if (value === undefined || value === null || seen.has(value)) {
    return [];
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.flatMap((item) => collectErrorMessages(item, seen));
  }

  const databaseMessage = databaseErrorMessage(value);
  if (databaseMessage !== undefined) return [databaseMessage];

  const message = messageFrom(value);
  if (!Predicate.isObject(value)) {
    return message === undefined ? [] : [message];
  }

  const nested = [
    ...collectErrorMessages(value.cause, seen),
    ...collectErrorMessages(value.error, seen),
    ...collectErrorMessages(value.errors, seen),
  ];

  return message === undefined ? nested : [message, ...nested];
}

export function userFacingDispatchErrorMessage(cause: unknown): string | undefined {
  const messages = collectErrorMessages(cause, new Set()).filter(
    (message, index, allMessages) =>
      !isGenericErrorMessage(message) && allMessages.indexOf(message) === index,
  );
  return messages.at(-1);
}

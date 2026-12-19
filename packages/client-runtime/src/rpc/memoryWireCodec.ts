import {
  EnvironmentAuthorizationError,
  KiokuMemoryGraphSnapshot,
  KiokuMemoryRpcErrorCode,
  MEMORY_WS_METHODS,
  MemoryFactLinkInput,
  MemoryFactRetireInput,
  MemoryFactUnlinkInput,
  MemoryFactUpsertInput,
  MemoryGitSyncInput,
  MemoryGraphGetInput,
  MemoryProblemMergeInput,
  MemorySimObserveInput,
  type MemoryWsMethod,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { messageFromError } from "../errors/translatable.ts";
import { MemoryGraphError } from "./memoryGraphError.ts";

const SNAKE_SEGMENT = /_([a-z0-9])/g;
/** Keys under these names hold free-form data. The codec keeps their inner keys as sent. */
const OPAQUE_KEYS: ReadonlySet<string> = new Set(["scores"]);

const toCamelKey = (key: string) =>
  key.replace(SNAKE_SEGMENT, (_, char: string) => char.toUpperCase());

/**
 * Renames `#198` snake_case keys (`from_id`, `sirke_id`, `axis_label`) to the `#46` camelCase
 * names. A `#46` payload has no snake_case key, so this leaves it unchanged.
 */
export function renameWireKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renameWireKeys);
  if (typeof value !== "object" || value === null) return value;
  const renamed: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    renamed[toCamelKey(key)] = OPAQUE_KEYS.has(key) ? inner : renameWireKeys(inner);
  }
  return renamed;
}

const decodeSnapshot = Schema.decodeUnknownEffect(KiokuMemoryGraphSnapshot);

const AXIS_NAMES: Readonly<Record<string, string>> = {
  A: "premise",
  B: "approach",
  C: "scope",
  D: "tool",
  E: "order",
  F: "source_of_truth",
};

type Row = Readonly<Record<string, unknown>>;

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null;
const rowsOf = (value: unknown): ReadonlyArray<Row> =>
  Array.isArray(value) ? value.filter(isRow) : [];

/**
 * A `#46` snapshot names some fields differently from the `#198` graph payload: a loop uses
 * `sirkeId` for its ID, an attempt uses `status` for its state, a record uses `at` for its
 * creation time, and a problem has no `aliases` list. This fills the canonical names and
 * leaves a `#198` payload unchanged.
 */
function normalizeSnapshotRows(value: unknown): unknown {
  if (!isRow(value)) return value;
  const records = rowsOf(value.sirkeRecords);
  const recordCounts = new Map<unknown, number>();
  for (const record of records) {
    recordCounts.set(record.sirkeId, (recordCounts.get(record.sirkeId) ?? 0) + 1);
  }
  return {
    ...value,
    problems: rowsOf(value.problems).map((problem) => ({
      ...problem,
      aliases: problem.aliases ?? [],
    })),
    attempts: rowsOf(value.attempts).map((attempt) => ({
      ...attempt,
      state: attempt.state ?? attempt.status,
    })),
    sirkeLoops: rowsOf(value.sirkeLoops).map((loop) => {
      const id = loop.id ?? loop.sirkeId;
      return {
        ...loop,
        id,
        maxDepthSeen: loop.maxDepthSeen ?? loop.depth ?? 0,
        spokeCount: loop.spokeCount ?? (Array.isArray(loop.spokes) ? loop.spokes.length : 0),
        recordCount: loop.recordCount ?? recordCounts.get(id) ?? 0,
      };
    }),
    sirkeRecords: records.map((record) => ({
      ...record,
      op: record.op ?? record.kind,
      axisLabel:
        record.axisLabel ??
        (typeof record.axis === "string" ? (AXIS_NAMES[record.axis] ?? "") : ""),
      created: record.created ?? record.at,
    })),
  };
}

/** Decodes a `#198` `kioku graph --json` payload or a `#46` `memory.graph.get` snapshot. */
export const decodeKiokuGraphPayload = (raw: unknown, context = "memory graph") =>
  decodeSnapshot(normalizeSnapshotRows(renameWireKeys(raw))).pipe(
    Effect.mapError(
      (error) =>
        new MemoryGraphError({
          code: "transport",
          message: `Invalid ${context} payload: ${error.message}`,
        }),
    ),
  );

const decodeWith = (schema: Schema.Decoder<unknown>) => Schema.decodeUnknownEffect(schema);

const REQUEST_DECODERS = {
  [MEMORY_WS_METHODS.graphGet]: decodeWith(MemoryGraphGetInput),
  [MEMORY_WS_METHODS.factUpsert]: decodeWith(MemoryFactUpsertInput),
  [MEMORY_WS_METHODS.factRetire]: decodeWith(MemoryFactRetireInput),
  [MEMORY_WS_METHODS.factLink]: decodeWith(MemoryFactLinkInput),
  [MEMORY_WS_METHODS.factUnlink]: decodeWith(MemoryFactUnlinkInput),
  [MEMORY_WS_METHODS.simObserve]: decodeWith(MemorySimObserveInput),
  [MEMORY_WS_METHODS.problemMerge]: decodeWith(MemoryProblemMergeInput),
  [MEMORY_WS_METHODS.gitSync]: decodeWith(MemoryGitSyncInput),
} as const satisfies Record<
  MemoryWsMethod,
  (input: unknown) => Effect.Effect<unknown, Schema.SchemaError>
>;

function omitUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitUndefined);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, inner]) => inner !== undefined)
      .map(([key, inner]) => [key, omitUndefined(inner)]),
  );
}

/**
 * Validates a request against the `#46` input schema and drops `undefined` keys, so the
 * wire payload carries only the names `#46` defines.
 */
export const encodeMemoryRequest = (method: MemoryWsMethod, input: unknown) =>
  REQUEST_DECODERS[method](omitUndefined(input)).pipe(
    Effect.map(omitUndefined),
    Effect.mapError(
      (error) =>
        new MemoryGraphError({
          code: "validation",
          message: `Invalid ${method} request: ${error.message}`,
        }),
    ),
  );

const isEnvironmentAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isMemoryGraphError = Schema.is(MemoryGraphError);
const isRpcErrorCode = Schema.is(KiokuMemoryRpcErrorCode);

/**
 * Keeps the `KiokuMemoryRpcError.code` a server returns. Only an unknown failure
 * becomes `transport`.
 */
export function mapMemoryRpcError(
  error: unknown,
): MemoryGraphError | EnvironmentAuthorizationError {
  if (isEnvironmentAuthorizationError(error) || isMemoryGraphError(error)) return error;
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    isRpcErrorCode(error.code)
  ) {
    const message =
      "message" in error && typeof error.message === "string" ? error.message : error.code;
    return new MemoryGraphError({ code: error.code, message });
  }
  return new MemoryGraphError({
    code: "transport",
    ...messageFromError(error instanceof Error ? error : new Error(String(error))),
  });
}

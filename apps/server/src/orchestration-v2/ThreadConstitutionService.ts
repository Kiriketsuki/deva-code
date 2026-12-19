import {
  type CommandId,
  hasActiveThreadConstitution,
  IsoDateTime,
  NonNegativeInt,
  type OrchestrationV2ServerCommand,
  renderThreadConstitutionPrompt,
  summarizeThreadConstitution,
  type RenderedThreadConstitution,
  type ThreadConstitution,
  type ThreadConstitutionError,
  type ThreadConstitutionInput,
  ThreadConstitutionOperationError,
  ThreadConstitutionRevisionConflictError,
  type ThreadConstitutionSummary,
  type ThreadConstitutionUpdateInput,
  ThreadRoleId,
  ThreadRolePresetOverrides,
  type ThreadId,
} from "@deva/contracts";
import type { ProviderThreadConstitutionInput } from "@deva/provider-core/server/ProviderAdapter";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const DEFAULT_UPDATED_AT = IsoDateTime.make("1970-01-01T00:00:00.000Z");

export interface ThreadConstitutionRow {
  readonly thread_id: string;
  readonly role: string;
  readonly role_preset_overrides_json: string | null;
  readonly thread_doc: string;
  readonly revision: number;
  readonly updated_at: string;
}

const decodeRole = Schema.decodeUnknownOption(ThreadRoleId);
const decodeOverridesJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(ThreadRolePresetOverrides),
);
const encodeOverridesJson = Schema.encodeSync(Schema.fromJsonString(ThreadRolePresetOverrides));
const isRevisionConflict = Schema.is(ThreadConstitutionRevisionConflictError);

function normalizeOverrides(
  overrides: ThreadRolePresetOverrides | null | undefined,
): ThreadRolePresetOverrides | undefined {
  if (overrides == null) return undefined;
  const customLabel = overrides.customLabel?.trim();
  const normalized: {
    customLabel?: string;
    titlePrefix?: string;
    promptOverride?: string;
    disableDefaultPrompt?: boolean;
  } = {};
  if (customLabel) normalized.customLabel = customLabel;
  if (overrides.titlePrefix !== undefined) normalized.titlePrefix = overrides.titlePrefix;
  if (overrides.promptOverride !== undefined) normalized.promptOverride = overrides.promptOverride;
  if (overrides.disableDefaultPrompt === true) normalized.disableDefaultPrompt = true;
  return Object.keys(normalized).length === 0
    ? undefined
    : (normalized as ThreadRolePresetOverrides);
}

function decodeRow(threadId: ThreadId, row: ThreadConstitutionRow): ThreadConstitution {
  const role = Option.getOrElse(decodeRole(row.role), () => "none" as const);
  const overrides =
    row.role_preset_overrides_json === null
      ? undefined
      : normalizeOverrides(
          Option.getOrUndefined(decodeOverridesJson(row.role_preset_overrides_json)),
        );
  return {
    threadId,
    role,
    ...(overrides === undefined ? {} : { rolePresetOverrides: overrides }),
    threadDoc: row.thread_doc,
    revision: NonNegativeInt.make(Math.max(0, Math.trunc(row.revision))),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
}

export function summaryFromConstitutionRow(
  row: Pick<
    ThreadConstitutionRow,
    "role" | "role_preset_overrides_json" | "thread_doc" | "revision"
  >,
): ThreadConstitutionSummary {
  const role = Option.getOrElse(decodeRole(row.role), () => "none" as const);
  const overrides =
    row.role_preset_overrides_json === null
      ? undefined
      : normalizeOverrides(
          Option.getOrUndefined(decodeOverridesJson(row.role_preset_overrides_json)),
        );
  return summarizeThreadConstitution({
    role,
    ...(overrides === undefined ? {} : { rolePresetOverrides: overrides }),
    threadDoc: row.thread_doc,
    revision: NonNegativeInt.make(Math.max(0, Math.trunc(row.revision))),
  });
}

function defaultConstitution(threadId: ThreadId): ThreadConstitution {
  return {
    threadId,
    role: "none",
    threadDoc: "",
    revision: NonNegativeInt.make(0),
    updatedAt: DEFAULT_UPDATED_AT,
  };
}

function toProviderInput(
  constitution: ThreadConstitution,
): ProviderThreadConstitutionInput | undefined {
  if (!hasActiveThreadConstitution(constitution)) {
    if (constitution.revision === 0) return undefined;
    return {
      role: constitution.role,
      revision: constitution.revision,
      renderedText: "",
      sections: [],
      truncated: false,
      cleared: true,
    };
  }
  const rendered = renderThreadConstitutionPrompt(constitution);
  return {
    role: constitution.role,
    revision: constitution.revision,
    renderedText: rendered.text,
    sections: rendered.sections,
    truncated: rendered.truncated,
  };
}

export interface ThreadConstitutionReseedData {
  readonly constitution: ThreadConstitution;
  readonly rendered: RenderedThreadConstitution;
  readonly providerInput: ProviderThreadConstitutionInput;
}

export class ThreadConstitutionService extends Context.Service<
  ThreadConstitutionService,
  {
    readonly get: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadConstitution, ThreadConstitutionError>;
    readonly getSummary: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadConstitutionSummary | undefined, ThreadConstitutionError>;
    readonly update: (
      input: ThreadConstitutionUpdateInput,
    ) => Effect.Effect<ThreadConstitution, ThreadConstitutionError>;
    readonly initializeForThread: (
      threadId: ThreadId,
      input: ThreadConstitutionInput | undefined,
    ) => Effect.Effect<ThreadConstitution | undefined, ThreadConstitutionError>;
    readonly forProvider: (
      threadId: ThreadId,
    ) => Effect.Effect<ProviderThreadConstitutionInput | undefined>;
    readonly getForReseed: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadConstitutionReseedData | undefined, ThreadConstitutionError>;
  }
>()("deva/orchestration-v2/ThreadConstitutionService") {}

/** Clean seam for Handheld Compaction (#30) to reseed the active thread constitution. */
export const getThreadConstitutionForReseed = Effect.fn(
  "ThreadConstitutionService.getThreadConstitutionForReseed",
)(function* (threadId: ThreadId) {
  const service = yield* ThreadConstitutionService;
  return yield* service.getForReseed(threadId);
});

/** Broadcasts the updated constitution summary on the live shell stream after a committed write. */
export const publishThreadConstitutionSummary = Effect.fn(
  "ThreadConstitutionService.publishThreadConstitutionSummary",
)(function* <E>(input: {
  readonly dispatch: (command: OrchestrationV2ServerCommand) => Effect.Effect<unknown, E>;
  readonly commandId: CommandId;
  readonly constitution: ThreadConstitution;
}) {
  yield* input
    .dispatch({
      type: "thread.constitution-summary.set",
      commandId: input.commandId,
      threadId: input.constitution.threadId,
      constitutionSummary: summarizeThreadConstitution(input.constitution),
    })
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to publish thread constitution shell summary.", {
          threadId: input.constitution.threadId,
          revision: input.constitution.revision,
          cause,
        }),
      ),
    );
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const fail =
    (threadId: ThreadId, operation: "get" | "summary" | "update" | "initialize") =>
    (cause: unknown) =>
      new ThreadConstitutionOperationError({ threadId, operation, cause });

  const readRow = (threadId: ThreadId) =>
    sql<ThreadConstitutionRow>`
      SELECT thread_id, role, role_preset_overrides_json, thread_doc, revision, updated_at
      FROM thread_constitutions
      WHERE thread_id = ${threadId}
      LIMIT 1
    `;

  const get: ThreadConstitutionService["Service"]["get"] = Effect.fn(
    "ThreadConstitutionService.get",
  )(function* (threadId) {
    const rows = yield* readRow(threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(fail(threadId, "get")),
    );
    const row = rows[0];
    return row === undefined ? defaultConstitution(threadId) : decodeRow(threadId, row);
  });

  const getSummary: ThreadConstitutionService["Service"]["getSummary"] = Effect.fn(
    "ThreadConstitutionService.getSummary",
  )(function* (threadId) {
    const rows = yield* readRow(threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(fail(threadId, "summary")),
    );
    const row = rows[0];
    if (row === undefined) return undefined;
    return summaryFromConstitutionRow(row);
  });

  const update: ThreadConstitutionService["Service"]["update"] = Effect.fn(
    "ThreadConstitutionService.update",
  )(function* (input) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* readRow(input.threadId);
          const current =
            rows[0] === undefined
              ? defaultConstitution(input.threadId)
              : decodeRow(input.threadId, rows[0]);
          if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
            return yield* new ThreadConstitutionRevisionConflictError({
              threadId: input.threadId,
              expectedRevision: input.expectedRevision,
              actualRevision: current.revision,
            });
          }

          const nextRole = input.role ?? current.role;
          const nextOverrides =
            input.rolePresetOverrides === undefined
              ? current.rolePresetOverrides
              : normalizeOverrides(input.rolePresetOverrides);
          const nextThreadDoc = input.threadDoc ?? current.threadDoc;
          const nextRevision = NonNegativeInt.make(current.revision + 1);
          const overridesJson =
            nextOverrides === undefined ? null : encodeOverridesJson(nextOverrides);

          yield* sql`
            INSERT INTO thread_constitutions (
              thread_id,
              role,
              role_preset_overrides_json,
              thread_doc,
              revision,
              updated_at
            )
            VALUES (
              ${input.threadId},
              ${nextRole},
              ${overridesJson},
              ${nextThreadDoc},
              ${nextRevision},
              ${updatedAt}
            )
            ON CONFLICT(thread_id) DO UPDATE SET
              role = excluded.role,
              role_preset_overrides_json = excluded.role_preset_overrides_json,
              thread_doc = excluded.thread_doc,
              revision = excluded.revision,
              updated_at = excluded.updated_at
          `;

          return {
            threadId: input.threadId,
            role: nextRole,
            ...(nextOverrides === undefined ? {} : { rolePresetOverrides: nextOverrides }),
            threadDoc: nextThreadDoc,
            revision: nextRevision,
            updatedAt: IsoDateTime.make(updatedAt),
          } satisfies ThreadConstitution;
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          isRevisionConflict(error) ? error : fail(input.threadId, "update")(error),
        ),
      );
  });

  const initializeForThread: ThreadConstitutionService["Service"]["initializeForThread"] =
    Effect.fn("ThreadConstitutionService.initializeForThread")(function* (threadId, input) {
      if (
        input === undefined ||
        (input.role === undefined &&
          input.rolePresetOverrides === undefined &&
          input.threadDoc === undefined)
      ) {
        return undefined;
      }
      const role = input.role ?? "none";
      const overrides = normalizeOverrides(input.rolePresetOverrides);
      const threadDoc = input.threadDoc ?? "";
      if (
        !hasActiveThreadConstitution({
          role,
          ...(overrides ? { rolePresetOverrides: overrides } : {}),
          threadDoc,
        })
      ) {
        return undefined;
      }
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const overridesJson = overrides === undefined ? null : encodeOverridesJson(overrides);
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT OR IGNORE INTO thread_constitutions (
                thread_id,
                role,
                role_preset_overrides_json,
                thread_doc,
                revision,
                updated_at
              )
              VALUES (
                ${threadId},
                ${role},
                ${overridesJson},
                ${threadDoc},
                1,
                ${updatedAt}
              )
            `;
            const rows = yield* readRow(threadId);
            return rows[0] === undefined ? undefined : decodeRow(threadId, rows[0]);
          }),
        )
        .pipe(Effect.mapError(fail(threadId, "initialize")));
    });

  const forProvider: ThreadConstitutionService["Service"]["forProvider"] = Effect.fn(
    "ThreadConstitutionService.forProvider",
  )(function* (threadId) {
    const rows = yield* readRow(threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.catch((cause) =>
        Effect.logWarning("Failed to read thread constitution for provider turn.", {
          threadId,
          cause,
        }).pipe(Effect.as([] as ReadonlyArray<ThreadConstitutionRow>)),
      ),
    );
    const row = rows[0];
    if (row === undefined) return undefined;
    return toProviderInput(decodeRow(threadId, row));
  });

  const getForReseed: ThreadConstitutionService["Service"]["getForReseed"] = Effect.fn(
    "ThreadConstitutionService.getForReseed",
  )(function* (threadId) {
    const rows = yield* readRow(threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(fail(threadId, "get")),
    );
    const row = rows[0];
    if (row === undefined) return undefined;
    const constitution = decodeRow(threadId, row);
    if (!hasActiveThreadConstitution(constitution)) return undefined;
    const rendered = renderThreadConstitutionPrompt(constitution);
    const providerInput = toProviderInput(constitution);
    if (providerInput === undefined) return undefined;
    return { constitution, rendered, providerInput };
  });

  return ThreadConstitutionService.of({
    get,
    getSummary,
    update,
    initializeForThread,
    forProvider,
    getForReseed,
  });
});

export const layer = Layer.effect(ThreadConstitutionService, make);

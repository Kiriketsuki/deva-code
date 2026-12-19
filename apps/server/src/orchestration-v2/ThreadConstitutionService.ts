import {
  type CommandId,
  computePromptSourceHash,
  type GovernanceActor,
  type GovernanceAuthority,
  resolveConstitutionAuthority,
  NonNegativeInt,
  hasActiveThreadConstitution,
  NO_GOVERNANCE_AUTHORITY,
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
  type ThreadConstitutionSyncDefaultInput,
  type ThreadConstitutionUpdateInput,
  type ThreadId,
  ThreadConstitutionEscalationForbiddenError,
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

import * as ServerSettings from "../serverSettings.ts";
import { GovernanceEventSink } from "./GovernanceEventSink.ts";
import { assertConstitutionChangeAllowed } from "./ThreadGovernanceEscalationGuard.ts";
import {
  applyConstitutionInput,
  decodeConstitutionRow,
  defaultConstitution,
  encodeGrantJson,
  encodeOwnerScopeJson,
  encodeStakeholdersJson,
  findCustomRole,
  syncConstitutionDefaultPrompt,
  toProviderConstitutionInput,
  type ThreadConstitutionRow,
  type ThreadRolePromptSources,
} from "./threadConstitutionRecord.ts";

export {
  type ThreadConstitutionRow,
  type ThreadConstitutionSummaryRow,
} from "./threadConstitutionRecord.ts";

const isRevisionConflict = Schema.is(ThreadConstitutionRevisionConflictError);
const isEscalationForbidden = Schema.is(ThreadConstitutionEscalationForbiddenError);

const stampActor = (actor: GovernanceActor) =>
  actor.kind === "user" ? "user" : `agent:${actor.threadId ?? "unknown"}`;

type Operation = ThreadConstitutionOperationError["operation"];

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
    /** Only a user actor can widen authority. An agent actor can narrow it. */
    readonly update: (
      input: ThreadConstitutionUpdateInput,
      actor: GovernanceActor,
    ) => Effect.Effect<ThreadConstitution, ThreadConstitutionError>;
    readonly syncDefault: (
      input: ThreadConstitutionSyncDefaultInput,
      actor: GovernanceActor,
    ) => Effect.Effect<ThreadConstitution, ThreadConstitutionError>;
    /** Snapshots the role prompt from settings, so a later settings edit does not drift it. */
    readonly initializeForThread: (
      threadId: ThreadId,
      input: ThreadConstitutionInput | undefined,
      actor: GovernanceActor,
    ) => Effect.Effect<ThreadConstitution | undefined, ThreadConstitutionError>;
    readonly forProvider: (
      threadId: ThreadId,
    ) => Effect.Effect<ProviderThreadConstitutionInput | undefined>;
    readonly getForReseed: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadConstitutionReseedData | undefined, ThreadConstitutionError>;
    /** The thread's effective authority. A dangling custom role resolves to no authority. */
    readonly authorityFor: (
      threadId: ThreadId,
    ) => Effect.Effect<GovernanceAuthority, ThreadConstitutionError>;
  }
>()("deva/orchestration-v2/ThreadConstitutionService") {}

/**
 * Runs a thread without write authority in read-only plan mode. The provider then cannot edit
 * files or run write commands, whatever the thread's own mode setting says.
 */
function clampRuntimePolicyForAuthority<P extends { readonly interactionMode: string }>(
  policy: P,
  authority: GovernanceAuthority,
): P {
  return authority.canWrite || policy.interactionMode === "plan"
    ? policy
    : { ...policy, interactionMode: "plan" };
}

/**
 * The runtime policy a provider turn gets. An unreadable constitution fails closed to plan mode,
 * so a storage fault never widens a read-only thread.
 */
export const runtimePolicyForTurn = Effect.fn("ThreadConstitutionService.runtimePolicyForTurn")(
  function* <P extends { readonly interactionMode: string }>(
    service: Pick<ThreadConstitutionService["Service"], "authorityFor">,
    threadId: ThreadId,
    policy: P,
  ) {
    const authority = yield* service.authorityFor(threadId).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Thread constitution read failed. The turn runs in plan mode.", error),
      ),
      Effect.orElseSucceed(() => NO_GOVERNANCE_AUTHORITY),
    );
    return clampRuntimePolicyForAuthority(policy, authority);
  },
);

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

function hasConstitutionFields(input: ThreadConstitutionInput | undefined): boolean {
  return input !== undefined && Object.values(input).some((value) => value !== undefined);
}

/** True when a write changes what governance enforces: the grant, the stakeholders, or the role. */
function governanceFieldsChanged(previous: ThreadConstitution, next: ThreadConstitution) {
  return (
    previous.threadRole !== next.threadRole ||
    JSON.stringify(previous.mainMergeGrant) !== JSON.stringify(next.mainMergeGrant) ||
    JSON.stringify(previous.stakeholders) !== JSON.stringify(next.stakeholders)
  );
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  // Optional, so a bare test layer still builds. Production provides the sink.
  const events = yield* Effect.serviceOption(GovernanceEventSink);

  /** Publishes after the commit, so a client never sees a grant that rolled back. */
  const publishGrantUpdate = (
    previous: ThreadConstitution,
    next: ThreadConstitution,
    actor: GovernanceActor,
  ) =>
    Option.isNone(events) || !governanceFieldsChanged(previous, next)
      ? Effect.void
      : events.value.publish({
          type: "governance.grant.updated",
          occurredAt: next.updatedAt,
          actor: stampActor(actor),
          threadId: next.threadId,
          grant: next.mainMergeGrant,
          threadRole: next.threadRole,
          stakeholders: next.stakeholders,
        });

  const promptSources: Effect.Effect<ThreadRolePromptSources> = Option.match(settings, {
    onNone: () => Effect.succeed({}),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map((current) => ({
          defaultPrompts: current.threadRoleDefaultPrompts,
          customRoles: current.threadCustomRoles,
        })),
        Effect.orElseSucceed(() => ({})),
      ),
  });

  const fail = (threadId: ThreadId, operation: Operation) => (cause: unknown) =>
    new ThreadConstitutionOperationError({ threadId, operation, cause });

  const readRow = (threadId: ThreadId) =>
    sql<ThreadConstitutionRow>`
      SELECT thread_id, thread_role, custom_role_id, owner_scope_json, stakeholders_json,
        main_merge_grant_json, prompt_snapshot, prompt_revision, prompt_source_hash, thread_doc,
        revision, updated_at
      FROM thread_constitutions
      WHERE thread_id = ${threadId}
      LIMIT 1
    `;

  const readConstitution = (threadId: ThreadId) =>
    readRow(threadId).pipe(
      Effect.map((rows) =>
        rows[0] === undefined ? undefined : decodeConstitutionRow(threadId, rows[0]),
      ),
    );

  const writeConstitution = (next: ThreadConstitution, mode: "upsert" | "insertIfAbsent") => {
    const values = sql`(
      ${next.threadId},
      ${next.threadRole},
      ${next.customRoleId ?? null},
      ${next.ownerScope === undefined ? null : encodeOwnerScopeJson(next.ownerScope)},
      ${encodeStakeholdersJson(next.stakeholders)},
      ${next.mainMergeGrant === null ? null : encodeGrantJson(next.mainMergeGrant)},
      ${next.promptSnapshot},
      ${next.promptRevision},
      ${next.promptSourceHash},
      ${next.threadDoc},
      ${next.revision},
      ${next.updatedAt}
    )`;
    const columns = sql`(
      thread_id, thread_role, custom_role_id, owner_scope_json, stakeholders_json,
      main_merge_grant_json, prompt_snapshot, prompt_revision, prompt_source_hash, thread_doc,
      revision, updated_at
    )`;
    return mode === "insertIfAbsent"
      ? sql`INSERT OR IGNORE INTO thread_constitutions ${columns} VALUES ${values}`
      : sql`
          INSERT INTO thread_constitutions ${columns} VALUES ${values}
          ON CONFLICT(thread_id) DO UPDATE SET
            thread_role = excluded.thread_role,
            custom_role_id = excluded.custom_role_id,
            owner_scope_json = excluded.owner_scope_json,
            stakeholders_json = excluded.stakeholders_json,
            main_merge_grant_json = excluded.main_merge_grant_json,
            prompt_snapshot = excluded.prompt_snapshot,
            prompt_revision = excluded.prompt_revision,
            prompt_source_hash = excluded.prompt_source_hash,
            thread_doc = excluded.thread_doc,
            revision = excluded.revision,
            updated_at = excluded.updated_at
        `;
  };

  /** Reads, checks the expected revision, applies `next`, and writes in one transaction. */
  const transition = Effect.fn("ThreadConstitutionService.transition")(function* (
    threadId: ThreadId,
    operation: Operation,
    expectedRevision: typeof NonNegativeInt.Type | undefined,
    actor: GovernanceActor,
    next: (
      current: ThreadConstitution,
      sources: ThreadRolePromptSources,
      now: string,
    ) => ThreadConstitution,
  ) {
    const sources = yield* promptSources;
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const current = (yield* readConstitution(threadId)) ?? defaultConstitution(threadId);
          if (expectedRevision !== undefined && expectedRevision !== current.revision) {
            return yield* new ThreadConstitutionRevisionConflictError({
              threadId,
              expectedRevision,
              actualRevision: current.revision,
            });
          }
          const updated = next(current, sources, now);
          yield* assertConstitutionChangeAllowed(actor, current, updated, sources);
          yield* writeConstitution(updated, "upsert");
          return { previous: current, updated };
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          isRevisionConflict(error) || isEscalationForbidden(error)
            ? error
            : fail(threadId, operation)(error),
        ),
      );
  });

  const get: ThreadConstitutionService["Service"]["get"] = Effect.fn(
    "ThreadConstitutionService.get",
  )(function* (threadId) {
    const constitution = yield* readConstitution(threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(fail(threadId, "get")),
    );
    return constitution ?? defaultConstitution(threadId);
  });

  const getSummary: ThreadConstitutionService["Service"]["getSummary"] = Effect.fn(
    "ThreadConstitutionService.getSummary",
  )(function* (threadId) {
    const constitution = yield* readConstitution(threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(fail(threadId, "summary")),
    );
    if (constitution === undefined) return undefined;
    const customRole = findCustomRole(yield* promptSources, constitution.customRoleId);
    return summarizeThreadConstitution(constitution, { customRoleName: customRole?.name });
  });

  const update: ThreadConstitutionService["Service"]["update"] = Effect.fn(
    "ThreadConstitutionService.update",
  )(function* (input, actor) {
    const { threadId, expectedRevision, ...fields } = input;
    const { previous, updated } = yield* transition(
      threadId,
      "update",
      expectedRevision,
      actor,
      (current, sources, now) =>
        applyConstitutionInput(current, fields, sources, {
          updatedAt: now,
          updatedBy: stampActor(actor),
        }),
    );
    yield* publishGrantUpdate(previous, updated, actor);
    return updated;
  });

  const syncDefault: ThreadConstitutionService["Service"]["syncDefault"] = Effect.fn(
    "ThreadConstitutionService.syncDefault",
  )(function* (input, actor) {
    const { updated } = yield* transition(
      input.threadId,
      "syncDefault",
      input.expectedRevision,
      actor,
      (current, sources, now) =>
        syncConstitutionDefaultPrompt(current, sources, {
          updatedAt: now,
          updatedBy: stampActor(actor),
        }),
    );
    return updated;
  });

  const initializeForThread: ThreadConstitutionService["Service"]["initializeForThread"] =
    Effect.fn("ThreadConstitutionService.initializeForThread")(function* (threadId, input, actor) {
      if (input === undefined || !hasConstitutionFields(input)) return undefined;
      const sources = yield* promptSources;
      const now = DateTime.formatIso(yield* DateTime.now);
      const base = defaultConstitution(threadId);
      const applied = applyConstitutionInput(base, input, sources, {
        updatedAt: now,
        updatedBy: stampActor(actor),
      });
      if (!hasActiveThreadConstitution(applied)) return undefined;
      yield* assertConstitutionChangeAllowed(actor, base, applied, sources);
      const initial: ThreadConstitution = {
        ...applied,
        promptRevision: NonNegativeInt.make(1),
        promptSourceHash: computePromptSourceHash(applied.promptSnapshot),
      };
      return yield* sql
        .withTransaction(
          writeConstitution(initial, "insertIfAbsent").pipe(
            Effect.andThen(readConstitution(threadId)),
          ),
        )
        .pipe(Effect.mapError(fail(threadId, "initialize")));
    });

  const readForProvider = (threadId: ThreadId) =>
    readConstitution(threadId).pipe(NodeSqliteClient.readOnly);

  const forProvider: ThreadConstitutionService["Service"]["forProvider"] = Effect.fn(
    "ThreadConstitutionService.forProvider",
  )(function* (threadId) {
    const constitution = yield* readForProvider(threadId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to read thread constitution for provider turn.", {
          threadId,
          cause,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (constitution === undefined) return undefined;
    return toProviderConstitutionInput(constitution, yield* promptSources);
  });

  const getForReseed: ThreadConstitutionService["Service"]["getForReseed"] = Effect.fn(
    "ThreadConstitutionService.getForReseed",
  )(function* (threadId) {
    const constitution = yield* readForProvider(threadId).pipe(
      Effect.mapError(fail(threadId, "get")),
    );
    if (constitution === undefined || !hasActiveThreadConstitution(constitution)) return undefined;
    const sources = yield* promptSources;
    const providerInput = toProviderConstitutionInput(constitution, sources);
    if (providerInput === undefined) return undefined;
    const rendered = renderThreadConstitutionPrompt(constitution, {
      customRole: findCustomRole(sources, constitution.customRoleId) ?? null,
    });
    return { constitution, rendered, providerInput };
  });

  const authorityFor: ThreadConstitutionService["Service"]["authorityFor"] = Effect.fn(
    "ThreadConstitutionService.authorityFor",
  )(function* (threadId) {
    const constitution = yield* get(threadId);
    const sources = yield* promptSources;
    return resolveConstitutionAuthority(
      constitution.threadRole,
      constitution.customRoleId,
      findCustomRole(sources, constitution.customRoleId),
    );
  });

  return ThreadConstitutionService.of({
    authorityFor,
    get,
    getSummary,
    update,
    syncDefault,
    initializeForThread,
    forProvider,
    getForReseed,
  });
});

export const layer = Layer.effect(ThreadConstitutionService, make);

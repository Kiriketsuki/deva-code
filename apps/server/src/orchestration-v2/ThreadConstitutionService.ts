import * as BotRunAuthority from "../bots/BotRunAuthority.ts";
import {
  type CommandId,
  computePromptSourceHash,
  type GovernanceActor,
  type GovernanceAuthority,
  type ServerSettingsError,
  resolveConstitutionAuthority,
  NonNegativeInt,
  hasActiveThreadConstitution,
  NO_GOVERNANCE_AUTHORITY,
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
  renderThreadConstitutionPrompt,
  summarizeThreadConstitution,
  type RenderedThreadConstitution,
  type ThreadConstitution,
  type ThreadConstitutionError,
  type ThreadConstitutionInput,
  ThreadConstitutionOperationError,
  ThreadConstitutionValidationError,
  ThreadConstitutionRevisionConflictError,
  type ThreadConstitutionSummary,
  type ThreadConstitutionSyncDefaultInput,
  type ThreadConstitutionUpdateInput,
  ThreadId,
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
import { findOpenTune, TUNE_HELPER_PROMPT, TUNE_LIFETIME } from "./constitutionTune.ts";
import { decideConstitutionChange } from "./constitutionChangeDecision.ts";
import { assertConstitutionChangeAllowed } from "./ThreadGovernanceEscalationGuard.ts";
import {
  applyConstitutionInput,
  canRefreshCoordinatorPrompt,
  storedPromptSource,
  decodeConstitutionRow,
  defaultConstitution,
  encodeGrantJson,
  encodeOwnerScopeJson,
  encodePairingJson,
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

const isValidationError = Schema.is(ThreadConstitutionValidationError);

const isRevisionConflict = Schema.is(ThreadConstitutionRevisionConflictError);
const isEscalationForbidden = Schema.is(ThreadConstitutionEscalationForbiddenError);

const stampActor = (actor: GovernanceActor) =>
  actor.kind === "user" ? "user" : `agent:${actor.threadId ?? "unknown"}`;

type Operation = ThreadConstitutionOperationError["operation"];

export type PublishPromptRefresh = (constitution: ThreadConstitution) => Effect.Effect<void>;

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
    readonly findAnswerer: (
      ownerId: ThreadId,
    ) => Effect.Effect<ThreadId | undefined, ThreadConstitutionError>;
    /** Gives the one open helper of a thread, or reserves it. The only writer of the mark. */
    readonly openTune: (
      targetId: ThreadId,
      candidateId: ThreadId,
    ) => Effect.Effect<ThreadId, ThreadConstitutionError>;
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
      cwd?: string | null,
      publishRefresh?: PublishPromptRefresh | undefined,
    ) => Effect.Effect<ProviderThreadConstitutionInput | undefined>;
    readonly getForReseed: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadConstitutionReseedData | undefined, ThreadConstitutionError>;
    /** The thread's effective authority. A dangling custom role resolves to no authority. */
    readonly authorityFor: (
      threadId: ThreadId,
    ) => Effect.Effect<
      GovernanceAuthority & Pick<ThreadConstitution, "threadRole">,
      ThreadConstitutionError
    >;
  }
>()("deva/orchestration-v2/ThreadConstitutionService") {}

interface TurnPolicy {
  readonly interactionMode: string;
  readonly environment?: Readonly<Record<string, unknown>> | undefined;
}

function clampRuntimePolicyForAuthority<P extends TurnPolicy>(
  policy: P,
  authority: GovernanceAuthority & Partial<Pick<ThreadConstitution, "threadRole">>,
): P {
  if (authority.threadRole !== "answerer") {
    return authority.canWrite ? policy : { ...policy, interactionMode: "plan" };
  }
  return {
    ...policy,
    interactionMode: "plan",
    governanceReadOnly: true,
    approvalPolicy: "never",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
    environment: Object.fromEntries(
      Object.entries(policy.environment ?? {}).filter(
        ([key]) => key === "GH_TOKEN" || key === "GITHUB_TOKEN",
      ),
    ),
  };
}

// Plan mode alone leaves a full-access Codex sandbox writable during a storage fault.
export const runtimePolicyForTurn = Effect.fn("ThreadConstitutionService.runtimePolicyForTurn")(
  function* <P extends TurnPolicy>(
    service: Pick<ThreadConstitutionService["Service"], "authorityFor">,
    threadId: ThreadId,
    policy: P,
    thread?: Pick<OrchestrationV2AppThread, "hierarchyRole" | "toolOverrides">,
  ) {
    const authority = yield* service.authorityFor(threadId).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Thread constitution read failed. The turn runs in plan mode.", error),
      ),
      Effect.orElseSucceed(() =>
        thread?.hierarchyRole === "answerer" || thread?.toolOverrides?.templateId === "answerer"
          ? { ...NO_GOVERNANCE_AUTHORITY, threadRole: "answerer" as const }
          : NO_GOVERNANCE_AUTHORITY,
      ),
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
    previous.pairedOwnerThreadId !== next.pairedOwnerThreadId ||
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

  const loadSources: Effect.Effect<ThreadRolePromptSources, ServerSettingsError> = Option.match(
    settings,
    {
      onNone: () => Effect.succeed({}),
      onSome: (service) =>
        service.getSettings.pipe(
          Effect.map((current) => ({
            defaultPrompts: current.threadRoleDefaultPrompts,
            customRoles: current.threadCustomRoles,
          })),
        ),
    },
  );
  const promptSources: Effect.Effect<ThreadRolePromptSources> = loadSources.pipe(
    Effect.orElseSucceed(() => ({})),
  );

  const fail = (threadId: ThreadId, operation: Operation) => (cause: unknown) =>
    new ThreadConstitutionOperationError({ threadId, operation, cause });

  const readRow = (threadId: ThreadId) =>
    sql<ThreadConstitutionRow>`
      SELECT thread_id, thread_role, custom_role_id, owner_scope_json, stakeholders_json,
        main_merge_grant_json, standing_authority, prompt_snapshot, prompt_revision, prompt_source_hash, thread_doc,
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

  const findAnswerer = Effect.fn("ThreadConstitutionService.findAnswerer")(function* (
    ownerId: ThreadId,
  ) {
    const rows = yield* sql<{ thread_id: string }>`SELECT c.thread_id FROM thread_constitutions c
      JOIN orchestration_v2_projection_threads t ON c.thread_id = t.thread_id
      JOIN orchestration_v2_projection_threads owner ON owner.thread_id = ${ownerId}
      WHERE c.thread_role = 'answerer' AND t.deleted_at IS NULL
        AND t.project_id = owner.project_id
        AND json_extract(t.payload_json, '$.worktreePath') IS json_extract(owner.payload_json, '$.worktreePath')
        AND json_extract(c.owner_scope_json, '$.pairedOwnerThreadId') = ${ownerId} LIMIT 1`.pipe(
      Effect.mapError(fail(ownerId, "get")),
    );
    return rows[0] ? ThreadId.make(rows[0].thread_id) : undefined;
  });

  const validatePair = Effect.fn("ThreadConstitutionService.validatePair")(function* (
    next: ThreadConstitution,
    creating: boolean,
  ) {
    const ownerId = next.pairedOwnerThreadId;
    if (ownerId === undefined) return;
    const owner = yield* readConstitution(ownerId);
    const invalid = (reason: string) =>
      new ThreadConstitutionValidationError({ threadId: next.threadId, reason });
    if (
      next.threadRole !== "answerer" ||
      next.threadId === ownerId ||
      (owner?.threadRole !== "owner" && owner?.threadRole !== "orch")
    ) {
      return yield* invalid("An Answerer can pair only with a different Owner or Orch.");
    }
    if (!creating) {
      const matches = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads a
        JOIN orchestration_v2_projection_threads b ON b.thread_id = ${ownerId}
        WHERE a.thread_id = ${next.threadId} AND a.deleted_at IS NULL AND b.deleted_at IS NULL
        AND json_extract(a.payload_json, '$.hierarchyParentThreadId') = b.thread_id
        AND a.project_id = b.project_id
        AND json_extract(a.payload_json, '$.worktreePath') IS json_extract(b.payload_json, '$.worktreePath')`;
      if (!matches.length)
        return yield* invalid("Pair with the parent Owner in the same workspace.");
    }
    const duplicate = yield* findAnswerer(ownerId);
    if (duplicate && duplicate !== next.threadId)
      return yield* invalid("This Owner already has an Answerer.");
  });

  const writeConstitution = (next: ThreadConstitution, mode: "upsert" | "insertIfAbsent") => {
    const values = sql`(
      ${next.threadId},
      ${next.threadRole},
      ${next.customRoleId ?? null},
      ${next.threadRole === "answerer" ? encodePairingJson(next) : next.ownerScope === undefined ? null : encodeOwnerScopeJson(next.ownerScope)},
      ${encodeStakeholdersJson(next.stakeholders)},
      ${next.mainMergeGrant === null ? null : encodeGrantJson(next.mainMergeGrant)},
      ${next.standingAuthority ?? "ask-first"},
      ${next.promptSnapshot},
      ${next.promptRevision},
      ${storedPromptSource(next)},
      ${next.threadDoc},
      ${next.revision},
      ${next.updatedAt}
    )`;
    const columns = sql`(
      thread_id, thread_role, custom_role_id, owner_scope_json, stakeholders_json,
      main_merge_grant_json, standing_authority, prompt_snapshot, prompt_revision, prompt_source_hash, thread_doc,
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
            standing_authority = excluded.standing_authority,
            prompt_snapshot = excluded.prompt_snapshot,
            prompt_revision = excluded.prompt_revision,
            prompt_source_hash = excluded.prompt_source_hash,
            thread_doc = excluded.thread_doc,
            revision = excluded.revision,
            updated_at = excluded.updated_at
        `;
  };

  const openTune: ThreadConstitutionService["Service"]["openTune"] = Effect.fn(
    "ThreadConstitutionService.openTune",
  )(function* (targetId, candidateId) {
    const startedAt = yield* DateTime.now;
    const now = DateTime.formatIso(startedAt);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const open = yield* findOpenTune(sql, targetId, now);
          if (open !== undefined) return open;
          yield* writeConstitution(
            {
              ...defaultConstitution(candidateId),
              threadRole: "answerer",
              tunesThreadId: targetId,
              tuneEndsAt: DateTime.formatIso(DateTime.add(startedAt, TUNE_LIFETIME)),
              promptSnapshot: TUNE_HELPER_PROMPT,
              promptRevision: NonNegativeInt.make(1),
              promptSourceHash: computePromptSourceHash(TUNE_HELPER_PROMPT),
              revision: NonNegativeInt.make(1),
              updatedAt: now,
            },
            "insertIfAbsent",
          );
          return candidateId;
        }),
      )
      .pipe(Effect.mapError(fail(targetId, "initialize")));
  });

  /** A helper writes no Constitution, and nobody turns a helper into a thread with other rights. */
  const assertNoHelper = Effect.fn("ThreadConstitutionService.assertNoHelper")(function* (
    current: ThreadConstitution,
    actor: GovernanceActor,
  ) {
    const callerId = actor.kind === "agent" ? actor.threadId : undefined;
    const caller = callerId === undefined ? undefined : yield* readConstitution(callerId);
    if ((current.tunesThreadId ?? caller?.tunesThreadId) === undefined) return;
    return yield* new ThreadConstitutionValidationError({
      threadId: current.threadId,
      reason: "A helper thread keeps its Constitution and only proposes one. A person applies it.",
    });
  });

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
          if (yield* BotRunAuthority.restricted(sql, threadId))
            return yield* Effect.fail("Bot authority forbids Constitution changes.");
          const current = (yield* readConstitution(threadId)) ?? defaultConstitution(threadId);
          if (expectedRevision !== undefined && expectedRevision !== current.revision) {
            return yield* new ThreadConstitutionRevisionConflictError({
              threadId,
              expectedRevision,
              actualRevision: current.revision,
            });
          }
          yield* assertNoHelper(current, actor);
          const updated = next(current, sources, now);
          yield* assertConstitutionChangeAllowed(actor, current, updated, sources);
          yield* validatePair(updated, false);
          yield* writeConstitution(updated, "upsert");
          return { previous: current, updated };
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          isValidationError(error) || isRevisionConflict(error) || isEscalationForbidden(error)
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
          validatePair(initial, true).pipe(
            Effect.andThen(writeConstitution(initial, "insertIfAbsent")),
            Effect.andThen(readConstitution(threadId)),
          ),
        )
        .pipe(
          Effect.mapError((error) =>
            isValidationError(error) ? error : fail(threadId, "initialize")(error),
          ),
        );
    });

  const readForProvider = (threadId: ThreadId) =>
    readConstitution(threadId).pipe(NodeSqliteClient.readOnly);

  const refreshPrompt = Effect.fn("ThreadConstitutionService.refreshPrompt")(function* (
    saved: ThreadConstitution,
    publish?: PublishPromptRefresh,
  ) {
    if (!canRefreshCoordinatorPrompt(saved)) return saved;
    const { threadId } = saved;
    const sources = yield* loadSources;
    if (sources.defaultPrompts?.[saved.threadRole] !== undefined) return saved;
    const now = DateTime.formatIso(yield* DateTime.now);
    const decision = decideConstitutionChange(
      { kind: "thread", constitution: saved, canSpawn: false, targetDescends: false },
      threadId,
      now,
    );
    if (!("allow" in decision) || decision.allow !== "write") return saved;
    const actor = { kind: "agent", threadId } as const;
    const next = {
      ...syncConstitutionDefaultPrompt(saved, sources, {
        updatedAt: now,
        updatedBy: "system",
      }),
      previousDefaultPrompt: saved.promptSnapshot,
    };
    yield* assertConstitutionChangeAllowed(actor, saved, next, sources);
    // A concurrent edit wins. Update only the prompt columns, never grants or rules.
    const changed = yield* sql`UPDATE thread_constitutions SET
        prompt_snapshot = ${next.promptSnapshot}, prompt_source_hash = ${storedPromptSource(next)},
        prompt_revision = ${next.promptRevision}, revision = ${next.revision}, updated_at = ${next.updatedAt}
      WHERE thread_id = ${threadId} AND revision = ${saved.revision}
      RETURNING revision`;
    if (changed.length === 0) return yield* readForProvider(threadId);
    if (publish) yield* publish(next);
    return next;
  });

  const forProvider: ThreadConstitutionService["Service"]["forProvider"] = Effect.fn(
    "ThreadConstitutionService.forProvider",
  )(function* (threadId, cwd, publishRefresh) {
    if (yield* BotRunAuthority.restricted(sql, threadId).pipe(Effect.orElseSucceed(() => true))) {
      const header = "Bot authority. Ask first. Do not write, merge or spawn agents.";
      return {
        threadRole: "none" as const,
        revision: 0,
        renderedText: header,
        authorityHeader: header,
        sections: [],
        truncated: false,
      };
    }
    const saved = yield* readForProvider(threadId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to read thread constitution for provider turn.", {
          threadId,
          cause,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (saved === undefined) return undefined;
    const constitution = yield* refreshPrompt(saved, publishRefresh).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not refresh the role prompt for this turn.", {
          threadId,
          cause,
        }).pipe(Effect.as(saved)),
      ),
    );
    if (constitution === undefined) return undefined;
    if (constitution.pairedOwnerThreadId) {
      const links = yield* sql<{ key: string }>`
        SELECT json_extract(i.value, '$.scope') || '#' || json_extract(i.value, '$.key') AS key
        FROM orchestration_v2_projection_threads t, json_each(t.payload_json, '$.issues') i
        WHERE t.thread_id = ${constitution.pairedOwnerThreadId}
        UNION ALL
        SELECT json_extract(p.value, '$.repository') || '#' || json_extract(p.value, '$.number') AS key
        FROM orchestration_v2_projection_threads t, json_each(t.payload_json, '$.pullRequests') p
        WHERE t.thread_id = ${constitution.pairedOwnerThreadId} LIMIT 8`.pipe(
        NodeSqliteClient.readOnly,
        Effect.orElseSucceed(() => []),
      );
      const pointer =
        `Worktree ${cwd ?? "(project root)"}. Links ${links.map((link) => link.key).join(", ") || "(none)"}`
          .replace(/[\r\n]/g, " ")
          .slice(0, 700);
      return toProviderConstitutionInput(
        {
          ...constitution,
          promptSnapshot: `Owner context: ${pointer}\nUse the same Kioku project. Inspect links via list_thread_issues and list_thread_pull_requests.\n${constitution.promptSnapshot}`,
        },
        yield* promptSources,
      );
    }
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
    if (
      yield* BotRunAuthority.restricted(sql, threadId).pipe(Effect.mapError(fail(threadId, "get")))
    ) {
      return { threadRole: "none" as const, ...NO_GOVERNANCE_AUTHORITY };
    }
    const constitution = yield* get(threadId);
    const sources = yield* promptSources;
    return {
      threadRole: constitution.threadRole,
      ...resolveConstitutionAuthority(
        constitution.threadRole,
        constitution.customRoleId,
        findCustomRole(sources, constitution.customRoleId),
      ),
    };
  });

  return ThreadConstitutionService.of({
    authorityFor,
    findAnswerer,
    openTune,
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

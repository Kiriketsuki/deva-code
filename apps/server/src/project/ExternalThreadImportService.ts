import * as NodeSqlite from "node:sqlite";

import {
  ANTIGRAVITY_DEFAULT_MODEL,
  CommandId,
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  defaultInstanceIdForDriver,
  EnvironmentId,
  ExternalThreadImportError,
  GitRefName,
  isRuntimeModeAbove,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadReadResult,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
  type ExternalThreadImportBatchResult,
  type ExternalThreadImportItemResult,
  type ExternalThreadImportSkippedItem,
  type LocalT3ImportThreadsInput,
  type LocalT3ListThreadsInput,
  type LocalT3ListThreadsResult,
  type LocalT3ProjectSummary,
  type LocalT3ScanInput,
  type LocalT3ScanResult,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpFailure,
  type OrchestratorMcpImportedMessage,
  type PeerImportListProjectsInput,
  type PeerImportListProjectsResult,
  type PeerImportListThreadsInput,
  type PeerImportListThreadsResult,
  type PeerImportProjectSummary,
  type PeerImportThreadsInput,
  type Project,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  deriveImportedThreadId,
  ThreadImportService,
} from "../orchestration-v2/ThreadImportService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectService from "./ProjectService.ts";

const LOCAL_T3_ENVIRONMENT_ID = EnvironmentId.make("local-t3-db");
const LOCAL_T3_HANDOFF_ID = "t3-local-db";
const PEER_PULL_HANDOFF_ID = "peer-import";
const MAX_IMPORTED_MESSAGES = 2_000;
const MAX_PEER_PROJECT_PAGES = 5;
const MAX_PEER_THREAD_READ_PAGES = 50;
const MAX_PEER_TEXT_CHUNKS = 10;
const PEER_READ_PAGE_LIMIT = 100;
const PEER_READ_MAX_CHARS = 20_000;
const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
const KNOWN_DRIVER_KINDS: ReadonlyArray<ProviderDriverKind> = [
  ProviderDriverKind.make("claudeAgent"),
  ProviderDriverKind.make("codex"),
  ProviderDriverKind.make("antigravity"),
  ProviderDriverKind.make("opencode"),
  ProviderDriverKind.make("pi"),
  ProviderDriverKind.make("acpRegistry"),
];

const PEER_READ_LIMITS = {
  runtimeMode: "approval-required",
  interactionMode: "default",
} as const;

const PeerListedProject = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
  workspaceRoot: Schema.String,
  repositoryIdentity: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        canonicalKey: Schema.String,
      }),
    ),
  ),
});
type PeerListedProject = typeof PeerListedProject.Type;

const PeerProjectListResult = Schema.Struct({
  projects: Schema.Array(PeerListedProject),
  nextCursor: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
type PeerProjectListResult = typeof PeerProjectListResult.Type;

const decodeGitRefName = Schema.decodeUnknownOption(GitRefName);

interface LocalProjectRow {
  readonly project_id: string;
  readonly title: string;
  readonly workspace_root: string;
  readonly updated_at: string;
  readonly thread_count: number;
  readonly last_thread_at: string | null;
}

interface LocalThreadRow {
  readonly thread_id: string;
  readonly project_id: string;
  readonly project_title: string;
  readonly workspace_root: string;
  readonly title: string;
  readonly provider_instance_id: string | null;
  readonly model: string | null;
  readonly branch: string | null;
  readonly worktree_path: string | null;
  readonly archived_at: string | null;
  readonly settled_at: string | null;
  readonly settled_override: string | null;
  readonly pinned_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface LocalMessageRow {
  readonly role: string;
  readonly created_at: string;
  readonly payload_json: string;
}

interface RawImportedMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

interface CappedMessagesResult {
  readonly messages: ReadonlyArray<OrchestratorMcpImportedMessage>;
  readonly omittedMessageCount: number;
}

const VALID_T3_VISIBLE_THREAD_SQL = `
  t.deleted_at IS NULL
  AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
  AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
  AND json_extract(t.payload_json, '$.lineage.workflowStep') IS NOT 1
`;

const LOCAL_T3_THREAD_SELECT_SQL = `
  SELECT
    t.thread_id,
    t.project_id,
    p.title AS project_title,
    p.workspace_root,
    t.title,
    COALESCE(t.provider_instance_id, json_extract(t.payload_json, '$.providerInstanceId')) AS provider_instance_id,
    json_extract(t.payload_json, '$.modelSelection.model') AS model,
    json_extract(t.payload_json, '$.branch') AS branch,
    json_extract(t.payload_json, '$.worktreePath') AS worktree_path,
    t.archived_at,
    json_extract(t.payload_json, '$.settledAt') AS settled_at,
    json_extract(t.payload_json, '$.settledOverride') AS settled_override,
    json_extract(t.payload_json, '$.pinnedAt') AS pinned_at,
    t.created_at,
    t.updated_at
  FROM orchestration_v2_projection_threads t
  INNER JOIN projection_projects p ON p.project_id = t.project_id
`;

export class ExternalThreadImportService extends Context.Service<
  ExternalThreadImportService,
  {
    readonly scanLocalT3: (
      input: LocalT3ScanInput,
    ) => Effect.Effect<LocalT3ScanResult, ExternalThreadImportError>;
    readonly listLocalT3Threads: (
      input: LocalT3ListThreadsInput,
    ) => Effect.Effect<LocalT3ListThreadsResult, ExternalThreadImportError>;
    readonly importLocalT3Threads: (
      input: LocalT3ImportThreadsInput,
    ) => Effect.Effect<ExternalThreadImportBatchResult, ExternalThreadImportError>;
    readonly listPeerProjects: (
      input: PeerImportListProjectsInput,
    ) => Effect.Effect<PeerImportListProjectsResult, ExternalThreadImportError>;
    readonly listPeerThreads: (
      input: PeerImportListThreadsInput,
    ) => Effect.Effect<PeerImportListThreadsResult, ExternalThreadImportError>;
    readonly importPeerThreads: (
      input: PeerImportThreadsInput,
    ) => Effect.Effect<ExternalThreadImportBatchResult, ExternalThreadImportError>;
  }
>()("deva/project/ExternalThreadImportService") {}

function toNonNegativeInt(value: number): number {
  return Math.max(0, Math.floor(value));
}

function capMessages(messages: ReadonlyArray<RawImportedMessage>): CappedMessagesResult {
  if (messages.length <= MAX_IMPORTED_MESSAGES) {
    return { messages, omittedMessageCount: 0 };
  }
  const firstUserIndex = messages.findIndex((message) => message.role === "user");
  const tailCount = firstUserIndex >= 0 ? MAX_IMPORTED_MESSAGES - 1 : MAX_IMPORTED_MESSAGES;
  const tailStart = Math.max(0, messages.length - tailCount);
  if (firstUserIndex >= 0 && firstUserIndex < tailStart) {
    const firstUser = messages[firstUserIndex]!;
    const kept = [firstUser, ...messages.slice(tailStart)];
    return {
      messages: kept,
      omittedMessageCount: messages.length - kept.length,
    };
  }
  const kept = messages.slice(messages.length - MAX_IMPORTED_MESSAGES);
  return {
    messages: kept,
    omittedMessageCount: messages.length - kept.length,
  };
}

function inferDriverFromInstanceId(
  instanceId: string | null | undefined,
  providers: ReadonlyArray<ServerProvider>,
): ProviderDriverKind | null {
  if (!instanceId) return null;
  const exact = providers.find((provider) => provider.instanceId === instanceId);
  if (exact !== undefined) return exact.driver;
  for (const provider of providers) {
    if (instanceId === provider.driver || instanceId.startsWith(`${provider.driver}_`)) {
      return provider.driver;
    }
  }
  for (const driver of KNOWN_DRIVER_KINDS) {
    if (instanceId === driver || instanceId.startsWith(`${driver}_`)) {
      return driver;
    }
  }
  return null;
}

function pickModelForProvider(provider: ServerProvider, requestedModel: string | null): string {
  const trimmed = requestedModel?.trim() ?? "";
  if (trimmed.length > 0 && trimmed !== ANTIGRAVITY_DEFAULT_MODEL) {
    const exact = provider.models.find((model) => model.slug === trimmed);
    if (exact !== undefined) return exact.slug;
    const alias = provider.models.find((model) => model.aliases?.includes(trimmed));
    if (alias !== undefined) return alias.slug;
    if (provider.models.length === 0) return trimmed;
  }
  return (
    provider.models.find((model) => model.isDefault)?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver] ??
    provider.models[0]?.slug ??
    DEFAULT_MODEL
  );
}

function resolveLocalModelSelection(input: {
  readonly sourceProviderInstanceId: string | null | undefined;
  readonly sourceModel: string | null | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectDefault: ModelSelection | null;
}): ModelSelection {
  const enabledProviders = input.providers.filter((provider) => provider.enabled);
  const readyProviders = enabledProviders.filter(
    (provider) => provider.status === "ready" || provider.status === "warning",
  );
  const pool = readyProviders.length > 0 ? readyProviders : enabledProviders;
  const sourceModel = input.sourceModel ?? null;

  if (input.sourceProviderInstanceId) {
    const exact = pool.find((provider) => provider.instanceId === input.sourceProviderInstanceId);
    if (exact !== undefined) {
      return {
        instanceId: exact.instanceId,
        model: pickModelForProvider(exact, sourceModel),
      };
    }

    const inferredDriver = inferDriverFromInstanceId(
      input.sourceProviderInstanceId,
      input.providers,
    );
    if (inferredDriver !== null) {
      const driverMatch = pool.find((provider) => provider.driver === inferredDriver);
      if (driverMatch !== undefined) {
        return {
          instanceId: driverMatch.instanceId,
          model: pickModelForProvider(driverMatch, sourceModel),
        };
      }
    }
  }

  if (input.projectDefault !== null) {
    const projectProvider = pool.find(
      (provider) => provider.instanceId === input.projectDefault?.instanceId,
    );
    if (projectProvider !== undefined) {
      return {
        instanceId: projectProvider.instanceId,
        model: input.projectDefault.model,
      };
    }
  }

  const fallbackProvider = pool[0] ?? input.providers.find((provider) => provider.enabled);
  if (fallbackProvider !== undefined) {
    return {
      instanceId: fallbackProvider.instanceId,
      model: pickModelForProvider(fallbackProvider, null),
    };
  }

  return {
    instanceId: defaultInstanceIdForDriver(DEFAULT_DRIVER_KIND),
    model: DEFAULT_MODEL,
  };
}

function parseIsoOrFallback(
  value: string | null | undefined,
  fallback: DateTime.Utc,
): DateTime.Utc {
  if (!value) return fallback;
  return Option.getOrElse(DateTime.make(value), () => fallback);
}

function parseMessageText(payloadJson: string): string | null {
  try {
    const parsed = JSON.parse(payloadJson) as { readonly text?: unknown };
    if (typeof parsed.text !== "string" || parsed.text.trim().length === 0) return null;
    return parsed.text;
  } catch {
    return null;
  }
}

function mapPeerFailure(
  peerLabel: string,
  error: OrchestratorMcpFailure,
): ExternalThreadImportError {
  return new ExternalThreadImportError({
    reason:
      error.code === "capability_denied" || error.code === "orchestration_error"
        ? "peer_unavailable"
        : "import_failed",
    message: `${peerLabel}: ${error.message}`,
    cause: error,
  });
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return String(error);
}

const make = Effect.gen(function* () {
  const peerMcpClient = yield* PeerMcpClient.PeerMcpClient;
  const peerLinks = yield* PeerLinks.PeerLinks;
  const threadImport = yield* ThreadImportService;
  const threadManagement = yield* ThreadManagementService;
  const projectService = yield* ProjectService.ProjectService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;

  const defaultLocalT3DatabasePath = () =>
    path.join(homeDirectory, ".t3", "userdata", "statev2.sqlite");

  const resolveDatabasePath = (requested?: string | undefined) => {
    const trimmed = requested?.trim();
    if (!trimmed) return defaultLocalT3DatabasePath();
    if (trimmed === "~") return homeDirectory;
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      return path.join(homeDirectory, trimmed.slice(2));
    }
    return path.resolve(trimmed);
  };

  const isExistingDirectory = (targetPath: string) =>
    fileSystem.stat(targetPath).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );

  const openReadOnlyDatabase = Effect.fn("ExternalThreadImportService.openReadOnlyDatabase")(
    function* (databasePath: string) {
      const exists = yield* fileSystem.exists(databasePath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) {
        return yield* new ExternalThreadImportError({
          reason: "not_found",
          message: `T3 Code database was not found at ${databasePath}.`,
        });
      }
      return yield* Effect.acquireRelease(
        Effect.try({
          try: () => new NodeSqlite.DatabaseSync(databasePath, { readOnly: true }),
          catch: (cause) =>
            new ExternalThreadImportError({
              reason: "incompatible_database",
              message: `Could not open T3 Code database at ${databasePath} in read-only mode.`,
              cause,
            }),
        }),
        (db) =>
          Effect.sync(() => {
            try {
              db.close();
            } catch {
              // Ignore errors closing a read-only handle.
            }
          }),
      );
    },
  );

  const validateLocalT3Schema = (db: NodeSqlite.DatabaseSync, databasePath: string) =>
    Effect.try({
      try: () => {
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as unknown as ReadonlyArray<{ readonly name: string }>;
        const tableSet = new Set(tables.map((row) => row.name));
        for (const required of [
          "projection_projects",
          "orchestration_v2_projection_threads",
          "orchestration_v2_projection_messages",
        ]) {
          if (!tableSet.has(required)) {
            throw new Error(`Missing required table '${required}'.`);
          }
        }
        let migrationHead: number | null = null;
        if (tableSet.has("effect_sql_migrations")) {
          const row = db
            .prepare("SELECT MAX(migration_id) AS head FROM effect_sql_migrations")
            .get() as unknown as { readonly head: number | null } | undefined;
          if (row && typeof row.head === "number") {
            migrationHead = toNonNegativeInt(row.head);
          }
        }
        return { migrationHead };
      },
      catch: (cause) =>
        new ExternalThreadImportError({
          reason: "incompatible_database",
          message: `Database at ${databasePath} does not match the T3 Code V2 schema.`,
          cause,
        }),
    });

  const listLocalProjectShells = Effect.fn("ExternalThreadImportService.listLocalProjectShells")(
    function* () {
      const collected: Array<Project> = [];
      let cursor: number | null = 0;
      for (let pageIndex = 0; pageIndex < 20 && cursor !== null; pageIndex++) {
        const page: {
          readonly projects: ReadonlyArray<Project>;
          readonly nextCursor: number | null;
        } = yield* projectService.listPage({ cursor, limit: PEER_READ_PAGE_LIMIT }).pipe(
          Effect.mapError(
            (cause) =>
              new ExternalThreadImportError({
                reason: "import_failed",
                message: `Could not read local projects: ${cause.message}`,
                cause,
              }),
          ),
        );
        collected.push(...page.projects);
        cursor = page.nextCursor;
      }
      return collected;
    },
  );

  const matchLocalProject = (
    shells: ReadonlyArray<Project | OrchestrationProjectShell>,
    input: {
      readonly workspaceRoot: string;
      readonly repositoryKey?: string | null | undefined;
    },
  ): Project | OrchestrationProjectShell | undefined => {
    if (input.repositoryKey) {
      const byRepo = shells.find(
        (shell) => shell.repositoryIdentity?.canonicalKey === input.repositoryKey,
      );
      if (byRepo !== undefined) return byRepo;
    }
    const normalizedTarget = normalizeProjectPathForComparison(input.workspaceRoot);
    return shells.find(
      (shell) => normalizeProjectPathForComparison(shell.workspaceRoot) === normalizedTarget,
    );
  };

  const importedThreadLookup = Effect.fn("ExternalThreadImportService.importedThreadLookup")(
    function* (
      sourceEnvironmentId: EnvironmentId,
      handoffId: string,
      sourceThreadIds: ReadonlyArray<ThreadId>,
    ) {
      const lookup = new Map<ThreadId, ThreadId | null>();
      yield* Effect.forEach(
        sourceThreadIds,
        (sourceThreadId) =>
          Effect.gen(function* () {
            const candidateId = yield* deriveImportedThreadId(digest, {
              environmentId: sourceEnvironmentId,
              threadId: sourceThreadId,
              handoffId,
            });
            const shell = yield* threadManagement
              .getThreadShell(candidateId)
              .pipe(Effect.orElseSucceed((): OrchestrationV2ThreadShell | null => null));
            lookup.set(
              sourceThreadId,
              shell !== null && shell.deletedAt === null ? shell.id : null,
            );
          }),
        { concurrency: 16, discard: true },
      );
      return lookup;
    },
  );

  const resolveRuntimeModeForProject = Effect.fn(
    "ExternalThreadImportService.resolveRuntimeModeForProject",
  )(function* (project: Project | OrchestrationProjectShell) {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new ExternalThreadImportError({
            reason: "import_failed",
            message: "Could not read server settings.",
            cause,
          }),
      ),
    );
    const ceiling = settingsService.managedPolicy?.limits?.maxRuntimeMode;
    const mode =
      ceiling === undefined
        ? DEFAULT_RUNTIME_MODE
        : resolveProjectSettings(settings, project.id, project).settings.defaultRuntimeMode;
    return ceiling !== undefined && isRuntimeModeAbove(mode, ceiling) ? ceiling : mode;
  });

  const makeTargetProjectResolver = Effect.fn(
    "ExternalThreadImportService.makeTargetProjectResolver",
  )(function* (input: {
    readonly targetProjectId?: ProjectId | undefined;
    readonly createMissingProjects?: boolean | undefined;
  }) {
    let explicitTarget: Project | null = null;
    if (input.targetProjectId !== undefined) {
      const found = yield* projectService.getById(input.targetProjectId).pipe(
        Effect.mapError(
          (cause) =>
            new ExternalThreadImportError({
              reason: "import_failed",
              message: `Could not look up target project '${input.targetProjectId}'.`,
              cause,
            }),
        ),
      );
      if (Option.isNone(found)) {
        return yield* new ExternalThreadImportError({
          reason: "project_not_found",
          message: `Selected target project '${input.targetProjectId}' was not found.`,
        });
      }
      explicitTarget = found.value;
    }

    const shells = yield* listLocalProjectShells();
    const createdByWorkspace = new Map<string, Project>();

    return Effect.fn("ExternalThreadImportService.resolveTargetProject")(function* (source: {
      readonly workspaceRoot: string;
      readonly title: string;
      readonly repositoryKey?: string | null | undefined;
    }) {
      if (explicitTarget !== null) {
        return explicitTarget;
      }
      const matched = matchLocalProject(shells, source);
      if (matched !== undefined) {
        return matched;
      }
      const normalized = normalizeProjectPathForComparison(source.workspaceRoot);
      const cached = createdByWorkspace.get(normalized);
      if (cached !== undefined) {
        return cached;
      }
      if (input.createMissingProjects === false) {
        return yield* new ExternalThreadImportError({
          reason: "project_required",
          message: `No local project matches '${source.workspaceRoot}'. Pick a local project first.`,
        });
      }
      if (!(yield* isExistingDirectory(source.workspaceRoot))) {
        return yield* new ExternalThreadImportError({
          reason: "project_required",
          message: `Workspace folder '${source.workspaceRoot}' does not exist on this machine. Pick a local target project.`,
        });
      }
      const newProjectId = ProjectId.make(yield* random.uuidV4().pipe(Effect.orDie));
      const trimmedTitle =
        source.title.trim() || path.basename(source.workspaceRoot) || "Imported Project";
      const created = yield* projectService
        .create({
          projectId: newProjectId,
          commandId: CommandId.make(`external-import:project:create:${newProjectId}`),
          title: trimmedTitle,
          workspaceRoot: source.workspaceRoot,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ExternalThreadImportError({
                reason: "import_failed",
                message: `Could not add project '${trimmedTitle}': ${cause.message}`,
                cause,
              }),
          ),
        );
      createdByWorkspace.set(normalized, created);
      return created;
    });
  });

  const commitExternalThread = Effect.fn("ExternalThreadImportService.commitExternalThread")(
    function* (input: {
      readonly sourceEnvironmentId: EnvironmentId;
      readonly sourceThreadId: ThreadId;
      readonly handoffId: string;
      readonly resolveTargetProject: (source: {
        readonly workspaceRoot: string;
        readonly title: string;
        readonly repositoryKey?: string | null | undefined;
      }) => Effect.Effect<Project | OrchestrationProjectShell, ExternalThreadImportError>;
      readonly sourceWorkspaceRoot: string;
      readonly sourceProjectTitle: string;
      readonly sourceRepositoryKey?: string | null | undefined;
      readonly title: string;
      readonly sourceProviderInstanceId: string | null | undefined;
      readonly sourceModel: string | null | undefined;
      readonly branch: string | null | undefined;
      readonly worktreePath: string | null | undefined;
      readonly createdAt: string | null | undefined;
      readonly updatedAt: string | null | undefined;
      readonly settled: boolean;
      readonly pinned: boolean;
      readonly messages: ReadonlyArray<RawImportedMessage>;
      readonly providers: ReadonlyArray<ServerProvider>;
      readonly now: DateTime.Utc;
    }) {
      const targetProject = yield* input.resolveTargetProject({
        workspaceRoot: input.sourceWorkspaceRoot,
        title: input.sourceProjectTitle,
        repositoryKey: input.sourceRepositoryKey,
      });
      const modelSelection = resolveLocalModelSelection({
        sourceProviderInstanceId: input.sourceProviderInstanceId,
        sourceModel: input.sourceModel,
        providers: input.providers,
        projectDefault: targetProject.defaultModelSelection,
      });
      const runtimeMode = yield* resolveRuntimeModeForProject(targetProject);
      const capped = capMessages(input.messages);
      const validWorktreePath =
        input.worktreePath && (yield* isExistingDirectory(input.worktreePath))
          ? input.worktreePath
          : undefined;
      const validBranch = input.branch
        ? Option.getOrUndefined(decodeGitRefName(input.branch))
        : undefined;
      const createdAt = parseIsoOrFallback(input.createdAt, input.now);
      const updatedAt = parseIsoOrFallback(input.updatedAt, createdAt);
      const title = input.title.trim() || "Imported thread";

      const importedResult = yield* threadImport.importThread({
        source: {
          environmentId: input.sourceEnvironmentId,
          threadId: input.sourceThreadId,
          handoffId: input.handoffId,
        },
        projectId: targetProject.id,
        title,
        modelSelection,
        runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        linkOrigin: undefined,
        createdBy: "user",
        creationSource: "server",
        createdAt,
        updatedAt,
        settled: input.settled,
        pinned: input.pinned,
        ...(validBranch !== undefined ? { branch: validBranch } : {}),
        ...(validWorktreePath !== undefined ? { worktreePath: validWorktreePath } : {}),
        messages: capped.messages,
        ...(capped.omittedMessageCount > 0
          ? { omittedMessageCount: capped.omittedMessageCount }
          : {}),
      });

      return {
        sourceThreadId: input.sourceThreadId,
        threadId: importedResult.threadId,
        projectId: importedResult.projectId,
        title,
        created: importedResult.created,
      } satisfies ExternalThreadImportItemResult;
    },
  );

  const scanLocalT3: ExternalThreadImportService["Service"]["scanLocalT3"] = Effect.fn(
    "ExternalThreadImportService.scanLocalT3",
  )(function* (input) {
    const databasePath = resolveDatabasePath(input.databasePath);
    const exists = yield* fileSystem.exists(databasePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return {
        databasePath,
        available: false,
        reason: `No T3 Code database was found at ${databasePath}.`,
        migrationHead: null,
        projects: [],
      } satisfies LocalT3ScanResult;
    }

    const shells = yield* listLocalProjectShells();
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const db = yield* openReadOnlyDatabase(databasePath);
        const { migrationHead } = yield* validateLocalT3Schema(db, databasePath);
        const rows = yield* Effect.try({
          try: () =>
            db
              .prepare(
                `
                SELECT
                  p.project_id,
                  p.title,
                  p.workspace_root,
                  p.updated_at,
                  COUNT(t.thread_id) AS thread_count,
                  MAX(t.updated_at) AS last_thread_at
                FROM projection_projects p
                LEFT JOIN orchestration_v2_projection_threads t
                  ON t.project_id = p.project_id
                  AND t.archived_at IS NULL
                  AND ${VALID_T3_VISIBLE_THREAD_SQL}
                WHERE p.deleted_at IS NULL
                GROUP BY p.project_id
                ORDER BY COALESCE(MAX(t.updated_at), p.updated_at) DESC
              `,
              )
              .all() as unknown as ReadonlyArray<LocalProjectRow>,
          catch: (cause) =>
            new ExternalThreadImportError({
              reason: "incompatible_database",
              message: `Could not query projects from ${databasePath}.`,
              cause,
            }),
        });

        const projects: ReadonlyArray<LocalT3ProjectSummary> = rows.map((row) => ({
          projectId: ProjectId.make(row.project_id),
          title: row.title,
          workspaceRoot: row.workspace_root,
          threadCount: toNonNegativeInt(row.thread_count),
          lastThreadAt: row.last_thread_at,
          updatedAt: row.updated_at,
          localProjectId:
            matchLocalProject(shells, { workspaceRoot: row.workspace_root })?.id ?? null,
        }));

        return {
          databasePath,
          available: true,
          migrationHead,
          projects,
        } satisfies LocalT3ScanResult;
      }),
    );
  });

  const listLocalT3Threads: ExternalThreadImportService["Service"]["listLocalT3Threads"] =
    Effect.fn("ExternalThreadImportService.listLocalT3Threads")(function* (input) {
      const databasePath = resolveDatabasePath(input.databasePath);
      const limit = input.limit ?? 50;
      const cursor = input.cursor ?? 0;
      const includeArchived = input.includeArchived === true;
      const search = input.search?.trim() ?? "";

      const { rows, total } = yield* Effect.scoped(
        Effect.gen(function* () {
          const db = yield* openReadOnlyDatabase(databasePath);
          yield* validateLocalT3Schema(db, databasePath);

          const conditions: Array<string> = [VALID_T3_VISIBLE_THREAD_SQL, "p.deleted_at IS NULL"];
          const params: Array<string | number> = [];
          if (input.projectId !== undefined) {
            conditions.push("t.project_id = ?");
            params.push(input.projectId);
          }
          if (!includeArchived) {
            conditions.push("t.archived_at IS NULL");
          }
          if (search.length > 0) {
            const escaped = search.replace(/[\\%_]/g, "\\$&");
            conditions.push("LOWER(t.title) LIKE ? ESCAPE '\\'");
            params.push(`%${escaped.toLowerCase()}%`);
          }
          const whereSql = conditions.join(" AND ");

          const countRow = yield* Effect.try({
            try: () =>
              db
                .prepare(
                  `
                SELECT COUNT(*) AS total
                FROM orchestration_v2_projection_threads t
                INNER JOIN projection_projects p ON p.project_id = t.project_id
                WHERE ${whereSql}
              `,
                )
                .get(...params) as { readonly total: number },
            catch: (cause) =>
              new ExternalThreadImportError({
                reason: "incompatible_database",
                message: `Could not count threads in ${databasePath}.`,
                cause,
              }),
          });

          const threadRows = yield* Effect.try({
            try: () =>
              db
                .prepare(
                  `
                ${LOCAL_T3_THREAD_SELECT_SQL}
                WHERE ${whereSql}
                ORDER BY t.updated_at DESC
                LIMIT ? OFFSET ?
              `,
                )
                .all(...params, limit, cursor) as unknown as ReadonlyArray<LocalThreadRow>,
            catch: (cause) =>
              new ExternalThreadImportError({
                reason: "incompatible_database",
                message: `Could not list threads from ${databasePath}.`,
                cause,
              }),
          });

          return { rows: threadRows, total: countRow.total };
        }),
      );

      const threadIds = rows.map((row) => ThreadId.make(row.thread_id));
      const importedLookup = yield* importedThreadLookup(
        LOCAL_T3_ENVIRONMENT_ID,
        LOCAL_T3_HANDOFF_ID,
        threadIds,
      );

      const threads = rows.map((row) => {
        const sourceThreadId = ThreadId.make(row.thread_id);
        const importedThreadId = importedLookup.get(sourceThreadId) ?? null;
        return {
          threadId: sourceThreadId,
          projectId: ProjectId.make(row.project_id),
          projectTitle: row.project_title,
          workspaceRoot: row.workspace_root,
          title: row.title,
          providerInstanceId: row.provider_instance_id,
          model: row.model,
          branch: row.branch,
          archived: row.archived_at !== null,
          settled: row.settled_override === "settled" || row.settled_at !== null,
          pinned: row.pinned_at !== null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          alreadyImported: importedThreadId !== null,
          importedThreadId,
        };
      });

      const nextCursor =
        cursor + threads.length < total ? toNonNegativeInt(cursor + threads.length) : null;
      return {
        threads,
        nextCursor,
        total: toNonNegativeInt(total),
      } satisfies LocalT3ListThreadsResult;
    });

  const importLocalT3Threads: ExternalThreadImportService["Service"]["importLocalT3Threads"] =
    Effect.fn("ExternalThreadImportService.importLocalT3Threads")(function* (input) {
      const databasePath = resolveDatabasePath(input.databasePath);
      const resolveTargetProject = yield* makeTargetProjectResolver({
        targetProjectId: input.targetProjectId,
        createMissingProjects: input.createMissingProjects,
      });
      const providers = yield* providerRegistry.getProviders;
      const now = yield* DateTime.now;

      const loadedThreads = yield* Effect.scoped(
        Effect.gen(function* () {
          const db = yield* openReadOnlyDatabase(databasePath);
          yield* validateLocalT3Schema(db, databasePath);

          const threadStmt = db.prepare(
            `
          ${LOCAL_T3_THREAD_SELECT_SQL}
          WHERE t.thread_id = ? AND t.deleted_at IS NULL AND p.deleted_at IS NULL
        `,
          );
          const msgStmt = db.prepare(
            `
          SELECT role, created_at, payload_json
          FROM orchestration_v2_projection_messages
          WHERE thread_id = ?
          ORDER BY created_at ASC, message_id ASC
        `,
          );

          return yield* Effect.try({
            try: () =>
              input.threadIds.map((sourceThreadId) => {
                const row = threadStmt.get(sourceThreadId) as unknown as LocalThreadRow | undefined;
                if (row === undefined) {
                  return {
                    sourceThreadId,
                    row: null,
                    messages: [] as ReadonlyArray<RawImportedMessage>,
                  };
                }
                const rawRows = msgStmt.all(
                  sourceThreadId,
                ) as unknown as ReadonlyArray<LocalMessageRow>;
                const messages: Array<RawImportedMessage> = [];
                for (const msg of rawRows) {
                  if (msg.role !== "user" && msg.role !== "assistant") {
                    continue;
                  }
                  const text = parseMessageText(msg.payload_json);
                  if (text === null) continue;
                  messages.push({
                    role: msg.role,
                    text,
                    createdAt: msg.created_at || row.created_at,
                  });
                }
                return { sourceThreadId, row, messages };
              }),
            catch: (cause) =>
              new ExternalThreadImportError({
                reason: "incompatible_database",
                message: `Could not read thread messages from ${databasePath}.`,
                cause,
              }),
          });
        }),
      );

      const imported: Array<ExternalThreadImportItemResult> = [];
      const skipped: Array<ExternalThreadImportSkippedItem> = [];

      for (const entry of loadedThreads) {
        if (entry.row === null) {
          skipped.push({
            sourceThreadId: entry.sourceThreadId,
            reason: "Thread was not found or has been deleted in the T3 Code database.",
          });
          continue;
        }

        const row = entry.row;
        const result = yield* Effect.result(
          commitExternalThread({
            sourceEnvironmentId: LOCAL_T3_ENVIRONMENT_ID,
            sourceThreadId: entry.sourceThreadId,
            handoffId: LOCAL_T3_HANDOFF_ID,
            resolveTargetProject,
            sourceWorkspaceRoot: row.workspace_root,
            sourceProjectTitle: row.project_title,
            title: row.title,
            sourceProviderInstanceId: row.provider_instance_id,
            sourceModel: row.model,
            branch: row.branch,
            worktreePath: row.worktree_path,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            settled: row.settled_override === "settled" || row.settled_at !== null,
            pinned: row.pinned_at !== null,
            messages: entry.messages,
            providers,
            now,
          }),
        );

        if (result._tag === "Success") {
          imported.push(result.success);
        } else {
          skipped.push({
            sourceThreadId: entry.sourceThreadId,
            reason: errorMessageOf(result.failure),
          });
        }
      }

      return { imported, skipped } satisfies ExternalThreadImportBatchResult;
    });

  const requirePeerLinkLabel = Effect.fn("ExternalThreadImportService.requirePeerLinkLabel")(
    function* (peerEnvironmentId: EnvironmentId) {
      const link = yield* peerLinks.get(peerEnvironmentId).pipe(
        Effect.mapError(
          (cause) =>
            new ExternalThreadImportError({
              reason: "peer_unavailable",
              message: cause.message,
              cause,
            }),
        ),
      );
      if (Option.isNone(link)) {
        return yield* new ExternalThreadImportError({
          reason: "peer_unavailable",
          message: `Machine '${peerEnvironmentId}' is not linked.`,
        });
      }
      return link.value.label;
    },
  );

  const fetchAllPeerProjects = Effect.fn("ExternalThreadImportService.fetchAllPeerProjects")(
    function* (peerEnvironmentId: EnvironmentId, peerLabel: string) {
      const collected: Array<PeerListedProject> = [];
      let cursor: number | null = 0;
      for (let pageIndex = 0; pageIndex < MAX_PEER_PROJECT_PAGES && cursor !== null; pageIndex++) {
        const page: PeerProjectListResult = yield* peerMcpClient
          .call({
            environmentId: peerEnvironmentId,
            tool: "deva_project_list",
            arguments: { cursor, limit: PEER_READ_PAGE_LIMIT },
            limits: PEER_READ_LIMITS,
            success: PeerProjectListResult,
          })
          .pipe(Effect.mapError((error) => mapPeerFailure(peerLabel, error)));
        collected.push(...page.projects);
        cursor = page.nextCursor;
      }
      return collected;
    },
  );

  const listPeerProjects: ExternalThreadImportService["Service"]["listPeerProjects"] = Effect.fn(
    "ExternalThreadImportService.listPeerProjects",
  )(function* (input) {
    const peerLabel = yield* requirePeerLinkLabel(input.peerEnvironmentId);
    const [remoteProjects, localShells] = yield* Effect.all([
      fetchAllPeerProjects(input.peerEnvironmentId, peerLabel),
      listLocalProjectShells(),
    ]);

    const projects: ReadonlyArray<PeerImportProjectSummary> = remoteProjects.map((project) => {
      const repositoryKey = project.repositoryIdentity?.canonicalKey ?? null;
      const localMatch = matchLocalProject(localShells, {
        workspaceRoot: project.workspaceRoot,
        repositoryKey,
      });
      return {
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        repositoryKey,
        localProjectId: localMatch?.id ?? null,
      };
    });

    return { projects } satisfies PeerImportListProjectsResult;
  });

  const listPeerThreads: ExternalThreadImportService["Service"]["listPeerThreads"] = Effect.fn(
    "ExternalThreadImportService.listPeerThreads",
  )(function* (input) {
    const peerLabel = yield* requirePeerLinkLabel(input.peerEnvironmentId);
    const listed = yield* peerMcpClient
      .call({
        environmentId: input.peerEnvironmentId,
        tool: "deva_thread_list",
        arguments: {
          ...(input.projectId !== undefined
            ? { projectId: input.projectId }
            : { allProjects: true }),
          ...(input.search !== undefined && input.search.trim().length > 0
            ? { titleContains: input.search.trim() }
            : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          limit: input.limit ?? 50,
        },
        limits: PEER_READ_LIMITS,
        success: OrchestratorMcpThreadListResult,
      })
      .pipe(Effect.mapError((error) => mapPeerFailure(peerLabel, error)));

    const importedLookup = yield* importedThreadLookup(
      input.peerEnvironmentId,
      PEER_PULL_HANDOFF_ID,
      listed.threads.map((thread) => thread.threadId),
    );

    const threads = listed.threads.map((thread) => {
      const importedThreadId = importedLookup.get(thread.threadId) ?? null;
      return {
        threadId: thread.threadId,
        projectId: thread.projectId,
        title: thread.title,
        providerInstanceId: thread.providerInstanceId,
        model: thread.model,
        status: thread.status,
        settled: thread.settled,
        pinned: thread.pinned === true,
        itemCount: thread.itemCount,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        alreadyImported: importedThreadId !== null,
        importedThreadId,
      };
    });

    return {
      threads,
      nextCursor: listed.nextCursor,
      total: listed.total,
    } satisfies PeerImportListThreadsResult;
  });

  const readFullPeerItemText = Effect.fn("ExternalThreadImportService.readFullPeerItemText")(
    function* (input: {
      readonly peerEnvironmentId: EnvironmentId;
      readonly peerLabel: string;
      readonly threadId: ThreadId;
      readonly itemId: string;
      readonly initialText: string;
      readonly initialNextOffset: number | null | undefined;
    }) {
      let text = input.initialText;
      let offset = input.initialNextOffset ?? null;
      for (let chunk = 0; chunk < MAX_PEER_TEXT_CHUNKS && offset !== null; chunk++) {
        const page: OrchestratorMcpThreadReadResult = yield* peerMcpClient
          .call({
            environmentId: input.peerEnvironmentId,
            tool: "deva_thread_read",
            arguments: {
              threadId: input.threadId,
              itemId: input.itemId,
              textOffset: offset,
              maxCharsPerItem: PEER_READ_MAX_CHARS,
              runLimit: 1,
            },
            limits: PEER_READ_LIMITS,
            success: OrchestratorMcpThreadReadResult,
          })
          .pipe(Effect.mapError((error) => mapPeerFailure(input.peerLabel, error)));
        const piece = page.items.find((item) => item.itemId === input.itemId) ?? page.items[0];
        if (piece === undefined || piece.text === null || piece.text.length === 0) break;
        text += piece.text;
        offset = piece.textTruncated ? (piece.nextTextOffset ?? null) : null;
      }
      return text;
    },
  );

  const readFullPeerThread = Effect.fn("ExternalThreadImportService.readFullPeerThread")(function* (
    peerEnvironmentId: EnvironmentId,
    peerLabel: string,
    threadId: ThreadId,
  ) {
    const items: Array<RawImportedMessage> = [];
    let afterPosition: number | null = -1;
    let detail: OrchestratorMcpThreadReadResult["thread"] | null = null;

    for (
      let pageIndex = 0;
      pageIndex < MAX_PEER_THREAD_READ_PAGES && afterPosition !== null;
      pageIndex++
    ) {
      const page: OrchestratorMcpThreadReadResult = yield* peerMcpClient
        .call({
          environmentId: peerEnvironmentId,
          tool: "deva_thread_read",
          arguments: {
            threadId,
            view: "messages",
            limit: PEER_READ_PAGE_LIMIT,
            maxCharsPerItem: PEER_READ_MAX_CHARS,
            runLimit: 1,
            afterPosition,
          },
          limits: PEER_READ_LIMITS,
          success: OrchestratorMcpThreadReadResult,
        })
        .pipe(Effect.mapError((error) => mapPeerFailure(peerLabel, error)));

      detail = page.thread;
      for (const item of page.items) {
        if (
          item.type === "assistant_message" &&
          item.status === "cancelled" &&
          (item.text === null || item.text === "")
        ) {
          continue;
        }
        const role =
          item.type === "user_message"
            ? ("user" as const)
            : item.type === "assistant_message"
              ? ("assistant" as const)
              : null;
        if (role === null) continue;
        let text = item.text ?? "";
        if (item.textTruncated && item.nextTextOffset != null) {
          text = yield* readFullPeerItemText({
            peerEnvironmentId,
            peerLabel,
            threadId,
            itemId: item.itemId,
            initialText: text,
            initialNextOffset: item.nextTextOffset,
          });
        }
        if (text.trim().length === 0) continue;
        items.push({ role, text, createdAt: item.updatedAt });
      }
      if (!page.hasMore || page.nextPosition === null) break;
      afterPosition = page.nextPosition;
    }

    return { detail, items };
  });

  const importPeerThreads: ExternalThreadImportService["Service"]["importPeerThreads"] = Effect.fn(
    "ExternalThreadImportService.importPeerThreads",
  )(function* (input) {
    const peerLabel = yield* requirePeerLinkLabel(input.peerEnvironmentId);
    const resolveTargetProject = yield* makeTargetProjectResolver({
      targetProjectId: input.targetProjectId,
      createMissingProjects: input.createMissingProjects,
    });
    const remoteProjectsById =
      input.targetProjectId === undefined
        ? new Map(
            (yield* fetchAllPeerProjects(input.peerEnvironmentId, peerLabel)).map((project) => [
              project.id,
              project,
            ]),
          )
        : new Map<ProjectId, PeerListedProject>();
    const providers = yield* providerRegistry.getProviders;
    const now = yield* DateTime.now;

    const imported: Array<ExternalThreadImportItemResult> = [];
    const skipped: Array<ExternalThreadImportSkippedItem> = [];

    for (const sourceThreadId of input.threadIds) {
      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          const { detail, items } = yield* readFullPeerThread(
            input.peerEnvironmentId,
            peerLabel,
            sourceThreadId,
          );
          if (detail === null) {
            return yield* new ExternalThreadImportError({
              reason: "not_found",
              message: `Thread '${sourceThreadId}' was not found on ${peerLabel}.`,
            });
          }

          const remoteProject = remoteProjectsById.get(detail.projectId);
          if (input.targetProjectId === undefined && remoteProject === undefined) {
            return yield* new ExternalThreadImportError({
              reason: "project_required",
              message: `Remote project '${detail.projectId}' could not be resolved on ${peerLabel}. Pick a local target project.`,
            });
          }

          return yield* commitExternalThread({
            sourceEnvironmentId: input.peerEnvironmentId,
            sourceThreadId,
            handoffId: PEER_PULL_HANDOFF_ID,
            resolveTargetProject,
            sourceWorkspaceRoot: remoteProject?.workspaceRoot ?? "",
            sourceProjectTitle: remoteProject?.title ?? detail.title,
            sourceRepositoryKey: remoteProject?.repositoryIdentity?.canonicalKey ?? null,
            title: detail.title,
            sourceProviderInstanceId: detail.providerInstanceId,
            sourceModel: detail.model,
            branch: detail.branch,
            worktreePath: detail.worktreePath,
            createdAt: detail.createdAt,
            updatedAt: detail.updatedAt,
            settled: detail.settled,
            pinned: detail.pinned === true,
            messages: items,
            providers,
            now,
          });
        }),
      );

      if (outcome._tag === "Success") {
        imported.push(outcome.success);
      } else {
        skipped.push({
          sourceThreadId,
          reason: errorMessageOf(outcome.failure),
        });
      }
    }

    return { imported, skipped } satisfies ExternalThreadImportBatchResult;
  });

  return ExternalThreadImportService.of({
    scanLocalT3,
    listLocalT3Threads,
    importLocalT3Threads,
    listPeerProjects,
    listPeerThreads,
    importPeerThreads,
  });
});

export const layer = Layer.effect(ExternalThreadImportService, make);

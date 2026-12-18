import {
  AgentSessionImportResult,
  AgentSessionScanResult,
  ExternalThreadImportBatchResult,
  type ExternalThreadImportItemResult,
  type ExternalThreadImportSkippedItem,
  LocalT3ListThreadsResult,
  LocalT3ScanResult,
  NonNegativeInt,
  OrchestratorMcpEnvironmentLinksResult,
  PeerImportListProjectsResult,
  PeerImportListThreadsResult,
  ProjectId,
  ThreadId,
} from "@deva/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

import { projectLocationFlags } from "./config.ts";
import {
  jsonFlag,
  printJson,
  reportThreadErrors,
  resolveProject,
  type ThreadTools,
  ThreadUsageError,
  withThreadTools,
} from "./thread.ts";

const LOCAL_T3_LIST_PAGE_LIMIT = 100;
const LOCAL_T3_IMPORT_BATCH_SIZE = 100;
const PEER_IMPORT_BATCH_SIZE = 50;

const databaseFlag = Flag.String("db").pipe(
  Flag.withDescription(
    "Path to a local Deva Code or T3 Code statev2.sqlite file. Defaults to ~/.t3/userdata/statev2.sqlite.",
  ),
  Flag.optional,
);

const projectFilterFlag = Flag.String("project").pipe(
  Flag.withDescription("Only include threads from this source project id."),
  Flag.optional,
);

const targetProjectFlag = Flag.String("target-project").pipe(
  Flag.withDescription("Local project id or folder path to migrate threads into."),
  Flag.optional,
);

const createMissingProjectsFlag = Flag.Boolean("create-missing-projects").pipe(
  Flag.withDescription(
    "Create missing local projects automatically when no target project matches.",
  ),
  Flag.withDefault(false),
);

const includeArchivedFlag = Flag.Boolean("include-archived").pipe(
  Flag.withDescription(
    "Include archived threads when scanning or listing a local SQLite database.",
  ),
  Flag.withDefault(false),
);

const searchFlag = Flag.String("search").pipe(
  Flag.withDescription("Case-insensitive substring filter on thread titles."),
  Flag.optional,
);

const limitFlag = Flag.Int("limit").pipe(
  Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  Flag.withDescription("Maximum threads to return per page (1-100)."),
  Flag.optional,
);

const cursorFlag = Flag.Int("cursor").pipe(
  Flag.withSchema(NonNegativeInt),
  Flag.withDescription("Pagination offset returned as nextCursor."),
  Flag.optional,
);

const allPagesFlag = Flag.Boolean("all").pipe(
  Flag.withDescription("Follow pagination cursors until every matching thread is included."),
  Flag.withDefault(false),
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("List matching thread ids without migrating anything."),
  Flag.withDefault(false),
);

const threadIdsFlag = Flag.String("thread").pipe(
  Flag.withDescription("Source thread id to migrate. Repeat for multiple threads."),
  Flag.atLeast(0),
);

const peerArgument = Argument.String("peer").pipe(
  Argument.withDescription("Linked peer environment id or label (see `deva_environment_links`)."),
);

const chunkArray = <T>(items: ReadonlyArray<T>, size: number): ReadonlyArray<ReadonlyArray<T>> => {
  const chunks: Array<ReadonlyArray<T>> = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
};

const dedupeThreadIds = (ids: ReadonlyArray<string>): ReadonlyArray<ThreadId> => {
  const seen = new Set<string>();
  const unique: Array<ThreadId> = [];
  for (const id of ids) {
    const trimmed = id.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(ThreadId.make(trimmed));
  }
  return unique;
};

const validateBatchFlags = Effect.fn("cli.import.validateBatchFlags")(function* (input: {
  readonly all: boolean;
  readonly thread: ReadonlyArray<string>;
  readonly targetProject: Option.Option<string>;
  readonly createMissingProjects: boolean;
}) {
  if (input.all && input.thread.length > 0) {
    return yield* new ThreadUsageError({ detail: "Pass either --all or --thread, not both." });
  }
  if (!input.all && input.thread.length === 0) {
    return yield* new ThreadUsageError({ detail: "Pass --all or at least one --thread <id>." });
  }
  if (Option.isSome(input.targetProject) && input.createMissingProjects) {
    return yield* new ThreadUsageError({
      detail: "Pass either --target-project or --create-missing-projects, not both.",
    });
  }
});

const collectPaginated = Effect.fn("cli.import.collectPaginated")(function* <
  Page extends {
    readonly threads: ReadonlyArray<unknown>;
    readonly nextCursor: number | null;
    readonly total: number;
  },
  E,
  R,
>(input: {
  readonly all: boolean;
  readonly startCursor: Option.Option<number>;
  readonly limit: Option.Option<number>;
  readonly fetchPage: (
    cursor: number | undefined,
    limit: number | undefined,
  ) => Effect.Effect<Page, E, R>;
}) {
  if (!input.all) {
    const page: Page = yield* input.fetchPage(
      Option.getOrUndefined(input.startCursor),
      Option.getOrUndefined(input.limit),
    );
    return {
      threads: page.threads as ReadonlyArray<Page["threads"][number]>,
      nextCursor: page.nextCursor,
      total: page.total,
    };
  }

  const threads: Array<Page["threads"][number]> = [];
  let cursor: number | null = Option.getOrElse(input.startCursor, () => 0);
  let total = 0;
  const pageLimit = Option.getOrElse(input.limit, () => LOCAL_T3_LIST_PAGE_LIMIT);
  while (cursor !== null) {
    const page: Page = yield* input.fetchPage(cursor, pageLimit);
    threads.push(...page.threads);
    total = page.total;
    cursor = page.nextCursor;
  }
  return {
    threads,
    nextCursor: null as number | null,
    total,
  };
});

const runBatchedImport = Effect.fn("cli.import.runBatchedImport")(function* <
  ThreadSummary,
  E,
  R,
>(input: {
  readonly dryRun: boolean;
  readonly listedThreads: ReadonlyArray<ThreadSummary>;
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly batchSize: number;
  readonly importBatch: (
    batch: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<ExternalThreadImportBatchResult, E, R>;
  readonly json: boolean;
}) {
  if (input.dryRun) {
    const dryRunResult = {
      dryRun: true as const,
      count: input.threadIds.length,
      threadIds: input.threadIds,
      threads: input.listedThreads,
    };
    if (input.json) {
      yield* printJson(dryRunResult);
      return;
    }
    yield* Console.log(`Dry run: ${input.threadIds.length} thread(s) would be imported.`);
    for (const threadId of input.threadIds) {
      yield* Console.log(`  ${threadId}`);
    }
    return;
  }

  const imported: Array<ExternalThreadImportItemResult> = [];
  const skipped: Array<ExternalThreadImportSkippedItem> = [];
  for (const batch of chunkArray(input.threadIds, input.batchSize)) {
    const result = yield* input.importBatch(batch);
    imported.push(...result.imported);
    skipped.push(...result.skipped);
  }
  const aggregated = { imported, skipped } satisfies ExternalThreadImportBatchResult;
  if (input.json) {
    yield* printJson(aggregated);
    return;
  }
  yield* Console.log(`Imported ${imported.length} thread(s); skipped ${skipped.length}.`);
  for (const item of imported) {
    yield* Console.log(
      `  ${item.sourceThreadId} -> ${item.threadId} (${item.created ? "created" : "existing"})  ${item.title}`,
    );
  }
  for (const item of skipped) {
    yield* Console.log(`  skipped ${item.sourceThreadId}: ${item.reason}`);
  }
});

const resolvePeerEnvironmentId = Effect.fn("cli.import.resolvePeerEnvironmentId")(function* (
  tools: ThreadTools,
  identifier: string,
) {
  const trimmed = identifier.trim();
  if (trimmed.length === 0) {
    return yield* new ThreadUsageError({ detail: "Peer identifier cannot be empty." });
  }
  const result = yield* tools.call(
    "deva_environment_links",
    {},
    OrchestratorMcpEnvironmentLinksResult,
  );
  const exactId = result.links.find((link) => link.environmentId === trimmed);
  if (exactId !== undefined) return exactId.environmentId;

  const lower = trimmed.toLowerCase();
  const labelMatches = result.links.filter((link) => link.label.trim().toLowerCase() === lower);
  if (labelMatches.length === 1) return labelMatches[0]!.environmentId;
  if (labelMatches.length > 1) {
    return yield* new ThreadUsageError({
      detail: `Peer label '${trimmed}' matches multiple links: ${labelMatches.map((link) => link.environmentId).join(", ")}. Pass the environment id instead.`,
    });
  }
  const available =
    result.links.length === 0
      ? result.notListed
      : `Available links: ${result.links.map((link) => `${link.label} (${link.environmentId})`).join(", ")}.`;
  return yield* new ThreadUsageError({
    detail: `Linked environment '${trimmed}' was not found. ${available}`,
  });
});

const resolveOptionalTargetProjectId = Effect.fn("cli.import.resolveOptionalTargetProjectId")(
  function* (tools: ThreadTools, targetProject: Option.Option<string>) {
    if (Option.isNone(targetProject)) return undefined;
    const project = yield* resolveProject(tools, targetProject.value);
    return project.id;
  },
);

const t3ScanCommand = Command.make("scan", {
  ...projectLocationFlags,
  databasePath: databaseFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Scan a local Deva Code or T3 Code statev2.sqlite database and list projects.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.import.t3.scan")(function* (tools) {
        const result = yield* tools.call(
          "deva_import_local_t3_scan",
          Option.isSome(flags.databasePath) ? { databasePath: flags.databasePath.value } : {},
          LocalT3ScanResult,
        );
        if (flags.json) return yield* printJson(result);
        yield* Console.log(
          `${result.databasePath}  ${result.available ? `available (migration ${result.migrationHead ?? "unknown"})` : `unavailable (${result.reason ?? "unknown"})`}`,
        );
        for (const project of result.projects) {
          yield* Console.log(
            `  ${project.projectId}  threads=${project.threadCount}  ${project.title}  ${project.workspaceRoot}${
              project.localProjectId === null ? "" : `  -> local:${project.localProjectId}`
            }`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const t3ListCommand = Command.make("list", {
  ...projectLocationFlags,
  databasePath: databaseFlag,
  project: projectFilterFlag,
  includeArchived: includeArchivedFlag,
  search: searchFlag,
  limit: limitFlag,
  cursor: cursorFlag,
  all: allPagesFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List threads in a local Deva Code or T3 Code SQLite database."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.import.t3.list")(function* (tools) {
        const collected = yield* collectPaginated({
          all: flags.all,
          startCursor: flags.cursor,
          limit: flags.limit,
          fetchPage: (cursor, limit) =>
            tools.call(
              "deva_import_local_t3_list",
              {
                ...(Option.isSome(flags.databasePath)
                  ? { databasePath: flags.databasePath.value }
                  : {}),
                ...(Option.isSome(flags.project)
                  ? { projectId: ProjectId.make(flags.project.value) }
                  : {}),
                ...(flags.includeArchived ? { includeArchived: true } : {}),
                ...(Option.isSome(flags.search) ? { search: flags.search.value } : {}),
                ...(cursor !== undefined ? { cursor } : {}),
                ...(limit !== undefined ? { limit } : {}),
              },
              LocalT3ListThreadsResult,
            ),
        });
        if (flags.json) return yield* printJson(collected);
        if (collected.nextCursor !== null) {
          yield* Console.error(
            `More threads follow (${collected.total} total): pass --cursor ${collected.nextCursor} or --all.`,
          );
        }
        for (const thread of collected.threads) {
          yield* Console.log(
            `${thread.threadId}  ${thread.alreadyImported ? "imported" : "new     "}  ${thread.projectTitle}  ${thread.title}`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const t3RunCommand = Command.make("run", {
  ...projectLocationFlags,
  databasePath: databaseFlag,
  project: projectFilterFlag,
  targetProject: targetProjectFlag,
  createMissingProjects: createMissingProjectsFlag,
  includeArchived: includeArchivedFlag,
  search: searchFlag,
  all: allPagesFlag,
  dryRun: dryRunFlag,
  thread: threadIdsFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Migrate selected threads (or all matching threads) from a local Deva Code or T3 Code SQLite database.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      yield* validateBatchFlags(flags);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.import.t3.run")(function* (tools) {
          const targetProjectId = yield* resolveOptionalTargetProjectId(tools, flags.targetProject);
          let listedThreads: LocalT3ListThreadsResult["threads"] = [];
          let requestedIds: ReadonlyArray<ThreadId>;
          if (flags.all) {
            const listed = yield* collectPaginated({
              all: true,
              startCursor: Option.none(),
              limit: Option.some(LOCAL_T3_LIST_PAGE_LIMIT),
              fetchPage: (cursor, limit) =>
                tools.call(
                  "deva_import_local_t3_list",
                  {
                    ...(Option.isSome(flags.databasePath)
                      ? { databasePath: flags.databasePath.value }
                      : {}),
                    ...(Option.isSome(flags.project)
                      ? { projectId: ProjectId.make(flags.project.value) }
                      : {}),
                    ...(flags.includeArchived ? { includeArchived: true } : {}),
                    ...(Option.isSome(flags.search) ? { search: flags.search.value } : {}),
                    ...(cursor !== undefined ? { cursor } : {}),
                    ...(limit !== undefined ? { limit } : {}),
                  },
                  LocalT3ListThreadsResult,
                ),
            });
            listedThreads = listed.threads;
            requestedIds = dedupeThreadIds(listed.threads.map((thread) => thread.threadId));
          } else {
            requestedIds = dedupeThreadIds(flags.thread);
          }

          yield* runBatchedImport({
            dryRun: flags.dryRun,
            listedThreads,
            threadIds: requestedIds,
            batchSize: LOCAL_T3_IMPORT_BATCH_SIZE,
            json: flags.json,
            importBatch: (batch) =>
              tools.call(
                "deva_import_local_t3_run",
                {
                  ...(Option.isSome(flags.databasePath)
                    ? { databasePath: flags.databasePath.value }
                    : {}),
                  threadIds: [...batch],
                  ...(targetProjectId !== undefined ? { targetProjectId } : {}),
                  ...(flags.createMissingProjects ? { createMissingProjects: true } : {}),
                },
                ExternalThreadImportBatchResult,
              ),
          });
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const peerProjectsCommand = Command.make("projects", {
  ...projectLocationFlags,
  peer: peerArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List projects on a linked machine and match them locally."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.import.peer.projects")(function* (tools) {
        const peerEnvironmentId = yield* resolvePeerEnvironmentId(tools, flags.peer);
        const result = yield* tools.call(
          "deva_import_peer_projects",
          { peerEnvironmentId },
          PeerImportListProjectsResult,
        );
        if (flags.json) return yield* printJson(result);
        for (const project of result.projects) {
          yield* Console.log(
            `${project.projectId}  ${project.title}  ${project.workspaceRoot}${
              project.localProjectId === null ? "" : `  -> local:${project.localProjectId}`
            }`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const peerListCommand = Command.make("list", {
  ...projectLocationFlags,
  peer: peerArgument,
  project: projectFilterFlag,
  search: searchFlag,
  limit: limitFlag,
  cursor: cursorFlag,
  all: allPagesFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List threads on a linked machine for non-destructive pull."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.import.peer.list")(function* (tools) {
        const peerEnvironmentId = yield* resolvePeerEnvironmentId(tools, flags.peer);
        const collected = yield* collectPaginated({
          all: flags.all,
          startCursor: flags.cursor,
          limit: flags.limit,
          fetchPage: (cursor, limit) =>
            tools.call(
              "deva_import_peer_list",
              {
                peerEnvironmentId,
                ...(Option.isSome(flags.project)
                  ? { projectId: ProjectId.make(flags.project.value) }
                  : {}),
                ...(Option.isSome(flags.search) ? { search: flags.search.value } : {}),
                ...(cursor !== undefined ? { cursor } : {}),
                ...(limit !== undefined ? { limit } : {}),
              },
              PeerImportListThreadsResult,
            ),
        });
        if (flags.json) return yield* printJson(collected);
        if (collected.nextCursor !== null) {
          yield* Console.error(
            `More threads follow (${collected.total} total): pass --cursor ${collected.nextCursor} or --all.`,
          );
        }
        for (const thread of collected.threads) {
          yield* Console.log(
            `${thread.threadId}  ${thread.alreadyImported ? "imported" : "new     "}  ${thread.projectId}  ${thread.title}`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const peerPullCommand = Command.make("pull", {
  ...projectLocationFlags,
  peer: peerArgument,
  project: projectFilterFlag,
  targetProject: targetProjectFlag,
  createMissingProjects: createMissingProjectsFlag,
  search: searchFlag,
  all: allPagesFlag,
  dryRun: dryRunFlag,
  thread: threadIdsFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Pull selected threads (or all matching threads) from a linked machine."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      yield* validateBatchFlags(flags);
      yield* withThreadTools(
        flags,
        Effect.fn("cli.import.peer.pull")(function* (tools) {
          const peerEnvironmentId = yield* resolvePeerEnvironmentId(tools, flags.peer);
          const targetProjectId = yield* resolveOptionalTargetProjectId(tools, flags.targetProject);
          let listedThreads: PeerImportListThreadsResult["threads"] = [];
          let requestedIds: ReadonlyArray<ThreadId>;
          if (flags.all) {
            const listed = yield* collectPaginated({
              all: true,
              startCursor: Option.none(),
              limit: Option.some(LOCAL_T3_LIST_PAGE_LIMIT),
              fetchPage: (cursor, limit) =>
                tools.call(
                  "deva_import_peer_list",
                  {
                    peerEnvironmentId,
                    ...(Option.isSome(flags.project)
                      ? { projectId: ProjectId.make(flags.project.value) }
                      : {}),
                    ...(Option.isSome(flags.search) ? { search: flags.search.value } : {}),
                    ...(cursor !== undefined ? { cursor } : {}),
                    ...(limit !== undefined ? { limit } : {}),
                  },
                  PeerImportListThreadsResult,
                ),
            });
            listedThreads = listed.threads;
            requestedIds = dedupeThreadIds(listed.threads.map((thread) => thread.threadId));
          } else {
            requestedIds = dedupeThreadIds(flags.thread);
          }

          yield* runBatchedImport({
            dryRun: flags.dryRun,
            listedThreads,
            threadIds: requestedIds,
            batchSize: PEER_IMPORT_BATCH_SIZE,
            json: flags.json,
            importBatch: (batch) =>
              tools.call(
                "deva_import_peer_pull",
                {
                  peerEnvironmentId,
                  threadIds: [...batch],
                  ...(targetProjectId !== undefined ? { targetProjectId } : {}),
                  ...(flags.createMissingProjects ? { createMissingProjects: true } : {}),
                },
                ExternalThreadImportBatchResult,
              ),
          });
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const cliScanCommand = Command.make("scan", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Scan local Claude Code, Codex, and Pi provider sessions."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.import.cli.scan")(function* (tools) {
        const result = yield* tools.call("deva_import_cli_scan", {}, AgentSessionScanResult);
        if (flags.json) return yield* printJson(result);
        for (const candidate of result.candidates) {
          yield* Console.log(
            `${candidate.path}  threads=${candidate.threadCount}  sources=${candidate.sources.join(",")}  ${candidate.title}${
              candidate.projectId === undefined ? "" : `  -> local:${candidate.projectId}`
            }`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const cliRunCommand = Command.make("run", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Local project id or path inside the project."),
  ),
  expectedWorkspaceRoot: Flag.String("expected-workspace-root").pipe(
    Flag.withDescription("Verify the project workspace root matches before importing."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Migrate recent Claude Code, Codex, or Pi provider sessions into a project.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.import.cli.run")(function* (tools) {
        const project = yield* resolveProject(tools, flags.project);
        const result = yield* tools.call(
          "deva_import_cli_run",
          {
            projectId: project.id,
            ...(Option.isSome(flags.expectedWorkspaceRoot)
              ? { expectedWorkspaceRoot: flags.expectedWorkspaceRoot.value }
              : {}),
          },
          AgentSessionImportResult,
        );
        if (flags.json) return yield* printJson(result);
        yield* Console.log(
          `Imported ${result.importedCount} session(s) into ${project.title} (${project.id}); skipped ${result.skippedCount}.`,
        );
      }),
    ).pipe(reportThreadErrors),
  ),
);

const localMigrateGroup = Command.make("local").pipe(
  Command.withDescription(
    "Scan, list, and migrate threads from a local Deva Code or T3 Code statev2.sqlite database.",
  ),
  Command.withSubcommands([t3ScanCommand, t3ListCommand, t3RunCommand]),
);

const t3ImportGroup = Command.make("t3").pipe(
  Command.withDescription(
    "Alias for local. Scan, list, and migrate threads from a local Deva Code or T3 Code statev2.sqlite database.",
  ),
  Command.unlisted,
  Command.withSubcommands([t3ScanCommand, t3ListCommand, t3RunCommand]),
);

const peerImportGroup = Command.make("peer").pipe(
  Command.withDescription(
    "List projects/threads and pull threads non-destructively from a linked machine.",
  ),
  Command.withSubcommands([peerProjectsCommand, peerListCommand, peerPullCommand]),
);

const cliImportGroup = Command.make("cli").pipe(
  Command.withDescription("Scan and migrate local Claude Code, Codex, and Pi provider sessions."),
  Command.withSubcommands([cliScanCommand, cliRunCommand]),
);

const migrateDescription =
  "Migrate threads from local Deva Code or T3 Code databases, linked machines, or provider sessions.";

export const migrateCommand = Command.make("migrate").pipe(
  Command.withDescription(migrateDescription),
  Command.withSubcommands([localMigrateGroup, t3ImportGroup, peerImportGroup, cliImportGroup]),
);

export const importCommand = Command.make("import").pipe(
  Command.withDescription(`Alias for migrate. ${migrateDescription}`),
  Command.unlisted,
  Command.withSubcommands([localMigrateGroup, t3ImportGroup, peerImportGroup, cliImportGroup]),
);

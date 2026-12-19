import {
  type CentralSkillSummary,
  OrchestratorMcpFailure,
  type ProjectId,
  type ServerSettingsError,
  type SkillSourceKind,
  type SkillsRegistryError,
  type ThreadToolOverrides,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as SkillsRegistryService from "../../../skills/SkillsRegistryService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SkillsToolkit } from "./tools.ts";

export interface CallerSkillContext {
  readonly isRemoteSession: boolean;
  readonly projectId: ProjectId | undefined;
  readonly cwd: string | undefined;
  readonly threadOverrides: ThreadToolOverrides | undefined;
}

const toCompactSkillSummary = (skill: CentralSkillSummary) => ({
  id: skill.id,
  name: skill.name,
  ...(skill.description === undefined ? {} : { description: skill.description }),
  tags: [...skill.tags],
  triggers: [...skill.triggers],
  ...(skill.version === undefined ? {} : { version: skill.version }),
  source: skill.source,
  companionFiles: [...skill.companionFiles],
  enabled: skill.enabled,
});

export const resolveCallerSkillContext = Effect.fn("SkillsToolkit.resolveCallerSkillContext")(
  function* (
    scope: McpInvocationContext.McpInvocationScope,
    projections: Option.Option<ProjectionStore.ProjectionStoreV2["Service"]>,
    projects: Option.Option<ProjectStore.ProjectStoreV2["Service"]>,
  ): Effect.fn.Return<CallerSkillContext> {
    const isRemoteSession = scope.client !== undefined || scope.thread === undefined;
    const threadId = scope.thread?.threadId;
    if (threadId === undefined || Option.isNone(projections)) {
      return { isRemoteSession, projectId: undefined, cwd: undefined, threadOverrides: undefined };
    }
    const thread = yield* projections.value
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (thread === null) {
      return { isRemoteSession, projectId: undefined, cwd: undefined, threadOverrides: undefined };
    }
    let cwd = thread.worktreePath ?? undefined;
    if (cwd === undefined && Option.isSome(projects)) {
      const project = yield* projects.value
        .get(thread.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      cwd = Option.isSome(project) ? project.value.workspaceRoot : undefined;
    }
    return {
      isRemoteSession,
      projectId: thread.projectId,
      cwd,
      threadOverrides: thread.toolOverrides,
    };
  },
);

/** A field the chosen action needs. */
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);

const mapSkillError = (
  error: SkillsRegistryError | ServerSettingsError,
): OrchestratorMcpFailure => {
  if (error._tag === "ServerSettingsError") {
    return new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: error.message,
    });
  }
  switch (error.code) {
    case "not_found":
    case "path_traversal":
    case "file_too_large":
    case "invalid_root":
    case "unauthorized_unlock":
      return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
    case "read_failed":
      return new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });
  }
};

export const layer = McpToolAccess.toLayer(
  SkillsToolkit,
  Effect.gen(function* () {
    const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
    const projects = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);

    const resolveContext = Effect.fnUntraced(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* resolveCallerSkillContext(scope, projections, projects);
      return {
        ...caller,
        filterContext: {
          threadId: scope.thread?.threadId,
          sessionId: scope.thread?.providerSessionId ?? scope.client?.sessionId,
          projectId: caller.projectId,
          providerInstanceId: scope.thread?.providerInstanceId,
          isRemoteSession: caller.isRemoteSession,
        },
      };
    });

    const list = Effect.fnUntraced(function* (source: SkillSourceKind | undefined) {
      const skills = yield* SkillsRegistryService.SkillsRegistryService;
      const context = yield* resolveContext();
      const catalog = yield* skills
        .listCatalog({
          cwd: context.cwd,
          projectId: context.projectId,
          threadOverrides: context.threadOverrides,
          filterContext: context.filterContext,
        })
        .pipe(Effect.mapError(mapSkillError));
      return {
        skills: catalog.skills
          .filter((skill) => skill.enabled && (source === undefined || skill.source === source))
          .map(toCompactSkillSummary),
        catalogHash: catalog.catalogHash,
      };
    });

    const search = Effect.fnUntraced(function* (input: {
      readonly query: string;
      readonly source: SkillSourceKind | undefined;
      readonly limit: number | undefined;
    }) {
      const skills = yield* SkillsRegistryService.SkillsRegistryService;
      const context = yield* resolveContext();
      const matched = yield* skills
        .searchSkills({
          query: input.query,
          source: input.source,
          limit: input.limit,
          cwd: context.cwd,
          projectId: context.projectId,
          threadOverrides: context.threadOverrides,
          filterContext: context.filterContext,
          includeDisabled: false,
        })
        .pipe(Effect.mapError(mapSkillError));
      return { skills: matched.map(toCompactSkillSummary) };
    });

    const read = Effect.fnUntraced(function* (id: string) {
      const skills = yield* SkillsRegistryService.SkillsRegistryService;
      const context = yield* resolveContext();
      const result = yield* skills
        .readSkill({
          id,
          cwd: context.cwd,
          projectId: context.projectId,
          threadOverrides: context.threadOverrides,
          isRemoteSession: context.isRemoteSession,
          filterContext: context.filterContext,
          includeDisabled: false,
        })
        .pipe(Effect.mapError(mapSkillError));
      return {
        skill: toCompactSkillSummary(result.skill),
        content: result.content,
        sizeBytes: result.sizeBytes,
        truncated: result.truncated,
        ...(context.isRemoteSession || result.localRootPath === undefined
          ? {}
          : { localRootPath: result.localRootPath }),
        companionFilesReadOnly: result.companionFilesReadOnly,
      };
    });

    const readFile = Effect.fnUntraced(function* (id: string, relativePath: string) {
      const skills = yield* SkillsRegistryService.SkillsRegistryService;
      const context = yield* resolveContext();
      const result = yield* skills
        .readCompanionFile({
          id,
          relativePath,
          cwd: context.cwd,
          projectId: context.projectId,
          threadOverrides: context.threadOverrides,
          isRemoteSession: context.isRemoteSession,
          filterContext: context.filterContext,
          includeDisabled: false,
        })
        .pipe(Effect.mapError(mapSkillError));
      return {
        id: result.skill.id,
        relativePath: result.relativePath ?? relativePath,
        content: result.content,
        sizeBytes: result.sizeBytes,
        truncated: result.truncated,
        readOnly: result.companionFilesReadOnly,
      };
    });

    return {
      deva_skill: McpToolAccess.reads(
        Effect.fn("SkillsToolkit.deva_skill")(function* (input) {
          switch (input.action) {
            case "list":
              return yield* list(input.source);
            case "search":
              return yield* search({
                query: yield* required(input.query, "query"),
                source: input.source,
                limit: input.limit,
              });
            case "read":
              return yield* read(yield* required(input.id, "id"));
            case "read_file":
              return yield* readFile(
                yield* required(input.id, "id"),
                yield* required(input.relativePath, "relativePath"),
              );
          }
        }),
      ),
    };
  }),
);

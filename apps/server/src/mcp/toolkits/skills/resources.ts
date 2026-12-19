import type { ServerSettingsError, SkillsRegistryError } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpSchema } from "effect/ai";

import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as SkillsRegistryService from "../../../skills/SkillsRegistryService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { resolveCallerSkillContext } from "./handlers.ts";

const SKILL_URI_SCHEME = "skill://";

const guessMimeType = (relativePath: string): string => {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "application/yaml";
  if (
    lower.endsWith(".ts") ||
    lower.endsWith(".tsx") ||
    lower.endsWith(".js") ||
    lower.endsWith(".mjs")
  ) {
    return "text/javascript";
  }
  if (lower.endsWith(".py")) return "text/x-python";
  if (lower.endsWith(".sh")) return "text/x-shellscript";
  return "text/plain";
};

const parseSkillUri = (
  rawUri: string,
): { readonly id: string; readonly relativePath: string } | null => {
  if (!rawUri.startsWith(SKILL_URI_SCHEME)) return null;
  const withoutScheme = rawUri.slice(SKILL_URI_SCHEME.length);
  const slashIndex = withoutScheme.indexOf("/");
  if (slashIndex <= 0 || slashIndex === withoutScheme.length - 1) return null;
  let id: string;
  let relativePath: string;
  try {
    id = decodeURIComponent(withoutScheme.slice(0, slashIndex));
    relativePath = decodeURIComponent(withoutScheme.slice(slashIndex + 1));
  } catch {
    return null;
  }
  if (
    id.length === 0 ||
    id.includes("/") ||
    id.includes("\\") ||
    id.includes("\0") ||
    id === "." ||
    id === ".."
  ) {
    return null;
  }
  if (relativePath.length === 0 || relativePath.includes("\0")) return null;
  return { id, relativePath };
};

const mapResourceError = (
  error: SkillsRegistryError | ServerSettingsError,
): McpSchema.InvalidParams | McpSchema.InternalError => {
  if (error._tag === "ServerSettingsError") {
    return new McpSchema.InternalError({ message: error.message });
  }
  switch (error.code) {
    case "not_found":
    case "path_traversal":
    case "file_too_large":
    case "invalid_root":
    case "unauthorized_unlock":
      return new McpSchema.InvalidParams({ message: error.message });
    case "read_failed":
      return new McpSchema.InternalError({ message: error.message });
  }
};

const resolveResourceCaller = Effect.fn("SkillsResources.resolveCaller")(function* (
  projections: Option.Option<ProjectionStore.ProjectionStoreV2["Service"]>,
  projects: Option.Option<ProjectStore.ProjectStoreV2["Service"]>,
) {
  const scopeOption = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
  if (Option.isNone(scopeOption)) {
    return {
      isRemoteSession: true,
      projectId: undefined,
      cwd: undefined,
      threadOverrides: undefined,
      filterContext: { isRemoteSession: true },
    };
  }
  const scope = scopeOption.value;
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

export const makeSkillResourceHandlers = Effect.fn("SkillsResources.makeHandlers")(function* () {
  const skills = yield* SkillsRegistryService.SkillsRegistryService;
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const projects = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);

  const readDocument = Effect.fn("SkillsResources.readDocument")(function* (uri: string) {
    const parsed = parseSkillUri(uri);
    if (parsed === null || parsed.relativePath.toLowerCase() !== "skill.md") {
      return yield* new McpSchema.InvalidParams({ message: `Invalid skill URI '${uri}'.` });
    }
    const caller = yield* resolveResourceCaller(projections, projects);
    const result = yield* skills
      .readSkill({
        id: parsed.id,
        cwd: caller.cwd,
        projectId: caller.projectId,
        threadOverrides: caller.threadOverrides,
        isRemoteSession: caller.isRemoteSession,
        filterContext: caller.filterContext,
        includeDisabled: false,
      })
      .pipe(Effect.mapError(mapResourceError));
    return {
      contents: [
        {
          uri,
          mimeType: "text/markdown",
          text: result.content,
        },
      ],
    };
  });

  const readCompanionFile = Effect.fn("SkillsResources.readCompanionFile")(function* (uri: string) {
    const parsed = parseSkillUri(uri);
    if (parsed === null) {
      return yield* new McpSchema.InvalidParams({ message: `Invalid skill URI '${uri}'.` });
    }
    const caller = yield* resolveResourceCaller(projections, projects);
    const result = yield* skills
      .readCompanionFile({
        id: parsed.id,
        relativePath: parsed.relativePath,
        cwd: caller.cwd,
        projectId: caller.projectId,
        threadOverrides: caller.threadOverrides,
        isRemoteSession: caller.isRemoteSession,
        filterContext: caller.filterContext,
        includeDisabled: false,
      })
      .pipe(Effect.mapError(mapResourceError));
    return {
      contents: [
        {
          uri,
          mimeType: guessMimeType(result.relativePath ?? parsed.relativePath),
          text: result.content,
        },
      ],
    };
  });

  return {
    skills,
    readDocument,
    readCompanionFile,
  };
});

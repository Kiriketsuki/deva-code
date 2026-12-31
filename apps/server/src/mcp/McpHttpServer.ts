import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FeatureFlags from "@deva/shared/FeatureFlags";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { AiError, McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  AuthSessionId,
  type DevaToolkitId,
  type EnvironmentTemplateId,
  managedCapabilityDenial,
  OrchestratorMcpFailure,
  ProviderInteractionMode,
  RuntimeMode,
  OrchestrationV2LinkedSender,
  ThreadId,
  type ProviderInstanceConfigMap,
} from "@deva/contracts";
import { findCredentialKinds } from "@deva/shared/credentials";
import {
  hasAnyVisibleDevaToolkit,
  roleEagerDevaToolkits,
  toolkitForDevaTool,
} from "@deva/shared/environmentTemplates";

import packageJson from "../../package.json" with { type: "json" };
import * as PendingUploadOwners from "../assets/PendingUploadOwners.ts";
import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import { kiokuInstanceSignals } from "../memory/kiokuInstanceSignals.ts";
import * as MilestoneEvents from "../milestones/MilestoneEvents.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadConstitutionService from "../orchestration-v2/ThreadConstitutionService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as PullRequestWatchService from "../pullRequest/PullRequestWatchService.ts";
import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import * as McpClientInput from "./McpClientInput.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import * as McpWebhookTransport from "./McpWebhookTransport.ts";
import { applyRoleEagerToolMeta, isRoleEagerTool } from "./roleEagerToolListing.ts";
import * as HostProcess from "@deva/shared/HostProcess";
import { HTML_RENDER_TOOL_NAME } from "@deva/shared/htmlRender";
import {
  compactT3McpToolOutput,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  MAX_TOOL_OUTPUT_IMAGES,
} from "@deva/shared/toolOutput";
import { resolveT3McpToolId, type T3McpToolId } from "@deva/shared/t3McpToolPresentation";
import * as McpProviderSessions from "@deva/provider-core/server/McpProviderSessions";
import {
  CODEX_DIRECT_ONLY_T3_TOOL_SET,
  MCP_DIRECT_TOOLS_HEADER,
  MCP_TOOL_EXPOSURE_HEADER,
  type McpProviderSessionTools,
  parseMcpToolExposureMode,
} from "@deva/provider-core/server/mcpSession";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import * as EnvironmentHandlers from "./toolkits/environment/handlers.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import * as ThemeHandlers from "./toolkits/theme/handlers.ts";
import { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import * as HomeWidgetHandlers from "./toolkits/homeWidgets/handlers.ts";
import { CoordinatorQueuesToolkit } from "./toolkits/coordinatorQueues/tools.ts";
import * as CoordinatorQueuesHandlers from "./toolkits/coordinatorQueues/handlers.ts";
import { HandheldCompactionToolkit } from "./toolkits/handheldCompaction/tools.ts";
import * as HandheldCompactionHandlers from "./toolkits/handheldCompaction/handlers.ts";
import * as HandheldCompactionMcpService from "./HandheldCompactionMcpService.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import * as AttachmentHandlers from "./toolkits/attachment/handlers.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { WorkflowToolkit } from "./toolkits/workflow/tools.ts";
import * as WorkflowHandlers from "./toolkits/workflow/handlers.ts";
import * as ThreadHandlers from "./toolkits/thread/handlers.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import * as WorktreeHandlers from "./toolkits/worktree/handlers.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";
import * as PullRequestsHandlers from "./toolkits/pullRequests/handlers.ts";
import * as ToolSearchHandlers from "./toolkits/toolSearch/handlers.ts";
import { ToolSearchToolkit } from "./toolkits/toolSearch/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import * as IssuesHandlers from "./toolkits/issues/handlers.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import * as HtmlHandlers from "./toolkits/html/handlers.ts";
import { ExternalImportToolkit } from "./toolkits/externalImport/tools.ts";
import * as ExternalImportHandlers from "./toolkits/externalImport/handlers.ts";
import { MessageToolkit } from "./toolkits/message/tools.ts";
import * as MessageHandlers from "./toolkits/message/handlers.ts";
import { SkillsToolkit } from "./toolkits/skills/tools.ts";
import * as SkillsHandlers from "./toolkits/skills/handlers.ts";
import * as SkillsResources from "./toolkits/skills/resources.ts";
import { MemoryToolkit } from "./toolkits/memory/tools.ts";
import * as MemoryHandlers from "./toolkits/memory/handlers.ts";
import { RoutingToolkit } from "./toolkits/routing/tools.ts";
import * as RoutingHandlers from "./toolkits/routing/handlers.ts";
import { HierarchyToolkit } from "./toolkits/hierarchy/tools.ts";
import * as HierarchyHandlers from "./toolkits/hierarchy/handlers.ts";
import { EventToolkit } from "./toolkits/events/tools.ts";
import * as EventHandlers from "./toolkits/events/handlers.ts";
import { HtmlPreviewTool, HtmlPreviewToolkit, HtmlRenderToolkit } from "./toolkits/html/tools.ts";
import { MCP_HTTP_PATH } from "../httpCors.ts";
import { requestUrl } from "../requestUrl.ts";
import { routineSpan } from "@deva/shared/observability";

const mcpResourceMetadataUrl = (request: HttpServerRequest.HttpServerRequest) =>
  requestUrl(request).pipe(
    Option.map((url) => `${url.origin}/.well-known/oauth-protected-resource/mcp`),
  );

/** Launched agents cannot open OAuth browsers; OAuth would mint credentials outliving their session. */
const unauthorized = (input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly presentedToken: boolean;
  readonly offerOAuth: boolean;
}) => {
  const metadataUrl = input.offerOAuth
    ? Option.getOrUndefined(mcpResourceMetadataUrl(input.request))
    : undefined;
  const challenge = [
    "Bearer",
    [
      ...(metadataUrl === undefined ? [] : [`resource_metadata="${metadataUrl}"`]),
      ...(input.presentedToken ? ['error="invalid_token"'] : []),
    ].join(", "),
  ]
    .filter((part) => part.length > 0)
    .join(" ");
  return HttpServerResponse.jsonUnsafe(
    {
      error: "invalid_mcp_credential",
      message: "A valid Deva Code MCP credential is required.",
    },
    {
      status: 401,
      headers: {
        "cache-control": "no-store",
        "www-authenticate": challenge,
      },
    },
  );
};

export class McpClientAuthenticator extends Context.Service<
  McpClientAuthenticator,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<McpInvocationContext.McpInvocationScope | undefined>;
  }
>()("deva/mcp/McpHttpServer/McpClientAuthenticator") {}

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

// The first protocol is the fallback for clients that offer an unknown version.
const mcpProtocols = [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28] as const;

/**
 * Effect answers 400 to a notification a sessionless protocol does not define, because it requires
 * `_meta` before it checks the method. The Go MCP SDK still sends `notifications/roots/list_changed`
 * there and closes its connection on that 400. Remove once Effect ignores undefined notifications.
 */
const isUndefinedNotification = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const method = request.headers["mcp-method"];
  const protocol = mcpProtocols.find(
    (candidate) => candidate.protocolVersion === request.headers["mcp-protocol-version"],
  );
  if (
    request.method !== "POST" ||
    protocol?.runtime._tag !== "Stateless" ||
    !method?.startsWith("notifications/") ||
    protocol.clientRpcs.requests.has(method)
  ) {
    return false;
  }
  const message = yield* Effect.orElseSucceed(request.json, () => undefined);
  return (
    Predicate.isReadonlyObject(message) &&
    message.jsonrpc === "2.0" &&
    message.method === method &&
    !Predicate.hasProperty(message, "id")
  );
});

/** A 2026-07-28 request names its method in a header. An older one names it in its cached body. */
const isToolsListRequest = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  if (request.method !== "POST") return false;
  const method = request.headers["mcp-method"];
  if (method !== undefined) return method === "tools/list";
  const message = yield* Effect.orElseSucceed(request.json, () => undefined);
  return Predicate.isReadonlyObject(message) && message.method === "tools/list";
});

const isInputRequired = Schema.is(McpSchema.InputRequired);

// Session tokens are `<payload>.<signature>`; registry tokens are a bare base64url secret.
const looksLikeProviderToken = (token: string) => token.length > 0 && !token.includes(".");

const decodeModeLimit = Schema.decodeUnknownOption(
  Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
);
const parseModeLimit = (value: string) => {
  const [runtimeMode, interactionMode, ...rest] = value.trim().split("/");
  return rest.length === 0 ? decodeModeLimit({ runtimeMode, interactionMode }) : Option.none();
};

const invalidModeLimit = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mode_limit",
    message: "Deva-Mode-Limit must be <runtimeMode>/<interactionMode>, e.g. auto/default.",
  },
  { status: 400, headers: { "cache-control": "no-store" } },
);

/** Applies a client's requested mode limit; undefined when the header is malformed. */
const withModeLimit = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope | undefined => {
  const header =
    request.headers[McpInvocationContext.MODE_LIMIT_HEADER] ??
    request.headers[McpInvocationContext.LEGACY_MODE_LIMIT_HEADER];
  if (header === undefined || invocation.client === undefined) return invocation;
  const limit = parseModeLimit(header);
  return Option.isNone(limit)
    ? undefined
    : { ...invocation, client: { ...invocation.client, narrowedTo: limit.value } };
};

/** Opt-in tool group names. They only widen discovery: each tool still checks its caller. */
const parseToolGroups = (header: string | undefined): ReadonlySet<string> | undefined => {
  const groups = (header ?? "")
    .split(",")
    .map((group) => group.trim().toLowerCase())
    .filter((group) => group.length > 0);
  return groups.length === 0 ? undefined : new Set(groups);
};

/** Adds the groups the thread's environment template opts in to, so no request header is needed. */
const withTemplateToolGroups = (
  headerGroups: ReadonlySet<string> | undefined,
  sessionTools: McpProviderSessionTools | undefined,
): ReadonlySet<string> | undefined =>
  sessionTools?.extendedTools === true
    ? new Set([...(headerGroups ?? []), McpInvocationContext.EXTENDED_TOOL_GROUP])
    : headerGroups;

const decodeSenderThread = Schema.decodeUnknownOption(OrchestrationV2LinkedSender);

/** Records the thread a linked environment calls for; a malformed header only loses the name. */
const withSenderThread = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.SENDER_THREAD_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  const [environmentId, threadId, title, ...rest] = header.trim().split("/");
  if (environmentId === undefined || threadId === undefined || title === undefined)
    return invocation;
  if (rest.length > 0) return invocation;
  let decoded: Option.Option<OrchestrationV2LinkedSender>;
  try {
    decoded = decodeSenderThread({
      environmentId: decodeURIComponent(environmentId),
      threadId: decodeURIComponent(threadId),
      title: decodeURIComponent(title),
    });
  } catch {
    return invocation;
  }
  return Option.isNone(decoded)
    ? invocation
    : { ...invocation, client: { ...invocation.client, senderThread: decoded.value } };
};

/** Same bound as a client name at registration (`McpOAuth`). */
const LINK_LABEL_MAX_LENGTH = 100;

/** Names a linked environment as it is called now; a malformed header keeps the paired name. */
const withLinkLabel = (
  invocation: McpInvocationContext.McpInvocationScope,
  request: HttpServerRequest.HttpServerRequest,
): McpInvocationContext.McpInvocationScope => {
  const header = request.headers[McpInvocationContext.LINK_LABEL_HEADER];
  if (header === undefined || invocation.client?.linked !== true) return invocation;
  let label: string;
  try {
    label = Array.from(decodeURIComponent(header).trim()).slice(0, LINK_LABEL_MAX_LENGTH).join("");
  } catch {
    return invocation;
  }
  return label.length === 0
    ? invocation
    : { ...invocation, client: { ...invocation.client, label } };
};

const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const clients = yield* Effect.serviceOption(McpClientAuthenticator);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const runtimeModeCeiling = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
  const linksDisabled = managedCapabilityDenial(serverSettings.managedPolicy, "linkedEnvironments");
  // A managed policy turns links off here: they wait until it no longer does.
  const linkedEnvironmentsOff = HttpServerResponse.jsonUnsafe(
    { error: "linked_environments_off", message: linksDisabled },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
  const settingsFlags = serverSettings.getSettings.pipe(
    Effect.map((settings) => ({
      workflows: settings.workflowsEnabled,
      threadGroups: settings.threadGroupsEnabled,
      kiokuMemoryEnabled: settings.kiokuMemoryEnabled,
      providerInstances: settings.providerInstances,
    })),
    Effect.orElseSucceed(
      (): {
        readonly workflows: boolean;
        readonly threadGroups: boolean;
        readonly kiokuMemoryEnabled: boolean;
        readonly providerInstances: ProviderInstanceConfigMap;
      } => ({
        workflows: false,
        threadGroups: false,
        kiokuMemoryEnabled: false,
        providerInstances: {},
      }),
    ),
  );
  const hostEnvironment = yield* HostProcess.Environment;
  const projectStore = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  const mcpSessions = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
  // Auth runs once per request, so a response that streams on ends when the outside client's
  // session is revoked or expires. `events/stream` ends itself first with
  // `notifications/events/terminated`, which cutting the body here would lose.
  const endWithSession = (
    response: HttpServerResponse.HttpServerResponse,
    request: HttpServerRequest.HttpServerRequest,
    client: McpInvocationContext.McpClientCaller | undefined,
  ) => {
    const body = response.body;
    if (client === undefined || Option.isNone(sessions) || body._tag !== "Stream") return response;
    if (request.headers["mcp-method"] === "events/stream") return response;
    const invalidated = sessions.value
      .awaitInvalidation(AuthSessionId.make(client.sessionId))
      .pipe(Effect.ignore);
    return HttpServerResponse.setBody(
      response,
      HttpBody.stream(
        Stream.interruptWhen(body.stream, invalidated),
        body.contentType,
        body.contentLength,
      ),
    );
  };
  const constitutions = yield* Effect.serviceOption(
    ThreadConstitutionService.ThreadConstitutionService,
  );
  // The toolkits a thread's stored role lists up front. It is read fresh for each tool list, so a
  // client that lists once at session start sees the role as it is then.
  const roleEagerToolkitsOf = (threadId: ThreadId): Effect.Effect<ReadonlySet<DevaToolkitId>> =>
    Option.isNone(constitutions)
      ? Effect.succeed(new Set())
      : constitutions.value.get(threadId).pipe(
          Effect.map((constitution) => new Set(roleEagerDevaToolkits(constitution.threadRole))),
          // The deferred list is the safe default: a failed read costs a search, not a call.
          Effect.catch((error) =>
            Effect.logWarning("McpHttpServer.roleEagerToolkits unavailable", {
              errorTag: error._tag,
            }).pipe(Effect.as(new Set<DevaToolkitId>())),
          ),
        );
  // The checkout a thread works in, for Kioku scope. A worktree attach shows within seconds.
  const checkoutOfThread = yield* Cache.make({
    capacity: 1_000,
    timeToLive: Duration.seconds(15),
    lookup: (threadId: ThreadId): Effect.Effect<string | null> =>
      Option.isNone(projections)
        ? Effect.succeed(null)
        : projections.value.getThreadShell(threadId).pipe(
            Effect.flatMap((thread) => {
              if (thread === null) return Effect.succeed(null);
              if (thread.worktreePath !== null) return Effect.succeed(thread.worktreePath);
              return Option.isNone(projectStore)
                ? Effect.succeed(null)
                : projectStore.value.get(thread.projectId).pipe(
                    Effect.map(
                      Option.match({
                        onNone: () => null,
                        onSome: (project) => project.workspaceRoot,
                      }),
                    ),
                  );
            }),
            Effect.orElseSucceed(() => null),
          ),
  });
  const authenticateRequest = Effect.fn("McpHttpServer.authenticateRequest")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = request.headers.authorization;
    const token = parseBearerToken(request) ?? "";
    const invocation =
      (yield* registry.resolve(token)) ??
      (Option.isSome(clients) && token.length > 0
        ? yield* clients.value.authenticate(request)
        : undefined);
    if (
      invocation?.thread &&
      (Option.isNone(projections) ||
        !(yield* Effect.isSuccess(projections.value.botAuthority.genericTools(invocation.thread))))
    ) {
      return unauthorized({ request, presentedToken: true, offerOAuth: false });
    }
    if (!invocation) {
      yield* Effect.logWarning("rejected MCP request with an unusable credential", {
        reason:
          authorization === undefined
            ? "missing_authorization_header"
            : authorization.split(" ", 1)[0]?.toLowerCase() !== "bearer"
              ? "unsupported_scheme"
              : token.length === 0
                ? "missing_bearer_token"
                : "unknown_or_expired_token",
      });
      return unauthorized({
        request,
        presentedToken: token.length > 0,
        offerOAuth: Option.isSome(clients) && !looksLikeProviderToken(token),
      });
    }
    const asked = withModeLimit(
      withLinkLabel(withSenderThread(invocation, request), request),
      request,
    );
    if (asked === undefined) return invalidModeLimit;
    const limited = McpInvocationContext.withRuntimeModeCeiling(asked, runtimeModeCeiling);
    const { workflows, threadGroups, kiokuMemoryEnabled, providerInstances } = yield* settingsFlags;
    if (limited.client?.linked === true && linksDisabled !== undefined) {
      return linkedEnvironmentsOff;
    }
    const origin = Option.getOrUndefined(Option.map(requestUrl(request), (url) => url.origin));
    const toolExposure = parseMcpToolExposureMode(request.headers[MCP_TOOL_EXPOSURE_HEADER]);
    // A caller outside a thread has no checkout and no provider instance, so it gets no session.
    const kiokuSession: McpInvocationContext.McpKiokuSession | undefined =
      kiokuMemoryEnabled && limited.thread !== undefined
        ? {
            cwd: yield* Cache.get(checkoutOfThread, limited.thread.threadId),
            ...kiokuInstanceSignals(
              limited.thread.providerInstanceId,
              providerInstances?.[limited.thread.providerInstanceId],
              hostEnvironment,
            ),
          }
        : undefined;
    const sessionTools =
      limited.thread === undefined || Option.isNone(mcpSessions)
        ? undefined
        : (yield* mcpSessions.value.read(limited.thread.threadId))?.tools;
    const toolGroups = withTemplateToolGroups(
      parseToolGroups(request.headers[McpInvocationContext.TOOL_GROUPS_HEADER]),
      sessionTools,
    );
    // Only a tool list reads the role: visibility and the reply's `_meta` are its only users.
    const roleEagerToolkits =
      limited.thread === undefined || !(yield* isToolsListRequest(request))
        ? undefined
        : yield* roleEagerToolkitsOf(limited.thread.threadId);
    return {
      ...limited,
      questionCursor:
        limited.client?.linked === true
          ? request.headers[McpInvocationContext.QUESTION_CURSOR_HEADER]
          : undefined,
      linkedEnvironments: linksDisabled === undefined,
      workflows,
      threadGroups,
      kiokuMemoryEnabled,
      ...(kiokuSession === undefined ? {} : { kiokuSession }),
      origin,
      ...(toolExposure === undefined ? {} : { toolExposure }),
      ...(sessionTools?.templateId === undefined ? {} : { templateId: sessionTools.templateId }),
      ...(sessionTools?.toolkitVisibility === undefined
        ? {}
        : { toolkitVisibility: sessionTools.toolkitVisibility }),
      ...(toolGroups === undefined ? {} : { toolGroups }),
      ...(roleEagerToolkits === undefined || roleEagerToolkits.size === 0
        ? {}
        : { roleEagerToolkits }),
    };
  });
  // Untraced: a span here would wrap the tool call; the HTTP server span already covers it.
  return Effect.fnUntraced(function* (httpEffect) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // The transport allows no browser Origin; refuse it before credentials, as the MCP spec requires.
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const admitted = yield* authenticateRequest(request);
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    if (yield* isUndefinedNotification(request)) return HttpServerResponse.empty({ status: 202 });
    const linkExpiresAt = admitted.client?.linkExpiresAt;
    return yield* httpEffect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, admitted),
      Effect.map(normalizeMcpHttpResponse),
      Effect.map((response) => applyRoleEagerToolMeta(response, admitted.roleEagerToolkits)),
      Effect.map((response) => endWithSession(response, request, admitted.client)),
      Effect.map((response) =>
        linkExpiresAt === undefined
          ? response
          : HttpServerResponse.setHeader(
              response,
              McpInvocationContext.LINK_EXPIRES_AT_HEADER,
              DateTime.formatIso(linkExpiresAt),
            ),
      ),
    );
  }) satisfies McpAuthMiddleware;
}).pipe(Effect.withSpan("McpHttpServer.makeAuthMiddleware"));

const layerMcpAuthMiddleware = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

/** Claude Code spills oversized results to files; bound tool result serialization. */
const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const cutText = (text: string, max: number) => {
  if (text.length <= max) return text;
  // Half an emoji serializes to a lone surrogate escape, which provider JSON parsers reject.
  const last = text.charCodeAt(max - 1);
  return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)}…`;
};

const MAX_NAMED_ARGUMENTS = 5;
const MAX_ARGUMENT_NAME_CHARS = 64;

/**
 * Rejects top-level arguments the advertised schema does not list, naming them. Nested objects stay lenient:
 * the advertised schema merges tagged unions, so strict decoding would reject keys agents were shown.
 */
const advertisedArgumentsOnly = (tool: Tool.Any) => {
  const { properties } = advertisedJsonSchema(tool);
  const accepted = new Set(Predicate.isObject(properties) ? Object.keys(properties) : []);
  const acceptedText = [...accepted].join(", ") || "none";
  return Schema.Record(Schema.String, Schema.Unknown).check(
    Schema.makeFilter((input) => {
      const unknown = Object.keys(input).filter((key) => !accepted.has(key));
      if (unknown.length === 0) return undefined;
      const named = unknown
        .slice(0, MAX_NAMED_ARGUMENTS)
        // The error reaches logs and traces, so it must not repeat a credential.
        .map((key) =>
          findCredentialKinds(key).length > 0
            ? "(a live credential)"
            : JSON.stringify(cutText(key, MAX_ARGUMENT_NAME_CHARS)),
        );
      const more =
        unknown.length > named.length ? ` and ${unknown.length - named.length} more` : "";
      return `Unknown argument${unknown.length === 1 ? "" : "s"} ${named.join(", ")}${more}. Accepted arguments: ${acceptedText}.`;
    }),
  );
};

/** Decode with the advertised JSON codec, which permits null for optional fields that the raw schema rejects. */
const decodeAsAdvertised = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
): Toolkit.Toolkit<Tools> =>
  Toolkit.make(
    ...Object.values(toolkit.tools).map((tool) =>
      tool.setParameters(
        advertisedArgumentsOnly(tool).pipe(
          Schema.decodeTo(Schema.toCodecJson(tool.parametersSchema)),
        ),
      ),
    ),
  ) as unknown as Toolkit.Toolkit<Tools>;

interface ImageToolResult {
  readonly screenshot: {
    readonly mimeType: "image/png";
    readonly data: string;
    readonly width: number;
    readonly height: number;
  };
  readonly [key: string]: unknown;
}

/** Expose only undescribed failures' tags; remote messages may contain renderer or device output. */
const imageToolFailure =
  <E>(toolName: string, operation: string, failureText: string | ((error: E) => string)) =>
  (cause: Cause.Cause<E>) => {
    if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
      return Effect.failCause(cause).pipe(Effect.orDie);
    }
    const failures = cause.reasons.filter(Cause.isFailReason);
    const firstFailure = failures[0]?.error;
    const errorTag =
      typeof firstFailure === "object" &&
      firstFailure !== null &&
      "_tag" in firstFailure &&
      typeof firstFailure._tag === "string"
        ? firstFailure._tag
        : `${toolName}Error`;
    const message =
      typeof failureText === "string" || failures[0] === undefined
        ? undefined
        : failureText(failures[0].error);
    const result = new McpSchema.CallToolResult({
      isError: true,
      structuredContent: {
        error: {
          _tag: errorTag,
          operation,
          failureCount: failures.length,
          ...(message === undefined ? {} : { message }),
        },
      },
      // Some clients show only the text content and others only structuredContent, so both carry it.
      content: [
        {
          type: "text",
          text: typeof failureText === "string" ? failureText : (message ?? `${toolName} failed.`),
        },
      ],
    });
    return Effect.logWarning(`${toolName} failed`, {
      operation,
      errorTag,
      failureCount: failures.length,
    }).pipe(Effect.as(result));
  };

/**
 * `McpServer.toolkit` serializes every result as JSON text, which is the wrong
 * shape for a screenshot: the model needs image content.
 */
const registerImageTool = Effect.fn("McpHttpServer.registerImageTool")(function* <
  T extends Tool.Any,
  E,
  R,
>(
  tool: T,
  handle: (payload: Schema.Json) => Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  provide: (
    effect: Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  ) => Effect.Effect<
    { readonly encodedResult: unknown },
    E,
    McpInvocationContext.McpInvocationContext
  >,
  operation: string,
  failureText: string | ((error: E) => string),
) {
  const server = yield* McpServer.McpServer;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return provide(handle(payload)).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.matchCauseEffect({
            onFailure: imageToolFailure(tool.name, operation, failureText),
            onSuccess: ({ encodedResult }) => {
              const { screenshot, ...rest } = encodedResult as ImageToolResult;
              const metadata = {
                ...rest,
                screenshot: {
                  mimeType: screenshot.mimeType,
                  width: screenshot.width,
                  height: screenshot.height,
                },
              };
              return Effect.succeed(
                new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: metadata,
                  content: [
                    { type: "text", text: JSON.stringify(metadata) },
                    {
                      type: "image" as const,
                      data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
                      mimeType: screenshot.mimeType,
                    },
                  ],
                }),
              );
            },
          }),
        );
      }),
  });
});

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);

const registerHtmlPreview = Effect.fn("McpHttpServer.registerHtmlPreview")(function* () {
  const htmlRender = yield* HtmlRender.HtmlRender;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const built = yield* decodeAsAdvertised(HtmlPreviewToolkit);
  yield* registerImageTool(
    HtmlPreviewTool,
    (payload) =>
      built
        .handle("html_preview", payload)
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) =>
      effect.pipe(
        Effect.provideService(HtmlRender.HtmlRender, htmlRender),
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
      ),
    "preview",

    (error) =>
      isOrchestratorMcpFailure(error) || AiError.isAiError(error)
        ? error.message
        : "HTML preview failed.",
  );
});

const SCREENSHOT_TOOLS: ReadonlySet<string> = new Set(["html_preview"]);

/** A screenshot tool's images and details, in the shape an MCP result takes on a tool item. */
const isCallToolResult = Schema.is(McpSchema.CallToolResult);

function screenshotToolOutput(result: unknown): Record<string, unknown> | undefined {
  if (!isCallToolResult(result) || result.isError === true) return undefined;
  const images = result.content.flatMap((block) => {
    if (block.type !== "image") return [];
    const data = Buffer.from(block.data).toString("base64");
    return data.length <= MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH
      ? [{ type: "image", mimeType: block.mimeType, data }]
      : [];
  });
  const details = Predicate.isObject(result.structuredContent)
    ? (result.structuredContent as Record<string, unknown>)
    : undefined;
  if (images.length === 0) return details;
  return {
    content: images.slice(0, MAX_TOOL_OUTPUT_IMAGES),
    ...(details === undefined ? {} : { structuredContent: details }),
  };
}

/**
 * ACP runtimes and Code Mode wrappers can drop or replace structured MCP tool results on
 * completion. Recording each thread-scoped call's compact result before returning lets adapters
 * recover sent messages, IDs, counts, and error flags without depending on output passthrough.
 */
const withToolResultCapture = Effect.fn("McpHttpServer.withToolResultCapture")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const mcpSessions = yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions);
  if (Option.isNone(mcpSessions)) {
    return yield* registration;
  }
  const capturingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const toolName = options.tool.name;
      // html_render tracks its own path/hash recovery with publish cleanup in HtmlRender.
      if (toolName === HTML_RENDER_TOOL_NAME) {
        return server.addTool(options);
      }
      return server.addTool({
        ...options,
        // Untraced: withToolSpans already opens a span per tool call.
        handle: Effect.fnUntraced(function* (payload) {
          const scopeOption = yield* Effect.serviceOption(
            McpInvocationContext.McpInvocationContext,
          );
          const thread = Option.getOrUndefined(scopeOption)?.thread;
          const epoch =
            thread === undefined
              ? undefined
              : yield* mcpSessions.value.toolResultEpoch(thread.threadId);
          return yield* options.handle(payload).pipe(
            Effect.onExit(
              Effect.fnUntraced(function* (exit) {
                if (thread === undefined) return;
                if (exit._tag === "Success" && isInputRequired(exit.value)) {
                  return;
                }
                if (exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)) {
                  return;
                }
                const screenshot =
                  exit._tag === "Success" &&
                  SCREENSHOT_TOOLS.has(resolveT3McpToolId(toolName) ?? toolName) &&
                  (yield* mcpSessions.value.areToolResultImagesRecovered(thread.providerInstanceId))
                    ? screenshotToolOutput(exit.value)
                    : undefined;
                const output =
                  exit._tag === "Success"
                    ? (screenshot ?? compactT3McpToolOutput(toolName, exit.value))
                    : { isError: true };
                if (output === undefined) return;
                yield* mcpSessions.value.recordToolResult(
                  thread.threadId,
                  toolName,
                  payload,
                  output,
                  { providerSessionId: thread.providerSessionId, epoch },
                );
              }),
            ),
          );
        }),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, capturingServer));
});

const hiddenToolkitDenial = (
  toolName: string,
  toolkit: DevaToolkitId,
  templateId: EnvironmentTemplateId | undefined,
): McpSchema.CallToolResult => {
  const error = {
    _tag: "OrchestratorMcpFailure" as const,
    code: "capability_denied" as const,
    message:
      templateId === undefined
        ? `Tool '${toolName}' belongs to Deva toolkit '${toolkit}', which is hidden in this session's environment template.`
        : `Tool '${toolName}' belongs to Deva toolkit '${toolkit}', which is hidden in environment template '${templateId}'.`,
  };
  return new McpSchema.CallToolResult({
    isError: true,
    structuredContent: error,
    content: [{ type: "text", text: JSON.stringify(error) }],
  });
};

/** Blocks direct `tools/call` invocations for toolkits marked `"hidden"` by the session's template. */
const withToolkitVisibilityGuard = Effect.fn("McpHttpServer.withToolkitVisibilityGuard")(function* <
  A,
  E,
  R,
>(registration: Effect.Effect<A, E, R>) {
  const server = yield* McpServer.McpServer;
  const guardedServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const toolName = options.tool.name;
      const toolkit = toolkitForDevaTool(toolName);
      if (toolkit === undefined) {
        return server.addTool(options);
      }
      return server.addTool({
        ...options,
        // Untraced: withToolSpans already opens a span per tool call.
        handle: Effect.fnUntraced(function* (payload) {
          const scope = Option.getOrUndefined(
            yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
          );
          if (scope?.toolkitVisibility?.[toolkit] === "hidden") {
            return hiddenToolkitDenial(toolName, toolkit, scope.templateId);
          }
          return yield* options.handle(payload);
        }),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, guardedServer));
});

/** Each tool call gets a span named for its tool; arguments stay out, as they carry prompts and IDs. */
const withToolSpans = Effect.fn("McpHttpServer.withToolSpans")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const tracingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const name = options.tool.name;
      return server.addTool({
        ...options,
        // Never the current span: Toolkit.handle annotates that one with the raw arguments.
        handle: (payload) =>
          Effect.useSpan(
            `mcp.tool.${name}`,
            {
              attributes: {
                "rpc.system": "mcp",
                "rpc.method": "tools/call",
                "mcp.tool.name": name,
              },
            },
            () => options.handle(payload),
          ),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, tracingServer));
});

/**
 * A toolkit handler returns its tool's result type, so it cannot answer with a request for the
 * client's input. It leaves one in `McpClientInput` and ends, and that request is the answer.
 */
const withClientInput = Effect.fn("McpHttpServer.withClientInput")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const sessions = Option.getOrUndefined(
    yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions),
  );
  const askingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      return server.addTool({
        ...options,
        handle: Effect.fnUntraced(function* (payload) {
          const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
          const exit = yield* options
            .handle(payload)
            .pipe(
              Effect.provideService(McpClientInput.McpClientInput, { request, sessions }),
              Effect.exit,
            );
          return (yield* Ref.get(request)) ?? (yield* exit);
        }),
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, askingServer));
});

/** `McpServer.registerToolkit` advertises the full codec schema; agents get the compact one. */
const withAdvertisedSchemas = Effect.fn("McpHttpServer.withAdvertisedSchemas")(function* <
  Tools extends Record<string, Tool.Any>,
  A,
  E,
  R,
>(toolkit: Toolkit.Toolkit<Tools>, registration: Effect.Effect<A, E, R>) {
  const server = yield* McpServer.McpServer;
  const tools: Record<string, Tool.Any> = toolkit.tools;
  const advertisingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool", { attributes: routineSpan })(function (options) {
      const tool = tools[options.tool.name];
      return server.addTool(
        tool === undefined
          ? options
          : {
              ...options,
              tool: new McpSchema.Tool({
                ...options.tool,
                inputSchema: advertisedJsonSchema(tool),
              }),
            },
      );
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, advertisingServer));
});

/** Hands each call the services its registration was built with; the request's own still win. */
const provideRegistrationServices = <Services>() =>
  McpServer.middleware<{ provides: Services }>()(
    Effect.map(
      Effect.context<Services>(),
      (services) => (effect) =>
        Effect.updateContext(effect, (request: Context.Context<never>) =>
          Context.merge(services, request),
        ),
    ),
  );

/**
 * Tools declare their handler services as request-level dependencies. Those
 * built with the server are provided here; `McpInvocationContext` is left to
 * the transport, whose auth middleware resolves it per request.
 */
export const toolkitRegistration = <Tools extends Record<string, Tool.Any>, EX, RX>(
  toolkit: Toolkit.Toolkit<Tools>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) =>
  Layer.effectDiscard(
    withToolResultCapture(
      withToolSpans(
        withToolkitVisibilityGuard(
          withClientInput(
            withAdvertisedSchemas(toolkit, McpServer.registerToolkit(decodeAsAdvertised(toolkit))),
          ),
        ),
      ),
    ),
  ).pipe(
    Layer.provide(
      provideRegistrationServices<
        Exclude<Tool.Requirements<Tools[keyof Tools]>, McpInvocationContext.McpInvocationContext>
      >().layer,
    ),
    Layer.provide(McpServer.McpServer.layer),
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );

/** A served tool without work-log copy in `T3_MCP_TOOLS` fails to compile here. */
type RequirePresentation<Tools> = [Exclude<keyof Tools & string, T3McpToolId>] extends [never]
  ? unknown
  : { readonly missingT3McpToolPresentation: Exclude<keyof Tools & string, T3McpToolId> };

/** Registers one of T3's own toolkits. */
const servedToolkitRegistration = <Tools extends Record<string, Tool.Any>, EX, RX>(
  toolkit: Toolkit.Toolkit<Tools>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX> & RequirePresentation<Tools>,
) => toolkitRegistration(toolkit, handlers);

const imageToolRegistration = <Tools extends Record<string, Tool.Any>, A, E, R, EX, RX>(
  register: Effect.Effect<A, E, R>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX> & RequirePresentation<Tools>,
) =>
  Layer.effectDiscard(
    withToolResultCapture(withToolSpans(withToolkitVisibilityGuard(register))),
  ).pipe(Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)));

export const layerHtmlPreview = imageToolRegistration(
  registerHtmlPreview(),
  HtmlHandlers.layerPreview,
);

export const layerHtmlToolkit = Layer.mergeAll(
  servedToolkitRegistration(HtmlRenderToolkit, HtmlHandlers.layerRender),
  layerHtmlPreview,
).pipe(Layer.provide(HtmlRender.layer));

export const layerOrchestratorToolkit = servedToolkitRegistration(
  OrchestratorToolkit,
  OrchestratorHandlers.layer,
).pipe(Layer.provide(OrchestratorMcpService.layer));

export const layerThreadToolkit = servedToolkitRegistration(
  ThreadToolkit,
  ThreadHandlers.layer,
).pipe(Layer.provide(ThreadMetadataMcpService.layer));
const layerWorkflowToolkit = servedToolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer);

export const layerMessageToolkit = servedToolkitRegistration(MessageToolkit, MessageHandlers.layer);

export const layerSkillsToolkit = servedToolkitRegistration(SkillsToolkit, SkillsHandlers.layer);

export const layerSkillsResources = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const { skills, readDocument, readCompanionFile } =
      yield* SkillsResources.makeSkillResourceHandlers();

    yield* server.addResourceTemplate({
      template: {
        uriTemplate: "skill://{id}/SKILL.md",
        name: "skill-document",
        description: "Primary SKILL.md document for a skill.",
        mimeType: "text/markdown",
      },
      annotations: Context.empty(),
      routerPath: "skill::/:0/SKILL.md",
      completions: {},
      handle: (uri) => readDocument(uri),
    });

    yield* server.addResourceTemplate({
      template: {
        uriTemplate: "skill://{id}/{+relpath}",
        name: "skill-companion-file",
        description: "Companion file inside a skill directory.",
      },
      annotations: Context.empty(),
      routerPath: "skill::/:0/*",
      completions: {},
      handle: (uri) => readCompanionFile(uri),
    });

    const skillChanges = yield* skills.subscribeChanges;
    yield* skillChanges.pipe(
      Stream.runForEach(() =>
        server.notifications["notifications/resources/list_changed"]({}).pipe(Effect.ignore),
      ),
      Effect.forkScoped,
    );
  }),
);
export const layerMemoryToolkit = servedToolkitRegistration(MemoryToolkit, MemoryHandlers.layer);
const layerRoutingToolkit = servedToolkitRegistration(RoutingToolkit, RoutingHandlers.layer);
const layerEventToolkit = servedToolkitRegistration(EventToolkit, EventHandlers.layer);

const layerWorktreeToolkitRegistration = servedToolkitRegistration(
  WorktreeToolkit,
  WorktreeHandlers.layer,
).pipe(Layer.provide(WorktreeMcpService.layer));

const layerEnvironmentToolkit = servedToolkitRegistration(
  EnvironmentToolkit,
  EnvironmentHandlers.layer,
).pipe(Layer.provide(ThreadCommandExecutor.layer));

const layerThemeToolkit = servedToolkitRegistration(ThemeToolkit, ThemeHandlers.layer).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
);

// Only the unreleased Nitro app can place these widgets, so agents see the tools behind a flag.
const layerHomeWidgetToolkit = Layer.unwrap(
  Effect.map(Effect.serviceOption(FeatureFlags.FeatureFlags), (flags) =>
    Option.exists(flags, ({ homeWidgets }) => homeWidgets)
      ? servedToolkitRegistration(HomeWidgetToolkit, HomeWidgetHandlers.layer)
      : Layer.empty,
  ),
);

export const layerProjectRegistration = servedToolkitRegistration(
  ProjectToolkit,
  ProjectHandlers.layer,
).pipe(Layer.provide(OrchestratorMcpService.layer));

export const layerAttachmentToolkit = servedToolkitRegistration(
  AttachmentToolkit,
  AttachmentHandlers.layer,
).pipe(Layer.provide(PendingUploadOwners.layer));

export const layerPullRequestsToolkit = servedToolkitRegistration(
  PullRequestsToolkit,
  PullRequestsHandlers.layer,
).pipe(Layer.provide(PullRequestWatchService.layer));

const layerIssuesToolkit = servedToolkitRegistration(IssuesToolkit, IssuesHandlers.layer);

const layerExternalImportToolkit = servedToolkitRegistration(
  ExternalImportToolkit,
  ExternalImportHandlers.layer,
);

export const layerCoordinatorQueuesToolkit = servedToolkitRegistration(
  CoordinatorQueuesToolkit,
  CoordinatorQueuesHandlers.layer,
).pipe(Layer.provide(HtmlRender.layer));

const layerHandheldCompactionToolkit = servedToolkitRegistration(
  HandheldCompactionToolkit,
  HandheldCompactionHandlers.layer,
).pipe(Layer.provide(HandheldCompactionMcpService.layer));

/**
 * `McpServer` for in-process calls, which provide `McpInvocationContext`
 * around `callTool` as the auth middleware does for each /mcp request.
 */
export const layerInProcessMcpServer = McpServer.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(
  (effect) =>
    Effect.flatMap(
      Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      Option.match({
        onNone: () => Effect.die("Provide McpInvocationContext around the in-process MCP call."),
        onSome: (scope) =>
          Effect.provideService(effect, McpInvocationContext.McpInvocationContext, scope),
      }),
    ),
  { global: true },
).pipe(Layer.provideMerge(McpServer.McpServer.layer));

export const layerMcpTransport = <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
  McpServer.layerHttp({
    name: "Deva Code",
    version: packageJson.version,
    path: MCP_HTTP_PATH,
    protocols: mcpProtocols,
    allowSessionTermination: true,
    registrations,
  }).pipe(Layer.provide(layerMcpAuthMiddleware));

/** Every tool the T3 MCP server advertises. AgentContextBudget.test.ts measures this set. */
export const layerTools = Layer.mergeAll(
  layerOrchestratorToolkit,
  layerThreadToolkit,
  layerWorkflowToolkit,
  layerAttachmentToolkit,
  layerProjectRegistration,
  layerEnvironmentToolkit,
  layerThemeToolkit,
  layerHomeWidgetToolkit,
  layerHandheldCompactionToolkit,
  layerWorktreeToolkitRegistration,
  layerPullRequestsToolkit,
  layerIssuesToolkit,
  layerExternalImportToolkit,
  layerCoordinatorQueuesToolkit,
  layerHtmlToolkit,
  layerMessageToolkit,
  layerSkillsToolkit,
  layerMemoryToolkit,
  layerEventToolkit,
  layerRoutingToolkit,
  servedToolkitRegistration(HierarchyToolkit, HierarchyHandlers.layer),
);

const enabledWhenFallbackClient = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "deva-code", version: packageJson.version },
} as const;

const isToolRegistrationEnabled = (
  annotations: Context.Context<never>,
  initializePayload?: (typeof McpSchema.Initialize.payloadSchema)["Type"],
): boolean => {
  const enabledWhen = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
  if (enabledWhen === undefined) return true;
  if (initializePayload !== undefined) return enabledWhen(initializePayload);
  const fiber = Fiber.getCurrent();
  const client = fiber
    ? Context.getOrUndefined(fiber.context, McpSchema.McpServerClient)
    : undefined;
  return enabledWhen(client?.initializePayload ?? enabledWhenFallbackClient);
};

const layerToolExposure = Layer.effect(
  McpToolExposure.McpToolExposure,
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return McpToolExposure.make(
      () =>
        server.tools.map(({ tool, annotations }) => ({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema,
          isEnabled: () => isToolRegistrationEnabled(annotations),
        })),
      () => server.notifications["notifications/tools/list_changed"]({}),
    );
  }),
);

const isMcpInvalidParams = Schema.is(McpSchema.InvalidParams);
const isMcpInternalError = Schema.is(McpSchema.InternalError);

/**
 * agy requires a display-only `toolSummary` on every MCP call and models copy it into the
 * proxied arguments, where the target tool's strict argument check would reject the call.
 */
const withoutUndeclaredToolSummary = (
  args: Record<string, unknown>,
  inputSchema: unknown,
): Record<string, unknown> => {
  if (!("toolSummary" in args)) return args;
  const properties = Predicate.isObject(inputSchema)
    ? (inputSchema as { readonly properties?: unknown }).properties
    : undefined;
  if (Predicate.isObject(properties) && "toolSummary" in properties) return args;
  const { toolSummary: _toolSummary, ...rest } = args;
  return rest;
};

/**
 * Runs a deferred Deva MCP tool by name for ACP harnesses that freeze their tool list
 * per turn. Registered directly on `McpServer` so image results pass through intact.
 */
const registerToolCall = Effect.fn("McpHttpServer.registerToolCall")(function* () {
  const server = yield* McpServer.McpServer;
  const annotations = Context.make(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  );
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: McpToolExposure.TOOL_CALL,
      description:
        "Invoke any Deva Code MCP tool by exact name (find schemas with tool_search first).",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Exact Deva MCP tool name." },
          arguments: { type: "object", description: "Arguments object for that tool." },
        },
        required: ["name"],
      },
      annotations: {
        readOnlyHint: false,
        openWorldHint: false,
      },
    }),
    annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getOrUndefined(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        if (invocation?.thread === undefined) {
          return Effect.fail(
            new McpSchema.InvalidParams({
              message: "tool_call requires an active Deva thread session.",
            }),
          );
        }
        const record =
          typeof payload === "object" && payload !== null && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : undefined;
        const name = typeof record?.name === "string" ? record.name.trim() : "";
        if (name.length === 0) {
          return Effect.fail(new McpSchema.InvalidParams({ message: "name is required." }));
        }
        if (name === McpToolExposure.TOOL_CALL || name === McpToolExposure.TOOL_SEARCH) {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: `Cannot invoke '${name}' via tool_call.` }),
          );
        }
        const targetToolkit = toolkitForDevaTool(name);
        if (
          targetToolkit !== undefined &&
          invocation.toolkitVisibility?.[targetToolkit] === "hidden"
        ) {
          return Effect.succeed(hiddenToolkitDenial(name, targetToolkit, invocation.templateId));
        }
        const rawArgs = record?.arguments;
        if (
          rawArgs !== undefined &&
          (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
        ) {
          return Effect.fail(
            new McpSchema.InvalidParams({ message: "arguments must be a JSON object." }),
          );
        }
        const requestContext = Context.getOrUndefined(fiber.context, McpSchema.McpRequestContext);
        const client =
          Context.getOrUndefined(fiber.context, McpSchema.McpServerClient) ??
          McpSchema.McpServerClient.of({
            clientId: 0,
            clientCapabilities: requestContext?.clientCapabilities ?? {},
            clientInfo: requestContext?.clientInfo ?? enabledWhenFallbackClient.clientInfo,
            protocolVersion: enabledWhenFallbackClient.protocolVersion,
            initializePayload: {
              protocolVersion: enabledWhenFallbackClient.protocolVersion,
              capabilities: requestContext?.clientCapabilities ?? {},
              clientInfo: requestContext?.clientInfo ?? enabledWhenFallbackClient.clientInfo,
            },
            getClient: Effect.die("Stateless MCP requests do not expose a client RPC handle."),
          });
        return server
          .callTool({
            name,
            arguments: withoutUndeclaredToolSummary(
              (rawArgs as Record<string, unknown> | undefined) ?? {},
              server.tools.find((candidate) => candidate.tool.name === name)?.tool.inputSchema,
            ),
          })
          .pipe(
            Effect.provideService(McpSchema.McpServerClient, client),
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.catch(
              (
                error,
              ): Effect.Effect<
                McpSchema.CallToolResult,
                McpSchema.InternalError | McpSchema.InvalidParams
              > => {
                if (isMcpInvalidParams(error)) {
                  const entry = server.tools.find(
                    (candidate) =>
                      candidate.tool.name === name &&
                      isToolRegistrationEnabled(candidate.annotations, client.initializePayload),
                  );
                  if (entry !== undefined) {
                    return Effect.succeed(
                      new McpSchema.CallToolResult({
                        isError: true,
                        content: [
                          {
                            type: "text",
                            text: `${error.message}\nExpected inputSchema: ${encodeJsonText(entry.tool.inputSchema)}`,
                          },
                        ],
                      }),
                    );
                  }
                  return Effect.fail(error);
                }
                return Effect.fail(
                  isMcpInternalError(error)
                    ? error
                    : new McpSchema.InternalError({ message: error.message }),
                );
              },
            ),
          );
      }),
  });
});

/**
 * A provider session sending `MCP_TOOL_EXPOSURE_HEADER` (`deferred` or `deferred-proxy`)
 * lists only its core set (plus any tools dynamically loaded in `deferred` mode).
 * Calls are never gated, and every other client lists everything except `tool_search`/`tool_call`.
 */
const layerDeferredListing = McpServer.visibility(
  Effect.gen(function* () {
    const exposure = yield* McpToolExposure.McpToolExposure;
    // Untraced: it runs once per tool on every list request.
    return Effect.fnUntraced(function* ({ method, target, headers }: McpServer.MiddlewareOptions) {
      if (method !== "tools/list") return true;
      const scope = Option.getOrUndefined(
        yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      );
      const providerSessionId = scope?.thread?.providerSessionId;
      const toolkitVisibility = scope?.toolkitVisibility;
      if (toolkitVisibility !== undefined) {
        const toolkit = toolkitForDevaTool(target);
        if (toolkit !== undefined && toolkitVisibility[toolkit] === "hidden") {
          return false;
        }
        if (
          (target === McpToolExposure.TOOL_SEARCH || target === McpToolExposure.TOOL_CALL) &&
          !hasAnyVisibleDevaToolkit(toolkitVisibility)
        ) {
          return false;
        }
      }
      // Codex's direct-only registration also carries the tools the thread's role lists up front.
      const roleEager = isRoleEagerTool(target, scope?.roleEagerToolkits);
      if (
        providerSessionId !== undefined &&
        headers[MCP_DIRECT_TOOLS_HEADER]?.trim() === "1" &&
        !CODEX_DIRECT_ONLY_T3_TOOL_SET.has(target) &&
        !roleEager
      ) {
        return false;
      }
      if (roleEager) return true;
      if (toolkitVisibility !== undefined) {
        const toolkit = toolkitForDevaTool(target);
        if (toolkit !== undefined && toolkitVisibility[toolkit] === "eager") {
          return true;
        }
      }
      const mode = parseMcpToolExposureMode(headers[MCP_TOOL_EXPOSURE_HEADER]);
      if (mode === undefined || providerSessionId === undefined) {
        return target !== McpToolExposure.TOOL_SEARCH && target !== McpToolExposure.TOOL_CALL;
      }
      return exposure.isListed(providerSessionId, target, mode, toolkitVisibility);
    });
  }),
  { global: true },
);

/** Outside layerTools: the clients its budget measures never list `tool_search` or `tool_call`. */
export const layerToolSearch = Layer.mergeAll(
  servedToolkitRegistration(ToolSearchToolkit, ToolSearchHandlers.layer),
  Layer.effectDiscard(registerToolCall()),
  layerDeferredListing,
).pipe(Layer.provide(layerToolExposure));

/**
 * A webhook subscription belongs to the outside client's session. Its id is the same for the
 * session's whole life, and a client signs in again rather than refreshing a token, so a new
 * sign-in is a new principal whose subscriptions the old session's end does not touch.
 */
const webhookPrincipal = Effect.serviceOption(McpInvocationContext.McpInvocationContext).pipe(
  Effect.flatMap((scope) => {
    const client = Option.getOrUndefined(scope)?.client;
    return client === undefined
      ? Effect.fail(
          new McpSchema.Forbidden({
            message: "Webhook delivery needs an outside client's sign-in",
          }),
        )
      : Effect.succeed(client.sessionId);
  }),
);

/** Webhooks reach public addresses only, through a client pinned to the address it checked. */
const layerWebhookTransport = Layer.unwrap(
  Effect.gen(function* () {
    const transport = McpWebhookTransport.make(yield* McpWebhookTransport.allowedHosts);
    return Layer.merge(
      Layer.succeed(McpServer.CallbackGuard, {
        allowsPlaintext: transport.allowsPlaintext,
        check: Effect.fn("McpHttpServer.webhookCallbackCheck")(function* (url: URL) {
          return yield* transport
            .check(url)
            .pipe(Effect.mapError((error) => new McpServer.CallbackRejected(error)));
        }),
      }),
      transport.layerClient,
    );
  }).pipe(Effect.orDie),
);

/**
 * Milestones as MCP events (SEP-3415) for outside clients to poll, stream or receive by webhook.
 * Protocol-level, so no thread lists them.
 */
export const layerMilestoneEvents = Layer.effectDiscard(
  Effect.gen(function* () {
    const annotations = Context.make(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);
    const events = yield* MilestoneEvents.make;
    for (const options of events.threads) {
      yield* McpServer.registerEvent({ ...options, annotations });
    }
    // Listed only while Labs → Workflows is on, since no run can reach them otherwise.
    const workflowAnnotations = Context.make(
      McpSchema.EnabledWhen,
      McpInvocationContext.hiddenUnlessWorkflowEvents,
    );
    for (const options of events.workflows) {
      yield* McpServer.registerEvent({ ...options, annotations: workflowAnnotations });
    }
  }),
).pipe(
  Layer.provide(McpServer.layerEventWebhooks({ principal: webhookPrincipal })),
  Layer.provide(layerWebhookTransport),
);

export const layer = layerMcpTransport(
  Layer.mergeAll(layerTools, layerToolSearch, layerMilestoneEvents, layerSkillsResources),
);

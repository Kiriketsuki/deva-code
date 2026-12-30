import {
  type CoordinatorQueueError,
  type CoordinatorVisualArtifact,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@deva/contracts";
import { clampHtmlRenderHeight } from "@deva/shared/htmlRender";
import { readImageDimensions } from "@deva/shared/imageDimensions";
import { isNetworkPath } from "@deva/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { openMediaFile } from "../../../assets/MediaFile.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import {
  createAttachmentId,
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
} from "../../../attachmentStore.ts";
import { makeIsServerInternalPath } from "../../../auth/serverInternalPaths.ts";
import * as ServerConfig from "../../../config.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import { SAFE_IMAGE_FILE_EXTENSIONS } from "../../../imageMime.ts";
import * as CoordinatorQueueService from "../../../orchestration-v2/CoordinatorQueueService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { type Caller, loadCaller } from "../../threadAccess.ts";
import {
  OPEN_QUESTION_GUIDANCE,
  CoordinatorQueuesToolkit,
  type CoordinatorVisualArtifactInput,
  type OptionInput,
} from "./tools.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_HTML_HEIGHT = 420;

const IMAGE_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".tiff": "image/tiff",
  ".webp": "image/webp",
};

const INVALID_HTML_ERRORS = new Set([
  "HtmlRenderFileError",
  "HtmlRenderFileNotFoundError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderViewportHeightError",
]);

const toQueueFailure = (error: CoordinatorQueueError) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "CoordinatorQueueNotFoundError"
        ? "invalid_request"
        : error._tag === "CoordinatorQueueValidationError" ||
            error._tag === "CoordinatorQueueConflictError"
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

const toHtmlFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "HtmlRenderLocalImagesDeniedError"
        ? "capability_denied"
        : INVALID_HTML_ERRORS.has(error._tag)
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

const required = <A>(value: A | undefined, name: string, action: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Action ${action} needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);

const resolveTargetThreadId = (caller: Caller, threadId: ThreadId | undefined) => {
  if (threadId !== undefined) return Effect.succeed(threadId);
  if (caller.caller !== undefined) return Effect.succeed(caller.caller.id);
  return Effect.fail(
    new OrchestratorMcpFailure({
      code: "target_required",
      message: "Pass threadId: this MCP client is not running inside a thread.",
    }),
  );
};

const latin1 = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));

const isImageBytes = (bytes: Uint8Array): boolean => {
  const head = latin1(bytes, 0, 12);
  if (
    head.startsWith("\x89PNG") ||
    head.startsWith("\xff\xd8\xff") ||
    head.startsWith("GIF8") ||
    head.startsWith("\0\0\x01\0") ||
    (head.startsWith("BM") && head.slice(6, 10) === "\0\0\0\0") ||
    (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") ||
    /^ftyp(?:avif|avis|mif1|heic|heix|hevc|hevx)$/.test(head.slice(4, 12)) ||
    head.startsWith("II*\0") ||
    head.startsWith("MM\0*")
  ) {
    return true;
  }
  const text = new TextDecoder().decode(bytes.subarray(0, 4096)).trimStart();
  return /^<(?:!doctype\s+svg|\?xml|svg[\s/>])/i.test(text);
};

const ingestLocalImage = Effect.fn("CoordinatorQueuesToolkit.ingestLocalImage")(function* (input: {
  readonly threadId: ThreadId;
  readonly filePath: string;
  readonly createdFiles?: string[] | undefined;
  readonly mimeType?: string | undefined;
  readonly caption?: string | undefined;
  readonly alt?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const isServerInternalPath = yield* makeIsServerInternalPath;

  const invalidImage = (message: string) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message });

  if (!path.isAbsolute(input.filePath) || isNetworkPath(input.filePath)) {
    return yield* invalidImage("Image path must be a local absolute path.");
  }
  const realPath = yield* fileSystem
    .realPath(input.filePath)
    .pipe(Effect.mapError(() => invalidImage(`Image file '${input.filePath}' could not be read.`)));
  const ext = path.extname(realPath).toLowerCase();
  if (!SAFE_IMAGE_FILE_EXTENSIONS.has(ext) || (yield* isServerInternalPath(realPath))) {
    return yield* invalidImage(`Image file '${input.filePath}' is not a readable image.`);
  }

  const bytes = yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* openMediaFile(realPath).pipe(
        Effect.mapError(() => invalidImage(`Image file '${input.filePath}' could not be opened.`)),
      );
      if (file === null || file.info.nlink !== 1n) {
        return yield* invalidImage(`Image file '${input.filePath}' is not a regular image file.`);
      }
      if (file.info.size > BigInt(MAX_IMAGE_BYTES)) {
        return yield* invalidImage("Image file exceeds the 10 MiB limit.");
      }
      return yield* Effect.tryPromise({
        try: async () => {
          const buffer = new Uint8Array(Number(file.info.size));
          let filled = 0;
          while (filled < buffer.length) {
            const { bytesRead } = await file.handle.read(buffer, filled, buffer.length - filled);
            if (bytesRead === 0) break;
            filled += bytesRead;
          }
          return buffer.subarray(0, filled);
        },
        catch: () => invalidImage(`Image file '${input.filePath}' could not be read.`),
      });
    }),
  );

  if (bytes.byteLength === 0 || !isImageBytes(bytes)) {
    return yield* invalidImage(`File '${input.filePath}' does not contain valid image bytes.`);
  }

  const attachmentId = createAttachmentId(input.threadId, ext.slice(1));
  const targetPath =
    attachmentId === null
      ? null
      : resolveAttachmentRelativePath({
          attachmentsDir: config.attachmentsDir,
          relativePath: `${attachmentId}${ext}`,
        });
  if (attachmentId === null || targetPath === null) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "Failed to allocate attachment storage for image.",
    });
  }
  input.createdFiles?.push(targetPath);
  yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true }).pipe(
    Effect.andThen(fileSystem.writeFile(targetPath, bytes)),
    Effect.tapError((cause) => Effect.logWarning("Failed to store image attachment.", { cause })),
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Failed to store image attachment.",
        }),
    ),
  );

  const dims = readImageDimensions(bytes);
  const width = input.width ?? dims?.width;
  const height = input.height ?? dims?.height;
  const mimeType = input.mimeType ?? IMAGE_MIME_BY_EXTENSION[ext] ?? "image/png";
  return {
    kind: "image" as const,
    attachmentId,
    mimeType,
    ...(input.caption === undefined ? {} : { caption: input.caption }),
    ...(input.alt === undefined ? {} : { alt: input.alt }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
});

const ingestVisualArtifact = Effect.fn("CoordinatorQueuesToolkit.ingestVisualArtifact")(function* (
  threadId: ThreadId,
  input: CoordinatorVisualArtifactInput | undefined,
  fullAccess: boolean,
  createdFiles?: string[],
): Effect.fn.Return<
  CoordinatorVisualArtifact | undefined,
  OrchestratorMcpFailure,
  HtmlRender.HtmlRender | FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
> {
  if (input === undefined) return undefined;
  if (input.kind === "diff") return input;

  if (input.kind === "html") {
    const sourceCount =
      (input.attachmentId !== undefined ? 1 : 0) +
      (input.html !== undefined ? 1 : 0) +
      (input.path !== undefined ? 1 : 0);
    if (sourceCount !== 1) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "HTML visualArtifact requires exactly one of attachmentId, html, or path.",
      });
    }
    const title = input.title ?? "Visual";
    const height = input.height ?? DEFAULT_HTML_HEIGHT;
    if (input.attachmentId !== undefined) {
      return {
        kind: "html" as const,
        attachmentId: input.attachmentId,
        title,
        height: clampHtmlRenderHeight(height),
      };
    }
    if (input.path !== undefined) {
      if (!fullAccess) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Pass html instead of path: only full-access callers may pass a local file path.",
        });
      }
      const htmlRender = yield* HtmlRender.HtmlRender;
      const reference = yield* htmlRender
        .publishAttachment({
          path: input.path,
          threadId,
          title,
          height,
          localImages: true,
        })
        .pipe(Effect.mapError(toHtmlFailure));
      return {
        kind: "html" as const,
        attachmentId: reference.attachmentId,
        title: reference.title,
        height: reference.height,
        ...(reference.heights === undefined ? {} : { heights: reference.heights }),
      };
    }
    const htmlRender = yield* HtmlRender.HtmlRender;
    const reference = yield* htmlRender
      .publishAttachment({
        html: input.html!,
        threadId,
        title,
        height,
        localImages: fullAccess,
      })
      .pipe(Effect.mapError(toHtmlFailure));
    return {
      kind: "html" as const,
      attachmentId: reference.attachmentId,
      title: reference.title,
      height: reference.height,
      ...(reference.heights === undefined ? {} : { heights: reference.heights }),
    };
  }

  return yield* ingestImage(threadId, input, fullAccess, createdFiles);
});

const ingestImage = Effect.fn("CoordinatorQueuesToolkit.ingestImage")(function* (
  threadId: ThreadId,
  input: Omit<Extract<CoordinatorVisualArtifactInput, { kind: "image" }>, "kind">,
  fullAccess: boolean,
  createdFiles?: string[],
) {
  const imageSourceCount =
    (input.attachmentId !== undefined ? 1 : 0) + (input.path !== undefined ? 1 : 0);
  if (imageSourceCount !== 1) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "An image requires exactly one of attachmentId or path.",
    });
  }
  if (input.attachmentId !== undefined) {
    const ext = parseAttachmentFileExtension(input.attachmentId);
    const inferredMime =
      ext === null ? undefined : IMAGE_MIME_BY_EXTENSION[`.${ext.toLowerCase()}`];
    return {
      kind: "image" as const,
      attachmentId: input.attachmentId,
      mimeType: input.mimeType ?? inferredMime ?? "image/png",
      ...(input.caption === undefined ? {} : { caption: input.caption }),
      ...(input.alt === undefined ? {} : { alt: input.alt }),
      ...(input.width === undefined ? {} : { width: input.width }),
      ...(input.height === undefined ? {} : { height: input.height }),
    };
  }
  if (!fullAccess) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only full-access callers may ingest a local image path.",
    });
  }
  return yield* ingestLocalImage({
    threadId,
    filePath: input.path!,
    createdFiles,
    mimeType: input.mimeType,
    caption: input.caption,
    alt: input.alt,
    width: input.width,
    height: input.height,
  });
});

const itemTarget = (
  entity: "decision" | "needs_you" | "wait",
  id: string | undefined,
  action: string,
) => ({
  owner: Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const itemId = yield* required(id, "id", action);
    return yield* service.itemOwner(entity, itemId).pipe(Effect.mapError(toQueueFailure));
  }),
});

export const layer = McpToolAccess.toLayer(CoordinatorQueuesToolkit, {
  deva_wait: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const service = yield* CoordinatorQueueService.CoordinatorQueueService;
        const waits = yield* service
          .listWaits({
            ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
            ...(input.status === undefined ? {} : { status: input.status }),
          })
          .pipe(Effect.mapError(toQueueFailure));
        return { waits };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) =>
        input.action === "add" ? [input.threadId] : itemTarget("wait", input.id, input.action),
      (input) =>
        Effect.gen(function* () {
          const service = yield* CoordinatorQueueService.CoordinatorQueueService;
          if (input.action === "resolve") {
            const id = yield* required(input.id, "id", input.action);
            if (input.status === "open") {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Action resolve takes `status` resolved or cancelled.",
              });
            }
            return yield* service
              .resolveWait({
                id,
                ...(input.status === undefined ? {} : { status: input.status }),
                ...(input.resolutionSummary === undefined
                  ? {}
                  : { resolutionSummary: input.resolutionSummary }),
                ...(input.wakeOwner === undefined ? {} : { wakeOwner: input.wakeOwner }),
                resolvedByThreadId: (yield* McpInvocationContext.McpInvocationContext).thread
                  ?.threadId,
              })
              .pipe(Effect.mapError(toQueueFailure));
          }
          const label = yield* required(input.label, "label", input.action);
          const kind = yield* required(input.kind, "kind", input.action);
          const targetKey = yield* required(input.targetKey, "targetKey", input.action);
          const caller = yield* loadCaller();
          const threadId = yield* resolveTargetThreadId(caller, input.threadId);
          const wait = yield* service
            .addWait({
              threadId,
              callerThreadId: caller.caller?.id,
              label,
              kind,
              targetKey,
              targetThreadId: input.targetThreadId,
              targetUrl: input.targetUrl,
              summary: input.summary,
              wakeOnResolve: input.wakeOnResolve ?? input.wakeOwner,
            })
            .pipe(Effect.mapError(toQueueFailure));
          return { wait };
        }),
    ),
  ),
  deva_needs_you: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const service = yield* CoordinatorQueueService.CoordinatorQueueService;
        const items = yield* service
          .listNeedsYou({
            ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.category === undefined ? {} : { category: input.category }),
          })
          .pipe(Effect.mapError(toQueueFailure));
        if (input.status === "open") {
          return {
            items: items.map(({ id, title, revision }) => ({ id, title, revision: revision ?? 1 })),
          };
        }
        return { items };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) =>
        input.action === "add" ? [input.threadId] : itemTarget("needs_you", input.id, input.action),
      (input) =>
        Effect.gen(function* () {
          const service = yield* CoordinatorQueueService.CoordinatorQueueService;
          if (input.action === "dismiss") {
            const id = yield* required(input.id, "id", input.action);
            const result = yield* service
              .dismissNeedsYou({
                id,
                maker: {
                  kind: "agent",
                  threadId: (yield* McpInvocationContext.McpInvocationContext).thread?.threadId,
                },
              })
              .pipe(Effect.mapError(toQueueFailure));
            return { item: result.item };
          }
          const title = yield* required(input.title, "title", input.action);
          const summary = yield* required(input.summary, "summary", input.action);
          const category = yield* required(input.category, "category", input.action);
          const caller = yield* loadCaller();
          const threadId = yield* resolveTargetThreadId(caller, input.threadId);
          const fullAccess = caller.limits.runtimeMode === "full-access";
          const optionsWithImages = (options: readonly OptionInput[]) =>
            options.filter((option) => option.image).length;
          const imageCount =
            optionsWithImages(input.options ?? []) +
            (input.questions ?? []).reduce(
              (count, question) =>
                count + Number(!!question.image) + optionsWithImages(question.options),
              0,
            );
          if (imageCount > 20) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Use at most 20 question and option images per card.",
            });
          }
          const createdFiles: string[] = [];
          const readImage = (image: string) =>
            ingestImage(
              threadId,
              parseThreadSegmentFromAttachmentId(image) === null
                ? { path: image }
                : { attachmentId: image },
              fullAccess,
              createdFiles,
            );
          const readOptions = (options: readonly OptionInput[]) =>
            Effect.forEach(options, ({ image, ...option }) =>
              image
                ? readImage(image).pipe(Effect.map((image) => ({ ...option, image })))
                : Effect.succeed(option),
            );
          const readPictures = Effect.gen(function* () {
            const options = input.options ? yield* readOptions(input.options) : undefined;
            const questions = input.questions
              ? yield* Effect.forEach(input.questions, ({ image, options, ...question }) =>
                  Effect.gen(function* () {
                    return {
                      ...question,
                      ...(image ? { image: yield* readImage(image) } : {}),
                      options: yield* readOptions(options),
                    };
                  }),
                )
              : undefined;
            const visualArtifact = yield* ingestVisualArtifact(
              threadId,
              input.visualArtifact,
              fullAccess,
              createdFiles,
            );
            return { options, questions, visualArtifact };
          });
          // Let reads cancel, but finish the database write before deciding whether to remove new files.
          const { attachmentHint, ...item } = yield* Effect.uninterruptibleMask((restore) =>
            restore(readPictures).pipe(
              Effect.flatMap(({ options, questions, visualArtifact }) =>
                service
                  .addNeedsYou({
                    threadId,
                    title,
                    summary,
                    category,
                    priority: input.priority,
                    options,
                    questions,
                    links: input.links,
                    dedupeKey: input.dedupeKey,
                    allowCustomAnswer: input.allowCustomAnswer,
                    defaultTaken: input.defaultTaken,
                    visualArtifact,
                  })
                  .pipe(Effect.mapError(toQueueFailure)),
              ),
              Effect.onError(() =>
                Effect.forEach(createdFiles, (path) =>
                  FileSystem.FileSystem.pipe(
                    Effect.flatMap((fs) => fs.remove(path, { force: true })),
                    Effect.ignore,
                  ),
                ),
              ),
            ),
          );
          const guidance = attachmentHint
            ? [
                OPEN_QUESTION_GUIDANCE,
                attachmentHint,
                "To update this open card, resend it with the returned dedupeKey. Otherwise no action is needed.",
              ].join(" ")
            : OPEN_QUESTION_GUIDANCE;
          return { item, guidance };
        }),
    ),
  ),
  deva_decision: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const service = yield* CoordinatorQueueService.CoordinatorQueueService;
        const decisions = yield* service
          .listDecisions({
            ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.category === undefined ? {} : { category: input.category }),
          })
          .pipe(Effect.mapError(toQueueFailure));
        return { decisions };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) =>
        input.action === "log" ? [input.threadId] : itemTarget("decision", input.id, input.action),
      (input) =>
        Effect.gen(function* () {
          const service = yield* CoordinatorQueueService.CoordinatorQueueService;
          if (input.action === "override") {
            const id = yield* required(input.id, "id", input.action);
            const overrideChoice = yield* required(
              input.overrideChoice,
              "overrideChoice",
              input.action,
            );
            return yield* service
              .overrideDecision({
                maker: {
                  kind: "agent",
                  threadId: (yield* McpInvocationContext.McpInvocationContext).thread?.threadId,
                },
                id,
                ...(input.expectedVersion === undefined
                  ? {}
                  : { expectedVersion: input.expectedVersion }),
                overrideChoice,
                ...(input.overrideNote === undefined ? {} : { overrideNote: input.overrideNote }),
                ...(input.steerThread === undefined ? {} : { steerThread: input.steerThread }),
              })
              .pipe(Effect.mapError(toQueueFailure));
          }
          const title = yield* required(input.title, "title", input.action);
          const chosenOption = yield* required(input.chosenOption, "chosenOption", input.action);
          const rationale = yield* required(input.rationale, "rationale", input.action);
          const caller = yield* loadCaller();
          const threadId = yield* resolveTargetThreadId(caller, input.threadId);
          const visualArtifact = yield* ingestVisualArtifact(
            threadId,
            input.visualArtifact,
            caller.limits.runtimeMode === "full-access",
          );
          const decision = yield* service
            .recordDecision({
              threadId,
              actor: "agent",
              category: input.category,
              title,
              chosenOption,
              rationale,
              alternatives: input.alternatives,
              reversible: input.reversible,
              visualArtifact,
            })
            .pipe(Effect.mapError(toQueueFailure));
          return { decision };
        }),
    ),
  ),
});

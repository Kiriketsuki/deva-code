import { formatTemplateTitleWithPrefix } from "@deva/shared/environmentTemplates";
import {
  CommandId,
  MessageId,
  ThreadId,
  type ChatAttachment,
  type ModelSelection,
  type OrchestrationMessageContext,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadHierarchyRole,
  type ThreadConstitution,
  type ThreadConstitutionInput,
  type ThreadToolOverrides,
} from "@deva/contracts";
import { deriveThreadTitleSeed, threadTitleTextFromPrompt } from "@deva/client-runtime/operations";
import { splitsSurrogatePair } from "@deva/shared/assistantCitations";
import { graphemeCutIndex, trimCutPrefix } from "@deva/shared/String";
import { mSource, msg, plural, part } from "gt-react-native";

import type { MessageResolver } from "../i18n/messages";
import type { UploadedMobileAttachment } from "./attachmentUpload";

export interface ProjectThreadStartTurnSpec {
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly messageId: string;
  readonly createdAt: string;
  readonly text: string;
  readonly titlePrefix?: string | undefined;
  readonly constitution?: ThreadConstitutionInput | undefined;
  readonly hierarchyRole?: ThreadHierarchyRole | undefined;
  readonly titleText?: string;
  readonly context?: OrchestrationMessageContext;
  readonly uploadedAttachments: ReadonlyArray<UploadedMobileAttachment | ChatAttachment>;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly toolOverrides?: ThreadToolOverrides;
  readonly workspaceMode: "local" | "worktree";
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly startFromOrigin: boolean;
  /** Tracked repositories a new worktree takes, by path; absent leaves the choice to the server. */
  readonly worktreeRepositories?: ReadonlyArray<string>;
}

export async function prepareLocalRestart(
  read: () => Promise<ThreadConstitution | null>,
  cancel: () => Promise<boolean>,
): Promise<ThreadConstitutionInput | null> {
  const saved = await read();
  if (!saved || !(await cancel())) return null;
  const {
    threadId: _threadId,
    revision: _revision,
    updatedAt: _updatedAt,
    promptSourceHash: _promptSourceHash,
    promptRevision: _promptRevision,
    mainMergeGrant,
    ...fields
  } = saved;
  if (!mainMergeGrant) return fields;
  const { updatedAt: _stamp, updatedBy: _updatedBy, ...rules } = mainMergeGrant;
  return { ...fields, mainMergeGrant: rules };
}

export function buildProjectThreadStartTurnInput(
  spec: ProjectThreadStartTurnSpec,
  resolve: MessageResolver = mSource,
) {
  const title = formatTemplateTitleWithPrefix(
    deriveThreadTitleSeed(
      { text: spec.titleText ?? spec.text, attachments: spec.uploadedAttachments },
      resolve,
    ),
    spec.titlePrefix,
  );
  const isWorktree = spec.workspaceMode === "worktree";
  return {
    commandId: CommandId.make(spec.commandId),
    creationSource: "mobile" as const,
    threadId: ThreadId.make(spec.threadId),
    message: {
      messageId: MessageId.make(spec.messageId),
      role: "user" as const,
      text: spec.text,
      ...(spec.context ? { context: spec.context } : {}),
      attachments: spec.uploadedAttachments,
    },
    modelSelection: spec.modelSelection,
    titleSeed: title,
    runtimeMode: spec.runtimeMode,
    interactionMode: spec.interactionMode,
    bootstrap: {
      createThread: {
        ...(spec.constitution ? { constitution: spec.constitution } : {}),
        ...(spec.hierarchyRole ? { hierarchyRole: spec.hierarchyRole } : {}),
        projectId: spec.projectId,
        title,
        modelSelection: spec.modelSelection,
        runtimeMode: spec.runtimeMode,
        interactionMode: spec.interactionMode,
        branch: spec.branch,
        worktreePath: isWorktree ? null : spec.worktreePath,
        ...(spec.toolOverrides === undefined ? {} : { toolOverrides: spec.toolOverrides }),
        createdAt: spec.createdAt,
      },
      ...(isWorktree
        ? {
            prepareWorktree: {
              projectCwd: spec.projectCwd,
              // The launch needs a base ref; the server ignores it for a plain project folder.
              baseBranch: spec.branch ?? "HEAD",
              ...(spec.startFromOrigin ? { startFromOrigin: true } : {}),
              ...(spec.worktreeRepositories === undefined
                ? {}
                : { repositories: spec.worktreeRepositories.map((path) => ({ path })) }),
            },
            runSetupScript: true,
          }
        : {}),
    },
    createdAt: spec.createdAt,
  };
}

export function deriveThreadTitleFromPrompt(
  value: string,
  resolve: MessageResolver = mSource,
): string {
  const title = threadTitleTextFromPrompt(value, resolve) || resolve(msg("New thread"));
  if (title.length <= 72) return title;
  const characters = Array.from(title.slice(0, 71));
  const cut = Array.from(title.slice(0, splitsSurrogatePair(title, 69) ? 68 : 69)).length;
  const end = graphemeCutIndex(characters, cut);
  return `${trimCutPrefix(characters.slice(0, end).join(""), characters[end] ?? "")}...`;
}

/** Titles a new task the server has not created yet; one with only attachments shows their count. */
export function deriveUnsentThreadTitle(
  input: { readonly text: string; readonly attachments: ReadonlyArray<unknown> },
  resolve: MessageResolver = mSource,
): string {
  if (input.text.trim().length > 0 || input.attachments.length === 0) {
    return deriveThreadTitleFromPrompt(input.text, resolve);
  }
  return resolve(
    msg`${plural(
      { count: input.attachments.length },
      {
        one: part`${{ count: input.attachments.length }} attachment`,
        other: part`${{ count: input.attachments.length }} attachments`,
      },
    )}`,
  );
}

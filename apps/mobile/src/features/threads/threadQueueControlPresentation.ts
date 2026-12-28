import {
  MERGE_ACTION_SETTLE_MS,
  createMergeActionTapGuard,
  nowForMergeGuard,
} from "@deva/client-runtime/state/merge-approval-card";
import type { EnvironmentId, RunId, ThreadId } from "@deva/contracts";
import { msg } from "gt-react-native";
import { assistantCitationsToPlainText } from "@deva/shared/assistantCitations";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@deva/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@deva/shared/composerInlineTokens";

export const REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL = msg("Remove queued message");

export interface ThreadQueueRowControls {
  readonly canDismiss: boolean;
  readonly canEdit: boolean;
  readonly canSend: boolean;
  readonly dismissAccessibilityLabel: string;
  readonly displayText: string;
  readonly isEditing: boolean;
}

export function resolveThreadQueueRowControls(input: {
  readonly busy: boolean;
  readonly canPromoteToSteer: boolean;
  readonly canSendNow: boolean;
  /** Something else holds the composer, such as an open question. */
  readonly editBlocked?: boolean;
  readonly isEditing?: boolean;
  readonly text: string;
}): ThreadQueueRowControls {
  const mutationEnabled = !input.busy;
  const isEditing = input.isEditing === true;

  return {
    canDismiss: !input.busy,
    // Re-opening the row already in the composer would reload it and throw
    // away whatever has been typed since.
    canEdit: mutationEnabled && !isEditing && input.editBlocked !== true,
    canSend: mutationEnabled && (input.canPromoteToSteer || input.canSendNow) && !isEditing,
    dismissAccessibilityLabel: REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL,
    // Editing and sending keep the original text so quoted citations stay linked.
    displayText: isAttachmentOnlyBootstrapPrompt(input.text)
      ? ""
      : assistantCitationsToPlainText(
          composerFileLinksToPlainText(
            replaceComposerContextReferences(input.text, (reference) => reference.label),
          ),
        ).trim(),
    isEditing,
  };
}

/**
 * Whether a change of the queue moved a row on the screen. The list holds its place when rows
 * leave above the screen, and new rows below it move nothing.
 */
export function visibleRowsMoved(
  visible: ReadonlyArray<RunId>,
  queued: ReadonlyArray<RunId>,
): boolean {
  if (visible.length === 0) return false;
  const start = queued.indexOf(visible[0]!);
  return start < 0 || visible.some((id, offset) => queued[start + offset] !== id);
}

export interface QueueTouchGuard {
  readonly rowsMoved: () => void;
  /** Rows moved a moment ago, so a finger can be on a row that the person did not aim at. */
  readonly isMoving: () => boolean;
  /** The touch on this row started while rows moved. */
  readonly isBlocked: (runId: RunId) => boolean;
  readonly onStart: (runId: RunId) => void;
  readonly onEnd: (runId: RunId) => void;
}

export function createQueueTouchGuard(): QueueTouchGuard {
  const tapGuard = createMergeActionTapGuard(nowForMergeGuard() - MERGE_ACTION_SETTLE_MS);
  let blockedRunId: RunId | null = null;
  return {
    rowsMoved: () => tapGuard.bump(),
    isMoving: () => tapGuard.isBlocked(),
    isBlocked: (runId) => blockedRunId === runId,
    onStart: (runId) => {
      blockedRunId = tapGuard.isBlocked() ? runId : null;
    },
    // React Native reports the end of a touch before its press, so the press still sees the block.
    onEnd: (runId) =>
      queueMicrotask(() => {
        if (blockedRunId === runId) blockedRunId = null;
      }),
  };
}

export function buildCancelQueuedRunCommand(input: {
  readonly environmentId: EnvironmentId;
  readonly runId: RunId;
  readonly threadId: ThreadId;
}): {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly runId: RunId;
    readonly threadId: ThreadId;
  };
} {
  return {
    environmentId: input.environmentId,
    input: {
      runId: input.runId,
      threadId: input.threadId,
    },
  };
}

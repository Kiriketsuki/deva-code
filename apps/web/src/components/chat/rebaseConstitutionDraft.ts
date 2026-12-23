import {
  buildConstitutionPatch,
  isRoleSelectionChanged,
  type ConstitutionDraft,
} from "@deva/client-runtime/state/thread-constitution";

/**
 * An edited field keeps its draft value. The patch builder decides what counts as edited, so this
 * follows Save. A Role prompt edit belongs to the previous base's role pair: a new pair drops it.
 */
export function rebaseConstitutionDraft(
  previousBase: ConstitutionDraft,
  nextBase: ConstitutionDraft,
  draft: ConstitutionDraft,
): ConstitutionDraft {
  const edited = buildConstitutionPatch(previousBase, draft);
  const roleEdited = "threadRole" in edited;
  return {
    standingAuthority:
      "standingAuthority" in edited ? draft.standingAuthority : nextBase.standingAuthority,
    threadRole: roleEdited ? draft.threadRole : nextBase.threadRole,
    customRoleId: roleEdited ? draft.customRoleId : nextBase.customRoleId,
    ownerScope: "ownerScope" in edited ? draft.ownerScope : nextBase.ownerScope,
    stakeholders: "stakeholders" in edited ? draft.stakeholders : nextBase.stakeholders,
    // The patch skips the prompt on a role change, but the draft still holds the edit.
    promptSnapshot:
      draft.promptSnapshot !== previousBase.promptSnapshot &&
      !isRoleSelectionChanged(previousBase, nextBase)
        ? draft.promptSnapshot
        : nextBase.promptSnapshot,
    threadDoc: "threadDoc" in edited ? draft.threadDoc : nextBase.threadDoc,
  };
}

/** A Role prompt edit that a rebase removed, with the role pair it was written for. */
export interface DroppedPromptEdit {
  readonly threadRole: ConstitutionDraft["threadRole"];
  readonly customRoleId: ConstitutionDraft["customRoleId"];
  readonly text: string;
}

export function droppedPromptEdit(
  previousBase: ConstitutionDraft,
  nextBase: ConstitutionDraft,
  draft: ConstitutionDraft,
): DroppedPromptEdit | null {
  const text = draft.promptSnapshot;
  if (text === previousBase.promptSnapshot) return null;
  if (text === rebaseConstitutionDraft(previousBase, nextBase, draft).promptSnapshot) return null;
  return { threadRole: previousBase.threadRole, customRoleId: previousBase.customRoleId, text };
}

export function droppedPromptEditKey(edit: DroppedPromptEdit): string {
  return JSON.stringify([edit.threadRole, edit.customRoleId ?? null, edit.text]);
}

/** Two paths can report the same dropped edit after a Save, so an equal entry is not added. */
export function addDroppedPromptEdit(
  edits: ReadonlyArray<DroppedPromptEdit>,
  edit: DroppedPromptEdit | null,
): ReadonlyArray<DroppedPromptEdit> {
  if (edit === null) return edits;
  const key = droppedPromptEditKey(edit);
  return edits.some((entry) => droppedPromptEditKey(entry) === key) ? edits : [...edits, edit];
}

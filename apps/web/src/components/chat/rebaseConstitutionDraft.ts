import {
  buildConstitutionPatch,
  type ConstitutionDraft,
} from "@deva/client-runtime/state/thread-constitution";

/**
 * Moves a draft from the base it was edited against onto a newer base. A field that differs from
 * the previous base is a local edit and keeps its draft value. Every other field takes the next
 * base. The patch builder decides which fields count as edited, so this follows what Save sends.
 * The role pair moves as one unit, because a role change replaces the whole prompt on save.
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
      draft.promptSnapshot !== previousBase.promptSnapshot
        ? draft.promptSnapshot
        : nextBase.promptSnapshot,
    threadDoc: "threadDoc" in edited ? draft.threadDoc : nextBase.threadDoc,
  };
}

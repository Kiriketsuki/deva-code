import type {
  GovernanceRoleId,
  OwnerScope,
  StakeholderEdge,
  ThreadConstitution,
  ThreadConstitutionInput,
} from "@deva/contracts";

/** The editable fields of the drawer. Authority fields the drawer cannot edit stay on the server. */
export interface ConstitutionDraft {
  readonly threadRole: GovernanceRoleId;
  readonly customRoleId: string | undefined;
  readonly ownerScope: OwnerScope | null;
  readonly stakeholders: ReadonlyArray<StakeholderEdge>;
  readonly promptSnapshot: string;
  readonly threadDoc: string;
}

export function constitutionDraftFrom(constitution: ThreadConstitution | null): ConstitutionDraft {
  return {
    threadRole: constitution?.threadRole ?? "none",
    customRoleId: constitution?.customRoleId,
    ownerScope: constitution?.ownerScope ?? null,
    stakeholders: constitution?.stakeholders ?? [],
    promptSnapshot: constitution?.promptSnapshot ?? "",
    threadDoc: constitution?.threadDoc ?? "",
  };
}

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export function isRoleSelectionChanged(base: ConstitutionDraft, draft: ConstitutionDraft): boolean {
  return draft.threadRole !== base.threadRole || draft.customRoleId !== base.customRoleId;
}

/**
 * Sends only the fields that changed. A role change never sends the prompt snapshot: the server
 * then takes the new role's prompt source and its hash. A sent snapshot would keep the old text.
 */
export function buildConstitutionPatch(
  base: ConstitutionDraft,
  draft: ConstitutionDraft,
): ThreadConstitutionInput {
  const roleChanged = isRoleSelectionChanged(base, draft);
  return {
    ...(roleChanged
      ? { threadRole: draft.threadRole, customRoleId: draft.customRoleId ?? null }
      : {}),
    ...(!roleChanged && draft.promptSnapshot !== base.promptSnapshot
      ? { promptSnapshot: draft.promptSnapshot }
      : {}),
    ...(sameJson(draft.ownerScope, base.ownerScope) ? {} : { ownerScope: draft.ownerScope }),
    ...(sameJson(draft.stakeholders, base.stakeholders)
      ? {}
      : { stakeholders: draft.stakeholders }),
    ...(draft.threadDoc === base.threadDoc ? {} : { threadDoc: draft.threadDoc }),
  };
}

export function isConstitutionDraftDirty(
  base: ConstitutionDraft,
  draft: ConstitutionDraft,
): boolean {
  return Object.keys(buildConstitutionPatch(base, draft)).length > 0;
}

import {
  isRoleSelectionChanged,
  type ConstitutionDraft,
} from "@deva/client-runtime/state/thread-constitution";
import type { ThreadConstitutionRevisionConflictError } from "@deva/contracts";
import { Atom } from "effect/reactivity";

import {
  addDroppedPromptEdit,
  droppedPromptEdit,
  droppedPromptEditKey,
  rebaseConstitutionDraft,
  type DroppedPromptEdit,
} from "./rebaseConstitutionDraft";

export type SaveFailure =
  | { readonly kind: "conflict"; readonly error: ThreadConstitutionRevisionConflictError }
  | { readonly kind: "error"; readonly message: string }
  /** The reply did not arrive, so the server may have the change. */
  | { readonly kind: "unknown" };

/** A Save that did not succeed. A later Save has a higher id. */
export interface KeptConstitutionEdit {
  readonly id: number;
  readonly base: ConstitutionDraft;
  readonly draft: ConstitutionDraft;
  readonly failure: SaveFailure;
}

const CONSTITUTION_FIELDS = [
  "role",
  "threadDoc",
  "standingAuthority",
  "ownerScope",
  "stakeholders",
  "promptSnapshot",
] as const;

export type ConstitutionField = (typeof CONSTITUTION_FIELDS)[number];

/** A value of a kept edit that is not in its field. It shows in an alert until the user dismisses it. */
export interface KeptConstitutionValue {
  readonly editId: number;
  readonly field: ConstitutionField;
  readonly draft: ConstitutionDraft;
}

export interface KeptConstitution {
  readonly edits: ReadonlyArray<KeptConstitutionEdit>;
  readonly values: ReadonlyArray<KeptConstitutionValue>;
  readonly droppedPrompts: ReadonlyArray<DroppedPromptEdit>;
}

export const NOTHING_KEPT: KeptConstitution = { edits: [], values: [], droppedPrompts: [] };

/** Per environment and thread, by scoped thread key. It lives as long as the page. */
export const keptConstitutionAtom = Atom.family((key: string) =>
  Atom.make(NOTHING_KEPT).pipe(Atom.keepAlive, Atom.withLabel(`thread-constitution:kept:${key}`)),
);

let lastEditId = 0;

export function nextKeptEditId(): number {
  lastEditId += 1;
  return lastEditId;
}

function fieldValue(field: ConstitutionField, draft: ConstitutionDraft): unknown {
  return field === "role" ? [draft.threadRole, draft.customRoleId ?? null] : draft[field];
}

export function isSameConstitutionField(
  field: ConstitutionField,
  left: ConstitutionDraft,
  right: ConstitutionDraft,
): boolean {
  return JSON.stringify(fieldValue(field, left)) === JSON.stringify(fieldValue(field, right));
}

/** Returns `into` with one field of `from`. */
export function withConstitutionField(
  field: ConstitutionField,
  from: ConstitutionDraft,
  into: ConstitutionDraft,
): ConstitutionDraft {
  return field === "role"
    ? { ...into, threadRole: from.threadRole, customRoleId: from.customRoleId }
    : { ...into, [field]: from[field] };
}

function editedFields(base: ConstitutionDraft, draft: ConstitutionDraft) {
  return CONSTITUTION_FIELDS.filter((field) => !isSameConstitutionField(field, base, draft));
}

/** The fields that a Save sends. A role change never sends the Role prompt. */
function sentFields(base: ConstitutionDraft, draft: ConstitutionDraft) {
  const roleChanged = isRoleSelectionChanged(base, draft);
  return editedFields(base, draft).filter((field) => field !== "promptSnapshot" || !roleChanged);
}

export function keptValueKey({ field, draft }: KeptConstitutionValue): string {
  return JSON.stringify([field, fieldValue(field, draft)]);
}

function addValue(
  values: ReadonlyArray<KeptConstitutionValue>,
  value: KeptConstitutionValue,
): ReadonlyArray<KeptConstitutionValue> {
  const key = keptValueKey(value);
  return values.some((entry) => keptValueKey(entry) === key) ? values : [...values, value];
}

/** True when the server holds each value that the Save sent. */
export function holdsConstitutionEdit(
  server: ConstitutionDraft,
  { base, draft }: Pick<KeptConstitutionEdit, "base" | "draft">,
): boolean {
  return sentFields(base, draft).every((field) => isSameConstitutionField(field, draft, server));
}

export function forgetKeptEdit(kept: KeptConstitution, id: number): KeptConstitution {
  return kept.edits.some((edit) => edit.id === id)
    ? { ...kept, edits: kept.edits.filter((edit) => edit.id !== id) }
    : kept;
}

export function keepRefusedEdit(
  kept: KeptConstitution,
  edit: KeptConstitutionEdit,
): KeptConstitution {
  return { ...kept, edits: [...forgetKeptEdit(kept, edit.id).edits, edit] };
}

/**
 * Follows the draft of an open drawer whose last Save did not succeed, so a switch loses nothing.
 * Returns the same object when nothing changed.
 */
export function followRefusedDraft(
  kept: KeptConstitution,
  edit: KeptConstitutionEdit,
  droppedPrompts: ReadonlyArray<DroppedPromptEdit>,
): KeptConstitution {
  const dropped = droppedPrompts.reduce(addDroppedPromptEdit, kept.droppedPrompts);
  const next = dropped === kept.droppedPrompts ? kept : { ...kept, droppedPrompts: dropped };
  if (editedFields(edit.base, edit.draft).length === 0) return forgetKeptEdit(next, edit.id);
  const current = next.edits.find((entry) => entry.id === edit.id);
  const unchanged =
    current !== undefined &&
    current.failure === edit.failure &&
    editedFields(current.base, edit.base).length === 0 &&
    editedFields(current.draft, edit.draft).length === 0;
  return unchanged ? next : keepRefusedEdit(next, edit);
}

/**
 * Drops the saved edit. The newer text won in each field it wrote, so an older kept edit gives up
 * that field and shows its text in an alert.
 */
export function settleSavedEdit(
  kept: KeptConstitution,
  saved: Pick<KeptConstitutionEdit, "id" | "base" | "draft">,
): KeptConstitution {
  const written = sentFields(saved.base, saved.draft);
  let values = kept.values;
  const edits = kept.edits.flatMap((edit) => {
    if (edit.id === saved.id) return [];
    if (edit.id > saved.id) return [edit];
    let draft = edit.draft;
    for (const field of written) {
      if (isSameConstitutionField(field, edit.base, edit.draft)) continue;
      if (!isSameConstitutionField(field, edit.draft, saved.draft)) {
        values = addValue(values, { editId: edit.id, field, draft: edit.draft });
      }
      draft = withConstitutionField(field, edit.base, draft);
    }
    return editedFields(edit.base, draft).length === 0 ? [] : [{ ...edit, draft }];
  });
  return { ...kept, edits, values };
}

export interface RestoredConstitution {
  readonly draft: ConstitutionDraft;
  readonly kept: KeptConstitution;
  /** The newest edit with a value in the draft, or null when no value went back into a field. */
  readonly edit: KeptConstitutionEdit | null;
}

/**
 * Puts the kept edits into the draft, newest first. A field that differs from the server holds
 * newer text and keeps it. All restored edits become one, so a second visit starts from it.
 */
export function restoreKeptEdits(
  kept: KeptConstitution,
  server: ConstitutionDraft,
  current: ConstitutionDraft,
): RestoredConstitution {
  let draft = current;
  let { values, droppedPrompts } = kept;
  let newest: KeptConstitutionEdit | null = null;
  for (const edit of kept.edits.toSorted((left, right) => right.id - left.id)) {
    const rebased = rebaseConstitutionDraft(edit.base, server, edit.draft);
    droppedPrompts = addDroppedPromptEdit(
      droppedPrompts,
      droppedPromptEdit(edit.base, server, edit.draft),
    );
    for (const field of editedFields(server, rebased)) {
      if (isSameConstitutionField(field, draft, server)) {
        draft = withConstitutionField(field, rebased, draft);
      } else if (!isSameConstitutionField(field, draft, rebased)) {
        values = addValue(values, { editId: edit.id, field, draft: rebased });
        continue;
      }
      newest ??= edit;
    }
  }
  const edit = newest === null ? null : { ...newest, base: server, draft };
  return {
    draft,
    kept: { edits: edit === null ? [] : [edit], values, droppedPrompts },
    edit,
  };
}

/** Each kept value that no field can show, for a drawer whose fields are off. */
export function listKeptValues(
  kept: KeptConstitution,
  server: ConstitutionDraft | null,
): ReadonlyArray<KeptConstitutionValue> {
  return kept.edits
    .flatMap((edit) =>
      editedFields(edit.base, edit.draft)
        .filter((field) => server === null || !isSameConstitutionField(field, edit.draft, server))
        .map((field) => ({ editId: edit.id, field, draft: edit.draft })),
    )
    .reduce(addValue, kept.values);
}

export function dismissKeptValue(
  kept: KeptConstitution,
  value: KeptConstitutionValue,
): KeptConstitution {
  const { field } = value;
  const key = keptValueKey(value);
  return {
    ...kept,
    values: kept.values.filter((entry) => keptValueKey(entry) !== key),
    edits: kept.edits.flatMap((edit) => {
      if (edit.id !== value.editId || !isSameConstitutionField(field, edit.draft, value.draft)) {
        return [edit];
      }
      const draft = withConstitutionField(field, edit.base, edit.draft);
      return editedFields(edit.base, draft).length === 0 ? [] : [{ ...edit, draft }];
    }),
  };
}

export function dismissDroppedPrompt(
  kept: KeptConstitution,
  edit: DroppedPromptEdit,
): KeptConstitution {
  const key = droppedPromptEditKey(edit);
  return {
    ...kept,
    droppedPrompts: kept.droppedPrompts.filter((entry) => droppedPromptEditKey(entry) !== key),
  };
}

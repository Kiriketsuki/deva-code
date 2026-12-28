import { isRoleSelectionChanged, type ConstitutionDraft } from "./threadConstitution.ts";
import type { ThreadConstitutionRevisionConflictError } from "@deva/contracts";
import { Atom } from "effect/reactivity";

import {
  droppedPromptEdit,
  droppedPromptEditKey,
  rebaseConstitutionDraft,
  type DroppedPromptEdit,
} from "./rebaseConstitutionDraft.ts";

export type SaveFailure =
  | { readonly kind: "conflict"; readonly error: ThreadConstitutionRevisionConflictError }
  | { readonly kind: "error"; readonly message: string }
  /** The reply, or the read after a lost reply, is on its way. No alert shows yet. */
  | { readonly kind: "pending" }
  /** The reply did not arrive, so the server may have the change. */
  | { readonly kind: "unknown" };

/** A draft that the user sent with Save. A later Save has a higher id. */
export interface SentConstitutionEdit {
  readonly id: number;
  readonly base: ConstitutionDraft;
  readonly draft: ConstitutionDraft;
}

/** A Save that did not succeed. */
export interface RefusedConstitutionEdit extends SentConstitutionEdit {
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

/** A refused value that is not in its field. It shows in an alert until the user dismisses it. */
export interface KeptConstitutionValue {
  /** The Save that sent it, or null for a value of the draft. */
  readonly editId: number | null;
  readonly field: ConstitutionField;
  readonly draft: ConstitutionDraft;
}

interface KeptDroppedPrompt extends DroppedPromptEdit {
  /** False for text that no Save covered. It goes away with the draft. */
  readonly saved: boolean;
}

/**
 * The working state of one thread, shared by each drawer that shows it. It is the only owner of
 * the draft: a drawer reads the draft here and holds no copy.
 */
export interface KeptConstitution {
  /** The text in the fields, with the revision it started from. Null shows the server values. */
  readonly draft: { readonly base: ConstitutionDraft; readonly value: ConstitutionDraft } | null;
  /** The refused Saves whose values are in the draft. While there is one, a switch keeps the draft. */
  readonly refused: ReadonlyArray<RefusedConstitutionEdit>;
  /** The refused Saves that no open drawer took into the draft yet. */
  readonly waiting: ReadonlyArray<RefusedConstitutionEdit>;
  readonly values: ReadonlyArray<KeptConstitutionValue>;
  readonly droppedPrompts: ReadonlyArray<KeptDroppedPrompt>;
}

export const NOTHING_KEPT: KeptConstitution = {
  draft: null,
  refused: [],
  waiting: [],
  values: [],
  droppedPrompts: [],
};

/** Per environment and thread, by scoped thread key. It lives as long as the page. */
export const keptConstitutionAtom = Atom.family((key: string) =>
  Atom.make(NOTHING_KEPT).pipe(Atom.keepAlive, Atom.withLabel(`thread-constitution:kept:${key}`)),
);

let lastEditId = 0;

export function nextSentEditId(): number {
  lastEditId += 1;
  return lastEditId;
}

function fieldValue(field: ConstitutionField, draft: ConstitutionDraft): unknown {
  return field === "role" ? [draft.threadRole, draft.customRoleId ?? null] : draft[field];
}

function isSameField(field: ConstitutionField, left: ConstitutionDraft, right: ConstitutionDraft) {
  return JSON.stringify(fieldValue(field, left)) === JSON.stringify(fieldValue(field, right));
}

/** Returns `into` with one field of `from`. */
function withField(
  field: ConstitutionField,
  from: ConstitutionDraft,
  into: ConstitutionDraft,
): ConstitutionDraft {
  return field === "role"
    ? { ...into, threadRole: from.threadRole, customRoleId: from.customRoleId }
    : { ...into, [field]: from[field] };
}

function editedFields(base: ConstitutionDraft, draft: ConstitutionDraft) {
  return CONSTITUTION_FIELDS.filter((field) => !isSameField(field, base, draft));
}

/** The fields that a Save sends. A role change never sends the Role prompt. */
function sentFields({ base, draft }: Pick<SentConstitutionEdit, "base" | "draft">) {
  const roleChanged = isRoleSelectionChanged(base, draft);
  return editedFields(base, draft).filter((field) => field !== "promptSnapshot" || !roleChanged);
}

/** True when the server holds each value that the Save sent. */
export function holdsConstitutionEdit(
  server: ConstitutionDraft,
  edit: Pick<SentConstitutionEdit, "base" | "draft">,
): boolean {
  return sentFields(edit).every((field) => isSameField(field, edit.draft, server));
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

function addDroppedPrompt(
  prompts: ReadonlyArray<KeptDroppedPrompt>,
  edit: DroppedPromptEdit | null,
  saved: boolean,
): ReadonlyArray<KeptDroppedPrompt> {
  if (edit === null) return prompts;
  const key = droppedPromptEditKey(edit);
  const present = prompts.find((entry) => droppedPromptEditKey(entry) === key);
  if (present === undefined) return [...prompts, { ...edit, saved }];
  if (present.saved || !saved) return prompts;
  return prompts.map((entry) => (entry === present ? { ...entry, saved } : entry));
}

/** Filters without a new array when nothing goes, so an unchanged state keeps its identity. */
function without<A>(entries: ReadonlyArray<A>, gone: (entry: A) => boolean): ReadonlyArray<A> {
  return entries.some(gone) ? entries.filter((entry) => !gone(entry)) : entries;
}

export function draftOf(kept: KeptConstitution, server: ConstitutionDraft): ConstitutionDraft {
  return kept.draft?.value ?? server;
}

function isDraftEdited({ draft }: KeptConstitution): boolean {
  return draft !== null && editedFields(draft.base, draft.value).length > 0;
}

/** True when a refused value waits for the user, in a field or in an alert. */
export function hasKeptEdits({ refused, waiting, values, droppedPrompts }: KeptConstitution) {
  return (
    refused.length + waiting.length + values.length > 0 || droppedPrompts.some(({ saved }) => saved)
  );
}

/** Moves the draft onto the server values. An edited field keeps its draft value. */
function rebaseDraft(kept: KeptConstitution, server: ConstitutionDraft): KeptConstitution {
  const { draft } = kept;
  if (draft === null || editedFields(draft.base, server).length === 0) return kept;
  const dropped = droppedPromptEdit(draft.base, server, draft.value);
  return {
    ...kept,
    draft: { base: server, value: rebaseConstitutionDraft(draft.base, server, draft.value) },
    droppedPrompts: addDroppedPrompt(kept.droppedPrompts, dropped, kept.refused.length > 0),
  };
}

/**
 * Follows the latest revision. A refused value that the server holds now is no failure any more.
 * Returns the same object when nothing changed.
 */
export function reconcileConstitution(
  kept: KeptConstitution,
  server: ConstitutionDraft,
): KeptConstitution {
  const rebased = rebaseDraft(kept, server);
  const isHeld = (edit: RefusedConstitutionEdit) => holdsConstitutionEdit(server, edit);
  const refused = without(rebased.refused, isHeld);
  const waiting = without(rebased.waiting, isHeld);
  const values = without(rebased.values, ({ field, draft }) => isSameField(field, draft, server));
  // A role change leaves the Role prompt behind, also when the server took the rest of the Save.
  const droppedPrompts = without(
    rebased.waiting
      .filter(isHeld)
      .reduce<ReadonlyArray<KeptDroppedPrompt>>(
        (prompts, { base, draft }) =>
          addDroppedPrompt(prompts, droppedPromptEdit(base, server, draft), true),
        rebased.droppedPrompts,
      ),
    ({ threadRole, customRoleId, text }) =>
      text === server.promptSnapshot &&
      threadRole === server.threadRole &&
      customRoleId === server.customRoleId,
  );
  return refused === rebased.refused &&
    waiting === rebased.waiting &&
    values === rebased.values &&
    droppedPrompts === rebased.droppedPrompts
    ? rebased
    : { ...rebased, refused, waiting, values, droppedPrompts };
}

/**
 * Puts the waiting edits into the draft, newest first. A field that differs from the server holds
 * other text and keeps it. The refused value then shows in an alert.
 */
export function takeWaitingEdits(
  kept: KeptConstitution,
  server: ConstitutionDraft,
): KeptConstitution {
  if (kept.waiting.length === 0) return kept;
  let value = draftOf(kept, server);
  let { values, droppedPrompts } = kept;
  const inDraft = new Set<number>();
  for (const edit of [...kept.waiting].sort((left, right) => right.id - left.id)) {
    const rebased = rebaseConstitutionDraft(edit.base, server, edit.draft);
    const dropped = droppedPromptEdit(edit.base, server, edit.draft);
    droppedPrompts = addDroppedPrompt(droppedPrompts, dropped, true);
    for (const field of editedFields(server, rebased)) {
      if (isSameField(field, value, server)) value = withField(field, rebased, value);
      if (isSameField(field, value, rebased)) inDraft.add(edit.id);
      else values = addValue(values, { editId: edit.id, field, draft: rebased });
    }
  }
  const refused = [...kept.refused, ...kept.waiting.filter(({ id }) => inDraft.has(id))];
  return { draft: { base: server, value }, refused, waiting: [], values, droppedPrompts };
}

export function editConstitutionDraft(
  kept: KeptConstitution,
  server: ConstitutionDraft,
  change: Partial<ConstitutionDraft>,
): KeptConstitution {
  const current = reconcileConstitution(kept, server);
  return { ...current, draft: { base: server, value: { ...draftOf(current, server), ...change } } };
}

/**
 * The new Save carries the refused values of the draft, so their old failures end here. The new
 * Save takes their place, so a switch before its reply still keeps their text.
 */
export function beginConstitutionSave(
  kept: KeptConstitution,
  sent: SentConstitutionEdit,
): KeptConstitution {
  if (kept.refused.length === 0) return kept;
  return { ...kept, refused: [{ ...sent, failure: { kind: "pending" } }] };
}

export function keepRefusedEdit(
  kept: KeptConstitution,
  edit: RefusedConstitutionEdit,
): KeptConstitution {
  return {
    ...kept,
    refused: without(kept.refused, ({ id }) => id === edit.id),
    waiting: [...kept.waiting, edit],
  };
}

/** Names the result of the read after a lost reply. */
export function setRefusedFailure(
  kept: KeptConstitution,
  id: number,
  failure: SaveFailure,
): KeptConstitution {
  const update = (edit: RefusedConstitutionEdit) => (edit.id === id ? { ...edit, failure } : edit);
  return { ...kept, refused: kept.refused.map(update), waiting: kept.waiting.map(update) };
}

export function isEditKept({ refused, waiting, values }: KeptConstitution, id: number): boolean {
  return (
    [...refused, ...waiting].some((edit) => edit.id === id) ||
    values.some(({ editId }) => editId === id)
  );
}

/**
 * Ends a Save that the server took. The newer text won in each field it wrote, so an older waiting
 * edit gives up that field and shows its value in an alert.
 */
export function settleSavedEdit(
  kept: KeptConstitution,
  sent: SentConstitutionEdit,
  saved: ConstitutionDraft,
): KeptConstitution {
  const written = sentFields(sent);
  const isSent = ({ id }: RefusedConstitutionEdit) => id === sent.id;
  let { values } = kept;
  const waiting = without(kept.waiting, isSent).map((edit) => {
    if (edit.id > sent.id) return edit;
    let { draft } = edit;
    for (const field of written) {
      if (isSameField(field, edit.base, edit.draft)) continue;
      values = addValue(values, { editId: edit.id, field, draft: edit.draft });
      draft = withField(field, edit.base, draft);
    }
    return { ...edit, draft };
  });
  const rebased = rebaseDraft({ ...kept, refused: without(kept.refused, isSent) }, saved);
  const value = written
    .filter((field) => isSameField(field, sent.draft, draftOf(rebased, saved)))
    .reduce((into, field) => withField(field, saved, into), draftOf(rebased, saved));
  const droppedPrompts = addDroppedPrompt(
    rebased.droppedPrompts,
    droppedPromptEdit(sent.base, saved, sent.draft),
    true,
  );
  const settled = {
    ...rebased,
    draft: { base: saved, value },
    waiting: waiting.filter((edit) => editedFields(edit.base, edit.draft).length > 0),
    values,
    droppedPrompts,
  };
  return reconcileConstitution(settled, saved);
}

/** Revert drops the draft. Text in an alert stays until its dismiss. */
export function revertConstitutionDraft(kept: KeptConstitution): KeptConstitution {
  return { ...kept, draft: null, refused: [] };
}

/** The last drawer of the thread is gone. Only a draft with a refused Save stays. */
export function leaveConstitution(kept: KeptConstitution): KeptConstitution {
  if (kept.refused.length > 0 && isDraftEdited(kept)) return kept;
  return {
    ...kept,
    draft: null,
    refused: [],
    droppedPrompts: without(kept.droppedPrompts, ({ saved }) => !saved),
  };
}

/** The failure of the newest Save in the draft. */
export function newestFailure({ refused }: KeptConstitution): RefusedConstitutionEdit | null {
  return refused.reduce<RefusedConstitutionEdit | null>(
    (newest, edit) => (newest === null || edit.id > newest.id ? edit : newest),
    null,
  );
}

/** Each refused value, for a drawer whose fields are off. */
export function listKeptValues(
  kept: KeptConstitution,
  server: ConstitutionDraft | null,
): ReadonlyArray<KeptConstitutionValue> {
  const drafts = [
    ...(kept.draft !== null && kept.refused.length > 0
      ? [{ id: null, base: kept.draft.base, draft: kept.draft.value }]
      : []),
    ...kept.waiting,
  ];
  return drafts
    .flatMap(({ id, base, draft }) =>
      editedFields(base, draft)
        .filter((field) => server === null || !isSameField(field, draft, server))
        .map((field) => ({ editId: id, field, draft })),
    )
    .reduce(addValue, kept.values);
}

export function dismissKeptValue(
  kept: KeptConstitution,
  value: KeptConstitutionValue,
): KeptConstitution {
  const key = keptValueKey(value);
  const values = without(kept.values, (entry) => keptValueKey(entry) === key);
  const drop = (base: ConstitutionDraft, draft: ConstitutionDraft) =>
    isSameField(value.field, draft, value.draft) ? withField(value.field, base, draft) : draft;
  if (value.editId === null && kept.draft !== null) {
    const { base } = kept.draft;
    const next = { ...kept, values, draft: { base, value: drop(base, kept.draft.value) } };
    return isDraftEdited(next) ? next : { ...next, refused: [] };
  }
  const waiting = kept.waiting
    .map((edit) =>
      edit.id === value.editId ? { ...edit, draft: drop(edit.base, edit.draft) } : edit,
    )
    .filter((edit) => editedFields(edit.base, edit.draft).length > 0);
  return { ...kept, values, waiting };
}

/** Keeps a Role prompt that a role choice removed until the user dismisses it. */
export function keepDroppedPrompt(
  kept: KeptConstitution,
  edit: DroppedPromptEdit,
): KeptConstitution {
  return { ...kept, droppedPrompts: addDroppedPrompt(kept.droppedPrompts, edit, true) };
}

export function dismissDroppedPrompt(
  kept: KeptConstitution,
  edit: DroppedPromptEdit,
): KeptConstitution {
  const key = droppedPromptEditKey(edit);
  return {
    ...kept,
    droppedPrompts: without(kept.droppedPrompts, (entry) => droppedPromptEditKey(entry) === key),
  };
}

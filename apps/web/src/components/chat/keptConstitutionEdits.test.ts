import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import type { ConstitutionDraft } from "@deva/client-runtime/state/thread-constitution";

import {
  beginConstitutionSave,
  dismissDroppedPrompt,
  dismissKeptValue,
  draftOf,
  editConstitutionDraft,
  hasKeptEdits,
  holdsConstitutionEdit,
  isEditKept,
  keepRefusedEdit,
  keptConstitutionAtom,
  leaveConstitution,
  listKeptValues,
  newestFailure,
  NOTHING_KEPT,
  reconcileConstitution,
  revertConstitutionDraft,
  setRefusedFailure,
  settleSavedEdit,
  takeWaitingEdits,
  type RefusedConstitutionEdit,
  type SaveFailure,
} from "@deva/client-runtime/state/kept-constitution-edits";

const base: ConstitutionDraft = {
  standingAuthority: "ask-first",
  threadRole: "worker",
  customRoleId: undefined,
  ownerScope: null,
  stakeholders: [],
  promptSnapshot: "Worker prompt.",
  threadDoc: "Saved.",
};
const reviewer: ConstitutionDraft = {
  ...base,
  threadRole: "reviewer",
  promptSnapshot: "Reviewer prompt.",
};
const failure: SaveFailure = { kind: "error", message: "Refused." };
const PROMPT_EDIT = { threadRole: "worker", customRoleId: undefined, text: "Edited." } as const;

const edit = (id: number, changes: Partial<ConstitutionDraft>): RefusedConstitutionEdit => ({
  id,
  base,
  draft: { ...base, ...changes },
  failure,
});

const keep = (...edits: ReadonlyArray<RefusedConstitutionEdit>) =>
  edits.reduce(keepRefusedEdit, NOTHING_KEPT);

const taken = (...edits: ReadonlyArray<RefusedConstitutionEdit>) =>
  takeWaitingEdits(keep(...edits), base);

const shown = (values: ReturnType<typeof listKeptValues>) =>
  values.map(({ field, draft }) => [field, field === "role" ? draft.threadRole : draft[field]]);

describe("takeWaitingEdits", () => {
  it("rebases the refused edit onto the current revision", () => {
    const server = { ...base, standingAuthority: "autonomous" as const };
    const refused = edit(1, { threadDoc: "Refused." });
    const kept = takeWaitingEdits(keep(refused), server);
    expect(draftOf(kept, server)).toEqual({ ...server, threadDoc: "Refused." });
    expect(kept.refused).toEqual([refused]);
    expect(takeWaitingEdits(kept, server)).toBe(kept);
  });

  it("keeps other text and moves the refused text to a value", () => {
    const typed = editConstitutionDraft(NOTHING_KEPT, base, { threadDoc: "Newer." });
    const refused = edit(1, { threadDoc: "Refused.", standingAuthority: "autonomous" });
    const kept = takeWaitingEdits(keepRefusedEdit(typed, refused), base);
    expect(draftOf(kept, base)).toEqual({
      ...base,
      threadDoc: "Newer.",
      standingAuthority: "autonomous",
    });
    expect(shown(kept.values)).toEqual([["threadDoc", "Refused."]]);
    expect(kept.refused).toEqual([refused]);
  });

  it("follows the newer Save when an older one only gives a value", () => {
    const newer = edit(2, { threadDoc: "Second." });
    const kept = takeWaitingEdits(
      keepRefusedEdit(taken(newer), edit(1, { threadDoc: "First." })),
      base,
    );
    expect(kept.refused).toEqual([newer]);
    expect(shown(kept.values)).toEqual([["threadDoc", "First."]]);
    expect(leaveConstitution(kept)).toBe(kept);
  });

  it.each([
    [1, 2],
    [2, 1],
  ])("gives the field to the newest of two edits, kept in the order %i, %i", (...order) => {
    const texts = ["", "First.", "Second."];
    const kept = taken(...order.map((id) => edit(id, { threadDoc: texts[id]! })));
    expect(draftOf(kept, base).threadDoc).toBe("Second.");
    expect(newestFailure(kept)?.id).toBe(2);
    expect(shown(kept.values)).toEqual([["threadDoc", "First."]]);
  });

  it("reports a Role prompt edit whose role changed", () => {
    const kept = takeWaitingEdits(keep(edit(1, { promptSnapshot: "Edited." })), reviewer);
    expect(draftOf(kept, reviewer)).toEqual(reviewer);
    expect(kept.refused).toEqual([]);
    expect(kept.droppedPrompts).toEqual([{ ...PROMPT_EDIT, saved: true }]);
  });

  it("keeps a cleared field", () => {
    const kept = taken(edit(1, { threadDoc: "" }));
    expect(draftOf(kept, base).threadDoc).toBe("");
    expect(newestFailure(kept)?.id).toBe(1);
  });
});

describe("reconcileConstitution", () => {
  it("returns the same object when nothing changed", () => {
    const kept = keepRefusedEdit(
      taken(edit(1, { threadDoc: "Refused." })),
      edit(2, {
        threadDoc: "Second.",
      }),
    );
    expect(reconcileConstitution(kept, { ...base })).toBe(kept);
    expect(reconcileConstitution(NOTHING_KEPT, reviewer)).toBe(NOTHING_KEPT);
  });

  it("ends each failure and value that the server holds", () => {
    const server = { ...base, threadDoc: "First." };
    const kept = taken(edit(2, { threadDoc: "Second." }), edit(1, { threadDoc: "First." }));
    const next = reconcileConstitution(kept, server);
    expect(next.values).toEqual([]);
    expect(newestFailure(next)?.id).toBe(2);
    expect(
      hasKeptEdits(reconcileConstitution(keep(edit(1, { threadDoc: "First." })), server)),
    ).toBe(false);
  });

  it.each([
    ["in the draft", (refused: RefusedConstitutionEdit) => taken(refused)],
    ["before a drawer took it", (refused: RefusedConstitutionEdit) => keep(refused)],
  ])("keeps a Role prompt edit that the held role change left behind, %s", (_, state) => {
    const refused = edit(1, { threadRole: "reviewer", promptSnapshot: "Edited." });
    const kept = reconcileConstitution(state(refused), reviewer);
    expect(newestFailure(kept)).toBeNull();
    expect(kept.droppedPrompts).toEqual([{ ...PROMPT_EDIT, saved: true }]);
    expect(leaveConstitution(kept).droppedPrompts).toHaveLength(1);
  });
});

describe("leaveConstitution", () => {
  it("keeps the text that the user typed after the refusal", () => {
    const kept = editConstitutionDraft(taken(edit(1, { threadDoc: "Refused." })), base, {
      threadDoc: "Refused and more.",
    });
    expect(leaveConstitution(kept)).toBe(kept);
  });

  it("drops a draft that no Save covered, with its dropped Role prompt", () => {
    const typed = editConstitutionDraft(NOTHING_KEPT, base, {
      threadDoc: "Typed.",
      promptSnapshot: "Edited.",
    });
    const kept = reconcileConstitution(typed, reviewer);
    expect(kept.droppedPrompts).toEqual([{ ...PROMPT_EDIT, saved: false }]);
    expect(hasKeptEdits(kept)).toBe(false);
    expect(leaveConstitution(kept)).toEqual(NOTHING_KEPT);
  });

  it("drops a refused draft that the user typed back to the server text", () => {
    const kept = editConstitutionDraft(taken(edit(1, { threadDoc: "Refused." })), base, {
      threadDoc: base.threadDoc,
    });
    expect(leaveConstitution(kept)).toEqual(NOTHING_KEPT);
  });
});

describe("settleSavedEdit", () => {
  const saved = (changes: Partial<ConstitutionDraft>) => ({ ...base, ...changes });

  it("drops the saved edit and leaves the others", () => {
    const later = edit(3, { threadDoc: "Later." });
    const sent = edit(2, { threadDoc: "Saved now." });
    const kept = settleSavedEdit(keep(sent, later), sent, sent.draft);
    expect(kept.waiting).toEqual([later]);
    expect(isEditKept(kept, 2)).toBe(false);
  });

  it("moves the text of an older edit in the same field to a value", () => {
    const kept = keep(edit(1, { threadDoc: "Refused.", standingAuthority: "autonomous" }));
    const next = settleSavedEdit(
      kept,
      edit(2, { threadDoc: "Newer." }),
      saved({ threadDoc: "Newer." }),
    );
    expect(shown(next.values)).toEqual([["threadDoc", "Refused."]]);
    expect(next.waiting).toEqual([edit(1, { standingAuthority: "autonomous" })]);
  });

  it("keeps nothing when the newer Save sent the same text", () => {
    const sent = edit(2, { threadDoc: "Same." });
    const kept = settleSavedEdit(keep(edit(1, { threadDoc: "Same." })), sent, sent.draft);
    expect(hasKeptEdits(kept)).toBe(false);
  });

  it("keeps text that came into the draft while the Save ran", () => {
    const sent = edit(1, { threadDoc: "Sent." });
    const typed = editConstitutionDraft(NOTHING_KEPT, base, {
      threadDoc: "Sent.",
      standingAuthority: "autonomous",
    });
    const kept = settleSavedEdit(typed, sent, sent.draft);
    expect(draftOf(kept, sent.draft)).toEqual({ ...sent.draft, standingAuthority: "autonomous" });
  });

  it("takes the text of the server when it differs from the sent text", () => {
    const sent = edit(1, { threadDoc: "Sent.  " });
    const typed = editConstitutionDraft(NOTHING_KEPT, base, sent.draft);
    const kept = settleSavedEdit(typed, sent, saved({ threadDoc: "Sent." }));
    expect(draftOf(kept, base).threadDoc).toBe("Sent.");
  });

  it("keeps the Role prompt edit that a role change did not send", () => {
    const sent = edit(1, { threadRole: "reviewer", promptSnapshot: "Edited." });
    expect(settleSavedEdit(NOTHING_KEPT, sent, reviewer).droppedPrompts).toEqual([
      { ...PROMPT_EDIT, saved: true },
    ]);
  });
});

describe("a new Save, its failure and Revert", () => {
  it("ends the old failures and names the result of a read", () => {
    const sent = edit(2, { threadDoc: "Refused." });
    expect(beginConstitutionSave(NOTHING_KEPT, sent)).toBe(NOTHING_KEPT);
    const kept = beginConstitutionSave(taken(edit(1, { threadDoc: "Refused." })), sent);
    expect(kept.refused).toEqual([{ ...sent, failure: { kind: "pending" } }]);
    expect(leaveConstitution(kept)).toBe(kept);
    expect(takeWaitingEdits(keepRefusedEdit(kept, sent), base).refused).toEqual([sent]);
    expect(hasKeptEdits(settleSavedEdit(kept, sent, sent.draft))).toBe(false);
    const checked = setRefusedFailure(keep(edit(2, {}), edit(3, {})), 2, { kind: "unknown" });
    expect(checked.waiting.map(({ failure }) => failure.kind)).toEqual(["unknown", "error"]);
  });

  it("drops the draft on Revert and leaves the values", () => {
    const kept = taken(edit(1, { threadDoc: "First." }), edit(2, { threadDoc: "Second." }));
    const reverted = revertConstitutionDraft(kept);
    expect(draftOf(reverted, base)).toBe(base);
    expect(reverted.values).toBe(kept.values);
  });
});

describe("holdsConstitutionEdit", () => {
  it("compares only the fields that the Save sent", () => {
    const sent = edit(1, { threadDoc: "Sent." });
    expect(holdsConstitutionEdit({ ...reviewer, threadDoc: "Sent." }, sent)).toBe(true);
    expect(holdsConstitutionEdit(base, sent)).toBe(false);
  });

  it("ignores a Role prompt edit that a role change hides", () => {
    const sent = edit(1, { threadRole: "reviewer", promptSnapshot: "Edited." });
    expect(holdsConstitutionEdit(reviewer, sent)).toBe(true);
  });
});

describe("listKeptValues and the dismissals", () => {
  const refused = edit(1, { threadRole: "reviewer", threadDoc: "Refused." });

  it.each([
    ["waiting", keep(refused)],
    ["in the draft", taken(refused)],
  ])("lists and dismisses each refused value while the fields are off: %s", (_, kept) => {
    const values = listKeptValues(kept, base);
    expect(shown(values)).toEqual([
      ["role", "reviewer"],
      ["threadDoc", "Refused."],
    ]);
    expect(listKeptValues(kept, null)).toHaveLength(2);
    const rest = dismissKeptValue(kept, values[0]!);
    expect(shown(listKeptValues(rest, base))).toEqual([["threadDoc", "Refused."]]);
    const empty = dismissKeptValue(rest, values[1]!);
    expect(listKeptValues(empty, base)).toEqual([]);
    expect(hasKeptEdits(empty)).toBe(false);
  });

  it("leaves the draft alone when the user dismisses the older text of its field", () => {
    const kept = taken(edit(1, { threadDoc: "First." }), edit(2, { threadDoc: "Second." }));
    const next = dismissKeptValue(kept, kept.values[0]!);
    expect(next.values).toEqual([]);
    expect(draftOf(next, base).threadDoc).toBe("Second.");
  });

  it("dismisses a dropped Role prompt edit", () => {
    const kept = takeWaitingEdits(keep(edit(1, { promptSnapshot: "Edited." })), reviewer);
    expect(dismissDroppedPrompt(kept, { ...PROMPT_EDIT }).droppedPrompts).toEqual([]);
  });
});

describe("keptConstitutionAtom", () => {
  it("holds the edit per key without a reader", () => {
    // The registry removes a node without a reader in a task. This one runs each task at once.
    const registry = AtomRegistry.make({
      scheduleTask: (task) => {
        task();
        return () => {};
      },
    });
    registry.set(keptConstitutionAtom("env-a:thread"), keep(edit(1, { threadDoc: "Refused." })));
    expect(registry.get(keptConstitutionAtom("env-a:thread")).waiting).toHaveLength(1);
    expect(registry.get(keptConstitutionAtom("env-b:thread"))).toBe(NOTHING_KEPT);
    registry.dispose();
  });
});

import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import type { ConstitutionDraft } from "@deva/client-runtime/state/thread-constitution";

import {
  dismissDroppedPrompt,
  dismissKeptValue,
  followRefusedDraft,
  forgetKeptEdit,
  holdsConstitutionEdit,
  keepRefusedEdit,
  keptConstitutionAtom,
  listKeptValues,
  NOTHING_KEPT,
  restoreKeptEdits,
  settleSavedEdit,
  type KeptConstitutionEdit,
  type SaveFailure,
} from "./keptConstitutionEdits";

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
const unknown: SaveFailure = { kind: "unknown" };

const edit = (
  id: number,
  changes: Partial<ConstitutionDraft>,
  overrides: Partial<KeptConstitutionEdit> = {},
): KeptConstitutionEdit => ({ id, base, draft: { ...base, ...changes }, failure, ...overrides });

const keep = (...edits: ReadonlyArray<KeptConstitutionEdit>) =>
  edits.reduce(keepRefusedEdit, NOTHING_KEPT);

const shown = (values: ReturnType<typeof listKeptValues>) =>
  values.map(({ field, draft }) => [field, field === "role" ? draft.threadRole : draft[field]]);

describe("restoreKeptEdits", () => {
  it("rebases the refused edit onto the current revision and keeps it", () => {
    const server = { ...base, standingAuthority: "autonomous" as const };
    const kept = keep(edit(1, { threadDoc: "Refused." }));
    const result = restoreKeptEdits(kept, server, server);
    expect(result.draft).toEqual({ ...server, threadDoc: "Refused." });
    expect(result.edit).toEqual({ id: 1, base: server, draft: result.draft, failure });
    expect(result.kept).toEqual({ ...NOTHING_KEPT, edits: [result.edit] });
    expect(restoreKeptEdits(result.kept, server, server).draft).toEqual(result.draft);
    expect(kept.edits[0]?.base).toBe(base);
  });

  it("keeps newer text and moves the refused text to a value", () => {
    const current = { ...base, threadDoc: "Newer." };
    const kept = keep(edit(1, { threadDoc: "Refused.", standingAuthority: "autonomous" }));
    const result = restoreKeptEdits(kept, base, current);
    expect(result.draft).toEqual({ ...current, standingAuthority: "autonomous" });
    expect(shown(result.kept.values)).toEqual([["threadDoc", "Refused."]]);
    expect(result.edit?.id).toBe(1);
  });

  it("restores nothing when only newer text is in the fields", () => {
    const current = { ...base, threadDoc: "Newer." };
    const result = restoreKeptEdits(keep(edit(1, { threadDoc: "Refused." })), base, current);
    expect(result.draft).toBe(current);
    expect(result.edit).toBeNull();
    expect(result.kept.edits).toEqual([]);
    expect(result.kept.values).toHaveLength(1);
  });

  it("shows no value for a draft that still holds the refused text", () => {
    const current = { ...base, threadDoc: "Refused." };
    const result = restoreKeptEdits(keep(edit(1, { threadDoc: "Refused." })), base, current);
    expect(result.draft).toBe(current);
    expect(result.edit?.id).toBe(1);
    expect(result.kept.values).toEqual([]);
  });

  it.each([
    [1, 2],
    [2, 1],
  ])("gives the field to the newest of two edits, kept in the order %i, %i", (...order) => {
    const texts = ["", "First.", "Second."];
    const kept = keep(...order.map((id) => edit(id, { threadDoc: texts[id]! })));
    const result = restoreKeptEdits(kept, base, base);
    expect(result.draft.threadDoc).toBe("Second.");
    expect(result.edit?.id).toBe(2);
    expect(shown(result.kept.values)).toEqual([["threadDoc", "First."]]);
  });

  it("restores nothing that the server already holds", () => {
    const server = { ...base, threadDoc: "Refused." };
    const result = restoreKeptEdits(keep(edit(1, { threadDoc: "Refused." })), server, server);
    expect(result).toEqual({ draft: server, kept: NOTHING_KEPT, edit: null });
  });

  it("reports a Role prompt edit whose role changed", () => {
    const kept = keep(edit(1, { promptSnapshot: "Edited." }));
    const result = restoreKeptEdits(kept, reviewer, reviewer);
    expect(result.draft).toBe(reviewer);
    expect(result.edit).toBeNull();
    expect(result.kept.droppedPrompts).toEqual([
      { threadRole: "worker", customRoleId: undefined, text: "Edited." },
    ]);
  });

  it("keeps a cleared field", () => {
    const result = restoreKeptEdits(keep(edit(1, { threadDoc: "" })), base, base);
    expect(result.draft.threadDoc).toBe("");
    expect(result.edit?.id).toBe(1);
  });
});

describe("followRefusedDraft", () => {
  const first = edit(1, { threadDoc: "Refused." });

  it("follows the text that the user types after the refusal", () => {
    const next = edit(1, { threadDoc: "Refused and more." });
    expect(followRefusedDraft(keep(first), next, []).edits).toEqual([next]);
  });

  it("returns the same object when nothing changed", () => {
    const kept = keep(first);
    expect(followRefusedDraft(kept, { ...first, base: { ...base } }, [])).toBe(kept);
  });

  it("forgets the edit when the draft equals the server, and follows it again later", () => {
    const empty = followRefusedDraft(keep(first), edit(1, {}), []);
    expect(empty.edits).toEqual([]);
    expect(followRefusedDraft(empty, first, []).edits).toEqual([first]);
  });

  it("keeps a dropped Role prompt edit once", () => {
    const dropped = { threadRole: "worker", customRoleId: undefined, text: "Edited." } as const;
    const kept = followRefusedDraft(NOTHING_KEPT, edit(1, {}), [dropped]);
    expect(kept.droppedPrompts).toEqual([dropped]);
    expect(followRefusedDraft(kept, edit(1, {}), [dropped])).toBe(kept);
    expect(dismissDroppedPrompt(kept, { ...dropped }).droppedPrompts).toEqual([]);
  });
});

describe("settleSavedEdit", () => {
  it("drops the saved edit and leaves the others", () => {
    const later = edit(3, { threadDoc: "Later." });
    const kept = keep(edit(2, { threadDoc: "Saved now." }), later);
    expect(settleSavedEdit(kept, edit(2, { threadDoc: "Saved now." })).edits).toEqual([later]);
  });

  it("moves the text of an older edit in the same field to a value", () => {
    const kept = keep(edit(1, { threadDoc: "Refused.", standingAuthority: "autonomous" }));
    const next = settleSavedEdit(kept, edit(2, { threadDoc: "Newer." }));
    expect(shown(next.values)).toEqual([["threadDoc", "Refused."]]);
    expect(next.edits).toEqual([edit(1, { standingAuthority: "autonomous" })]);
  });

  it("keeps no value when the newer Save sent the same text", () => {
    const kept = keep(edit(1, { threadDoc: "Same." }));
    expect(settleSavedEdit(kept, edit(2, { threadDoc: "Same." }))).toEqual(NOTHING_KEPT);
  });
});

describe("holdsConstitutionEdit", () => {
  it("compares only the fields that the Save sent", () => {
    const sent = edit(1, { threadDoc: "Sent." }, { failure: unknown });
    expect(holdsConstitutionEdit({ ...reviewer, threadDoc: "Sent." }, sent)).toBe(true);
    expect(holdsConstitutionEdit(base, sent)).toBe(false);
  });

  it("ignores a Role prompt edit that a role change hides", () => {
    const sent = edit(1, { threadRole: "reviewer", promptSnapshot: "Edited." });
    expect(holdsConstitutionEdit(reviewer, sent)).toBe(true);
  });
});

describe("listKeptValues and dismissKeptValue", () => {
  it("lists each refused value for a drawer whose fields are off", () => {
    const kept = keep(edit(1, { threadRole: "reviewer", threadDoc: "Refused." }));
    expect(shown(listKeptValues(kept, base))).toEqual([
      ["role", "reviewer"],
      ["threadDoc", "Refused."],
    ]);
    expect(shown(listKeptValues(kept, { ...base, threadDoc: "Refused." }))).toEqual([
      ["role", "reviewer"],
    ]);
    expect(listKeptValues(kept, null)).toHaveLength(2);
  });

  it("dismisses one value of an edit and keeps the rest", () => {
    const kept = keep(edit(1, { threadRole: "reviewer", threadDoc: "Refused." }));
    const [role, doc] = listKeptValues(kept, base);
    const rest = dismissKeptValue(kept, role!);
    expect(shown(listKeptValues(rest, base))).toEqual([["threadDoc", "Refused."]]);
    expect(dismissKeptValue(rest, doc!)).toEqual(NOTHING_KEPT);
  });

  it("leaves a restored edit alone when the user dismisses the older text of its field", () => {
    const kept = restoreKeptEdits(
      keep(edit(1, { threadDoc: "First." }), edit(2, { threadDoc: "Second." })),
      base,
      base,
    ).kept;
    const next = dismissKeptValue(kept, kept.values[0]!);
    expect(next.values).toEqual([]);
    expect(next.edits.map(({ draft }) => draft.threadDoc)).toEqual(["Second."]);
  });
});

describe("keptConstitutionAtom", () => {
  it("replaces an edit with the same id and forgets it", () => {
    const next = edit(1, { threadDoc: "Again." });
    const kept = keep(edit(1, { threadDoc: "Refused." }), next);
    expect(kept.edits).toEqual([next]);
    expect(forgetKeptEdit(kept, 1)).toEqual(NOTHING_KEPT);
    expect(forgetKeptEdit(kept, 9)).toBe(kept);
  });

  it("holds the edit per key without a reader", () => {
    // The registry removes a node without a reader in a task. This one runs each task at once.
    const registry = AtomRegistry.make({
      scheduleTask: (task) => {
        task();
        return () => {};
      },
    });
    registry.set(keptConstitutionAtom("env-a:thread"), keep(edit(1, { threadDoc: "Refused." })));
    expect(registry.get(keptConstitutionAtom("env-a:thread")).edits).toHaveLength(1);
    expect(registry.get(keptConstitutionAtom("env-b:thread"))).toBe(NOTHING_KEPT);
    registry.dispose();
  });
});

import { describe, expect, it } from "vite-plus/test";
import type { ConstitutionDraft } from "@deva/client-runtime/state/thread-constitution";

import {
  addDroppedPromptEdit,
  droppedPromptEdit,
  rebaseConstitutionDraft,
} from "./rebaseConstitutionDraft";

const previous: ConstitutionDraft = {
  standingAuthority: "ask-first",
  threadRole: "worker",
  customRoleId: undefined,
  ownerScope: null,
  stakeholders: [],
  promptSnapshot: "Old prompt.",
  threadDoc: "Saved doc.",
};

const next: ConstitutionDraft = {
  standingAuthority: "act-and-log",
  threadRole: "reviewer",
  customRoleId: "release-orch",
  ownerScope: { kind: "repo", target: "server-owned" } as ConstitutionDraft["ownerScope"],
  stakeholders: [{ ownerThreadId: "owner-server", orchMergeMode: "autonomous" }] as never,
  promptSnapshot: "New prompt.",
  threadDoc: "Server doc.",
};

const sameRoleNext: ConstitutionDraft = {
  ...next,
  threadRole: previous.threadRole,
  customRoleId: previous.customRoleId,
};

const scope = { kind: "product", target: "local-scope" } as ConstitutionDraft["ownerScope"];
const stakeholders = [
  { ownerThreadId: "owner-local", orchMergeMode: "report_to_owner" },
] as unknown as ConstitutionDraft["stakeholders"];

describe("rebaseConstitutionDraft", () => {
  it("takes every field from the next base when the draft is clean", () => {
    expect(rebaseConstitutionDraft(previous, next, { ...previous })).toEqual(next);
  });

  it("returns a new object and leaves the inputs unchanged", () => {
    const draft = { ...previous, threadDoc: "Local doc." };
    const result = rebaseConstitutionDraft(previous, next, draft);
    expect(result).not.toBe(draft);
    expect(draft).toEqual({ ...previous, threadDoc: "Local doc." });
    expect(next.threadDoc).toBe("Server doc.");
  });

  it.each<{
    readonly name: string;
    readonly edit: Partial<ConstitutionDraft>;
    readonly next: ConstitutionDraft;
  }>([
    { name: "Instructions", edit: { threadDoc: "Local doc." }, next },
    { name: "Instructions cleared to empty text", edit: { threadDoc: "" }, next },
    { name: "standing authority", edit: { standingAuthority: "autonomous" }, next },
    { name: "owner scope set from null", edit: { ownerScope: scope }, next },
    { name: "stakeholders added", edit: { stakeholders }, next },
    { name: "Role prompt", edit: { promptSnapshot: "Local prompt." }, next: sameRoleNext },
  ])("keeps a local edit of $name and takes the other fields from the next base", (row) => {
    const { edit, next } = row;
    const result = rebaseConstitutionDraft(previous, next, { ...previous, ...edit });
    expect(result).toEqual({ ...next, ...edit });
  });

  it("keeps an owner scope cleared back to null", () => {
    const base = { ...previous, ownerScope: scope };
    const result = rebaseConstitutionDraft(base, next, { ...base, ownerScope: null });
    expect(result.ownerScope).toBeNull();
    expect(result.threadDoc).toBe("Server doc.");
  });

  it("keeps a stakeholder list emptied to an array", () => {
    const base = { ...previous, stakeholders };
    const result = rebaseConstitutionDraft(base, next, { ...base, stakeholders: [] });
    expect(result.stakeholders).toEqual([]);
  });

  it("keeps a role selection as one pair and takes the prompt from the next base", () => {
    const result = rebaseConstitutionDraft(previous, next, {
      ...previous,
      threadRole: "orch",
      customRoleId: "other-orch",
    });
    expect(result).toEqual({ ...next, threadRole: "orch", customRoleId: "other-orch" });
  });

  it("keeps a custom role id change on the same base role", () => {
    const result = rebaseConstitutionDraft(previous, next, {
      ...previous,
      customRoleId: "release-orch",
    });
    expect(result.threadRole).toBe("worker");
    expect(result.customRoleId).toBe("release-orch");
  });

  it("keeps a Role prompt edit made before a role change", () => {
    const result = rebaseConstitutionDraft(previous, sameRoleNext, {
      ...previous,
      threadRole: "orch",
      promptSnapshot: "Local prompt.",
    });
    expect(result.promptSnapshot).toBe("Local prompt.");
    expect(result.threadRole).toBe("orch");
  });

  it("takes the next base for a field the user edited back to the previous value", () => {
    const result = rebaseConstitutionDraft(previous, next, {
      ...previous,
      threadDoc: previous.threadDoc,
    });
    expect(result.threadDoc).toBe("Server doc.");
  });

  const everyFieldEdited: ConstitutionDraft = {
    standingAuthority: "autonomous",
    threadRole: "orch",
    customRoleId: "other-orch",
    ownerScope: scope,
    stakeholders,
    promptSnapshot: "Local prompt.",
    threadDoc: "Local doc.",
  };

  it("keeps every edited field together", () => {
    const next = sameRoleNext;
    const draft = everyFieldEdited;
    expect(rebaseConstitutionDraft(previous, next, draft)).toEqual(draft);
  });

  it("keeps every edited field except the Role prompt when the role pair changed", () => {
    const draft = everyFieldEdited;
    expect(rebaseConstitutionDraft(previous, next, draft)).toEqual({
      ...draft,
      promptSnapshot: next.promptSnapshot,
    });
  });

  it.each<{ readonly name: string; readonly pair: Partial<ConstitutionDraft> }>([
    { name: "threadRole", pair: { threadRole: "reviewer" } },
    { name: "customRoleId", pair: { customRoleId: "release-worker" } },
  ])("drops a Role prompt edit when only $name changed", ({ pair }) => {
    const draft = { ...previous, promptSnapshot: "Local prompt." };
    const changed = { ...sameRoleNext, ...pair };
    expect(rebaseConstitutionDraft(previous, changed, draft)).toEqual(changed);
    expect(droppedPromptEdit(previous, changed, draft)).toEqual({
      threadRole: "worker",
      customRoleId: undefined,
      text: "Local prompt.",
    });
  });
});

describe("droppedPromptEdit", () => {
  it.each([
    { name: "the role pair is the same", base: sameRoleNext, promptSnapshot: "Local prompt." },
    { name: "the prompt has no edit", base: next, promptSnapshot: previous.promptSnapshot },
    { name: "the edit equals the new prompt", base: next, promptSnapshot: next.promptSnapshot },
  ])("reports nothing when $name", ({ base, promptSnapshot }) => {
    expect(droppedPromptEdit(previous, base, { ...previous, promptSnapshot })).toBeNull();
  });

  it("keeps an earlier dropped edit and adds an equal one only once", () => {
    const first = { threadRole: "worker", customRoleId: undefined, text: "First." } as const;
    const second = { threadRole: "reviewer", customRoleId: undefined, text: "Second." } as const;
    const both = addDroppedPromptEdit(addDroppedPromptEdit([], "a", first), "a", second);
    expect(both).toEqual([
      { ...first, threadKey: "a" },
      { ...second, threadKey: "a" },
    ]);
    expect(addDroppedPromptEdit(both, "a", { ...first })).toEqual(both);
  });
});

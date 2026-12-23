import { describe, expect, it } from "vite-plus/test";
import type { ConstitutionDraft } from "@deva/client-runtime/state/thread-constitution";

import { rebaseConstitutionDraft } from "./rebaseConstitutionDraft";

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

  it.each<{ readonly name: string; readonly edit: Partial<ConstitutionDraft> }>([
    { name: "Instructions", edit: { threadDoc: "Local doc." } },
    { name: "Instructions cleared to empty text", edit: { threadDoc: "" } },
    { name: "standing authority", edit: { standingAuthority: "autonomous" } },
    { name: "owner scope set from null", edit: { ownerScope: scope } },
    { name: "stakeholders added", edit: { stakeholders } },
    { name: "Role prompt", edit: { promptSnapshot: "Local prompt." } },
  ])("keeps a local edit of $name and takes the other fields from the next base", ({ edit }) => {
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
    const result = rebaseConstitutionDraft(previous, next, {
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

  it("keeps every edited field together", () => {
    const draft: ConstitutionDraft = {
      standingAuthority: "autonomous",
      threadRole: "orch",
      customRoleId: "other-orch",
      ownerScope: scope,
      stakeholders,
      promptSnapshot: "Local prompt.",
      threadDoc: "Local doc.",
    };
    expect(rebaseConstitutionDraft(previous, next, draft)).toEqual(draft);
  });
});

import { BUILTIN_ENVIRONMENT_TEMPLATES as roles, NonNegativeInt } from "@deva/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { constitutionRole, hasEditedPrompt, createRoleWriter } from "./constitutionRole.ts";

describe("Constitution role", () => {
  it.each(["plan", "research", "test", "diagnose"] as const)(
    "preserves the empty role for %s",
    (hierarchyRole) => {
      expect(constitutionRole({ ...roles.plan, hierarchyRole }, null)).toMatchObject({
        threadRole: "none",
        promptSnapshot: "",
      });
    },
  );
  it("ignores line endings and trailing space but preserves indentation and blank edits", () => {
    expect(hasEditedPrompt("one  \r\ntwo\t\n", "one\ntwo")).toBe(false);
    expect(hasEditedPrompt("  one", "one")).toBe(true);
    expect(hasEditedPrompt("", "one")).toBe(true);
  });

  it("sets the role and prompt together and retries only the tools with other pins intact", async () => {
    const update = vi.fn(async () => NonNegativeInt.make(2));
    const tools = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
    const write = createRoleWriter();
    const choice = constitutionRole(roles.owner, { threadRoleDefaultPrompts: { owner: "Lead." } });
    const request = {
      choice,
      revision: NonNegativeInt.make(1),
      overrides: { skills: { check: true } },
      update,
      tools,
    };
    const first = await write(request);
    expect(first.failed).toBe("tools");
    expect(update).toHaveBeenCalledWith({
      expectedRevision: 1,
      threadRole: "owner",
      customRoleId: null,
      promptSnapshot: "Lead.",
    });
    expect(await write({ ...request, toolsOnly: true })).toMatchObject({ failed: null });
    expect(update).toHaveBeenCalledTimes(1);
    expect(tools).toHaveBeenCalledTimes(2);
    expect(tools).toHaveBeenLastCalledWith({ templateId: "owner", skills: { check: true } });
  });

  it("stops on a refused revision and serializes quick choices against the previous reply", async () => {
    const update = vi
      .fn(async () => NonNegativeInt.make(2))
      .mockRejectedValueOnce(new Error("conflict"));
    const tools = vi.fn(async () => {});
    const write = createRoleWriter();
    const request = {
      choice: constitutionRole(roles.owner, null),
      revision: NonNegativeInt.make(1),
      update,
      tools,
    };
    expect((await write(request)).failed).toBe("constitution");
    expect(tools).not.toHaveBeenCalled();
    await Promise.all([
      write(request),
      write({
        ...request,
        choice: { ...constitutionRole(roles.review, null), promptSnapshot: "Keep this." },
      }),
    ]);
    expect(update).toHaveBeenLastCalledWith({
      threadRole: "reviewer",
      customRoleId: null,
      promptSnapshot: "Keep this.",
      expectedRevision: 2,
    });
    expect(tools).toHaveBeenLastCalledWith({ templateId: "review" });
  });
});

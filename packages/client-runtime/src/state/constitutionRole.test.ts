import {
  BUILTIN_ENVIRONMENT_TEMPLATES as roles,
  DEFAULT_SERVER_SETTINGS,
  NonNegativeInt,
  type EnvironmentTemplate,
} from "@deva/contracts";
import { mSource } from "gt-i18n";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  composerRoleLabel,
  constitutionRole,
  createRoleWriter,
  groupTemplateTiles,
  hasEditedPrompt,
  newThreadConstitution,
} from "./constitutionRole.ts";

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

  it("groups presets in picker order and keeps custom overrides out of the built-in groups", () => {
    const presets = Object.values(roles).reverse();
    const ids = (templates: EnvironmentTemplate[]) =>
      groupTemplateTiles(templates).map((group) => group.templates.map((item) => item.id));
    expect(ids(presets)).toEqual([
      ["default", "minimal"],
      ["owner", "orchestrator", "answerer"],
      ["coder", "fix", "review", "plan", "research", "browser-qa"],
    ]);
    const custom = { ...roles.owner, builtIn: false, name: "Custom" };
    expect(ids([roles.answerer, custom])).toEqual([["answerer"], ["owner"]]);
  });

  it.each([
    ["review", { threadDoc: "My rules" }, "Review"],
    ["default", { customRoleId: "missing" }, "Deleted role"],
    ["default", { threadRole: "none" }, null],
    ["default", { threadRole: "reviewer" }, "Reviewer"],
  ] as const)("shows the composer role for %s with %j", (id, input, label) => {
    expect(composerRoleLabel(roles[id], input, true, DEFAULT_SERVER_SETTINGS, mSource)).toBe(label);
  });

  it("distinguishes missing settings from a deleted role in a running thread", () => {
    const current = { customRoleId: "sample-1234" };
    expect(composerRoleLabel(roles.default, current, false, null, mSource)).toBe(
      "Role unavailable",
    );
    expect(composerRoleLabel(roles.default, current, false, DEFAULT_SERVER_SETTINGS, mSource)).toBe(
      "Deleted role",
    );
  });

  it("gives a new thread the role of its template and keeps the fields of the draft", () => {
    const settings = { threadRoleDefaultPrompts: { reviewer: "Check it." } };
    expect(newThreadConstitution({ threadDoc: "My rules" }, roles.review, settings)).toEqual({
      threadRole: "reviewer",
      customRoleId: undefined,
      promptSnapshot: "Check it.",
      threadDoc: "My rules",
    });
    expect(newThreadConstitution(undefined, roles.default, settings)).toBeUndefined();
  });
});

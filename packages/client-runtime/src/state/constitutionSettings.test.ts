import {
  BUILTIN_ENVIRONMENT_TEMPLATES as builtIns,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  NonNegativeInt,
  ProjectId,
  resolveConstitutionAuthority,
  type EnvironmentTemplate,
  type RoleDefinition,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@deva/contracts";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import {
  countRoleThreads,
  findRoleChange,
  isRoleOnEachMachine,
  listBuiltInRoles,
  listOwnRoles,
  planRoleDelete,
  planRoleSave,
  previewRoleDelete,
  roleAfterPatch,
} from "./constitutionSettings.ts";

const machine = EnvironmentId.make("office");
const project = ProjectId.make("app");

const tools = (id: string, name = id): EnvironmentTemplate => ({
  ...builtIns.coder,
  id,
  name,
  builtIn: false,
});
const permissions = (id: string, name = id): RoleDefinition => ({
  id,
  name,
  baseRole: "owner",
  deny: ["spawn"],
  prompt: "Lead.",
});
const settingsWith = (overrides: Partial<ServerSettings>): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...overrides,
});
const savedPatch = (result: ReturnType<typeof planRoleSave>): ServerSettingsPatch => {
  if ("refused" in result) throw new Error(result.refused);
  return result.patch;
};

const helper = settingsWith({
  environmentTemplates: { helper: tools("helper", "Helper") },
  threadCustomRoles: [permissions("helper", "Helper"), permissions("other")],
});
const roleOf = (settings: ServerSettings, id: string) =>
  listOwnRoles(settings).find((role) => role.id === id)!;
const openedHelper = roleOf(helper, "helper");
const deleted = (settings: ServerSettings, id: string): ServerSettingsPatch => {
  const plan = planRoleDelete(settings, roleOf(settings, id));
  if ("refused" in plan) throw new Error(plan.refused);
  return plan.patch;
};

describe("the two records of an own role", () => {
  it("pairs them by id and names the missing half", () => {
    const roles = listOwnRoles(
      settingsWith({
        environmentTemplates: {
          pair: tools("pair", "Changed name"),
          old_tools: tools("old_tools"),
          "only-tools": tools("only-tools"),
          review: tools("review", "Zed"),
          answerer: tools("answerer"),
        },
        threadCustomRoles: ["pair", "only-permissions", "research", "a".repeat(49)].map((id) =>
          permissions(id),
        ),
      }),
    );
    expect(
      roles.map(({ id, tools, permissions, canComplete }) => [
        id.slice(0, 20),
        Boolean(tools),
        Boolean(permissions),
        canComplete,
      ]),
    ).toEqual([
      ["a".repeat(20), false, true, false],
      ["pair", true, true, true],
      ["old_tools", true, false, false],
      ["only-permissions", false, true, true],
      ["only-tools", true, false, true],
      ["research", false, true, false],
      ["review", true, false, true],
    ]);
  });

  it("saves both in one patch and keeps a role that another client added", () => {
    const plan = (settings: ServerSettings) =>
      savedPatch(
        planRoleSave(settings, {
          role: "helper-2",
          tools: tools("ignored", "Helper"),
          permissions: { baseRole: "owner", deny: ["spawn"], prompt: "Release." },
        }),
      );
    const patch = plan(helper);
    const saved = applyServerSettingsPatch(helper, patch);
    expect(patch.threadCustomRoles).toEqual(saved.threadCustomRoles);
    expect(patch.setThreadCustomRoles).toEqual({ "helper-2": saved.threadCustomRoles.at(-1) });
    // A retry after a lost reply makes no second role.
    expect(applyServerSettingsPatch(saved, plan(saved))).toEqual(saved);
    expect(saved.environmentTemplates["helper-2"]).toMatchObject({ id: "helper-2" });
    expect(saved.threadCustomRoles.map((role) => role.id)).toEqual(["helper", "other", "helper-2"]);
    const role = saved.threadCustomRoles.at(-1);
    expect(resolveConstitutionAuthority("owner", "helper-2", role)).toEqual({
      canWrite: true,
      canMerge: true,
      canSpawn: false,
    });

    const added = settingsWith({
      ...helper,
      threadCustomRoles: [...helper.threadCustomRoles, permissions("added")],
    });
    const renamed = applyServerSettingsPatch(
      added,
      savedPatch(
        planRoleSave(added, {
          role: openedHelper,
          tools: tools("helper", "Release helper"),
          permissions: { baseRole: "owner", deny: [], prompt: "New." },
        }),
      ),
    );
    expect(renamed.environmentTemplates.helper?.name).toBe("Release helper");
    expect(renamed.threadCustomRoles).toEqual([
      { id: "helper", name: "Release helper", baseRole: "owner", deny: [], prompt: "New." },
      permissions("other"),
      permissions("added"),
    ]);
  });

  it("completes a role whose id became a built-in id later, without a new id", () => {
    const old = settingsWith({ environmentTemplates: { review: tools("review", "My review") } });
    const saved = applyServerSettingsPatch(
      old,
      savedPatch(
        planRoleSave(old, {
          role: roleOf(old, "review"),
          tools: tools("review", "My review"),
          permissions: { baseRole: "reviewer", deny: [], prompt: "" },
        }),
      ),
    );
    expect(roleOf(saved, "review")).toMatchObject({
      tools: { name: "My review", builtIn: false },
      permissions: { baseRole: "reviewer" },
    });
  });

  it.each([
    { why: "not-loaded", settings: null, prompt: "" },
    {
      why: "deleted",
      settings: settingsWith({ environmentTemplates: helper.environmentTemplates }),
      prompt: "",
    },
    {
      why: "deleted",
      settings: settingsWith({ threadCustomRoles: helper.threadCustomRoles }),
      prompt: "",
    },
    { why: "invalid", settings: helper, prompt: "x".repeat(8_001) },
  ])("saves nothing when the role is $why", ({ why, settings, prompt }) => {
    expect(
      planRoleSave(settings, {
        role: openedHelper,
        tools: tools("helper"),
        permissions: { baseRole: "owner", deny: [], prompt },
      }),
    ).toEqual({ refused: why });
  });

  it("deletes both and sets each default back", () => {
    const current = settingsWith({
      ...helper,
      defaultEnvironmentTemplateId: "helper",
      projectSettingsOverrides: {
        [project]: { defaultEnvironmentTemplateId: "helper", defaultAutoPull: true },
        [ProjectId.make("second")]: { defaultEnvironmentTemplateId: "review" },
      },
    });
    const next = applyServerSettingsPatch(current, deleted(current, "helper"));
    expect(next.environmentTemplates).toEqual({});
    expect(next.threadCustomRoles).toEqual([permissions("other")]);
    expect(next.defaultEnvironmentTemplateId).toBe("default");
    expect(next.projectSettingsOverrides).toEqual({
      app: { defaultAutoPull: true },
      second: { defaultEnvironmentTemplateId: "review" },
    });
  });

  it("deletes an old half with the id of a built-in role and keeps that role as the default", () => {
    const current = settingsWith({
      threadCustomRoles: [permissions("research")],
      defaultEnvironmentTemplateId: "research",
    });
    expect(deleted(current, "research")).toEqual({
      threadCustomRoles: [],
      setThreadCustomRoles: { research: null },
    });
  });

  it("deletes nothing when the role is not the one that the question described", () => {
    const toolsOnly = settingsWith({ environmentTemplates: helper.environmentTemplates });
    expect(planRoleDelete(helper, roleOf(toolsOnly, "helper"))).toEqual({ refused: "changed" });
    expect(planRoleDelete(DEFAULT_SERVER_SETTINGS, openedHelper)).toEqual({ refused: "changed" });
    expect(planRoleDelete(null, openedHelper)).toEqual({ refused: "not-loaded" });
  });
});

it("counts each thread that takes its permissions or its tools from the role", () => {
  const thread = {
    environmentId: machine,
    projectId: project,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
  };
  const byRole = {
    threadRole: "owner" as const,
    customRoleId: "helper",
    revision: NonNegativeInt.make(1),
    promptRevision: NonNegativeInt.make(1),
    hasThreadDoc: false,
  };
  const threads = [
    { ...thread, constitutionSummary: byRole, toolOverrides: { templateId: "helper" } },
    { ...thread, constitutionSummary: byRole, toolOverrides: { templateId: "coder" } },
    { ...thread, toolOverrides: { templateId: "helper" }, settledOverride: "settled" as const },
    { ...thread, toolOverrides: { templateId: "helper" }, archivedAt: "2026-12-01T00:00:00.000Z" },
    { ...thread, projectId: ProjectId.make("second") },
    { ...thread, toolOverrides: { templateId: "coder" } },
    { ...thread, constitutionSummary: byRole, environmentId: EnvironmentId.make("laptop") },
  ];
  expect(countRoleThreads(threads, machine, helper, "helper")).toEqual({
    total: 4,
    open: 2,
    withPermissions: 2,
    withTools: 3,
  });
  // A thread without a choice of its own takes the tools of its default.
  const asDefault = settingsWith({
    ...helper,
    projectSettingsOverrides: {
      [ProjectId.make("second")]: { defaultEnvironmentTemplateId: "helper" },
    },
  });
  expect(countRoleThreads(threads, machine, asDefault, "helper")).toMatchObject({
    total: 5,
    open: 3,
    withTools: 4,
  });
});

it("shows a changed prompt on each built-in role that uses it", () => {
  const roles = listBuiltInRoles(
    settingsWith({ threadRoleDefaultPrompts: { worker: "Build.", none: "Old text." } }),
  );
  expect(roles.filter((role) => role.edited).map((role) => role.template.id)).toEqual([
    "default",
    "coder",
    "fix",
  ]);
  expect(roles.find((role) => role.template.id === "coder")).toMatchObject({
    prompt: "Build.",
    shippedPrompt: GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker,
  });
  expect(
    listBuiltInRoles(DEFAULT_SERVER_SETTINGS)
      .filter((role) => !role.hasPrompt)
      .map((role) => role.template.id),
  ).toEqual(["default", "minimal", "browser-qa", "research", "plan"]);
});

describe("a role that another client changes while it is open", () => {
  const renamed = settingsWith({
    ...helper,
    environmentTemplates: { helper: tools("helper", "Renamed") },
    threadCustomRoles: [permissions("helper", "Renamed"), permissions("other")],
  });

  it("reports a change of this role only", () => {
    const otherChanged = settingsWith({
      ...structuredClone(helper),
      threadCustomRoles: [permissions("helper", "Helper"), permissions("other", "New name")],
    });
    expect(findRoleChange(otherChanged, openedHelper)).toEqual({ kind: "none" });
    expect(findRoleChange(null, openedHelper)).toEqual({ kind: "none" });
    expect(findRoleChange(renamed, openedHelper)).toEqual({
      kind: "changed",
      role: roleOf(renamed, "helper"),
    });
  });

  it("knows its own save again when the reply got lost", () => {
    const patch = savedPatch(
      planRoleSave(helper, {
        role: openedHelper,
        tools: tools("helper", "Renamed"),
        permissions: permissions("helper"),
      }),
    );
    const sent = roleAfterPatch(helper, patch, openedHelper)!;
    expect(findRoleChange(applyServerSettingsPatch(helper, patch), openedHelper, sent)).toEqual({
      kind: "none",
    });
    expect(findRoleChange(helper, openedHelper, sent)).toEqual({ kind: "none" });
  });

  it.each([
    { lost: "both records", overrides: { environmentTemplates: {}, threadCustomRoles: [] } },
    { lost: "the tools", overrides: { environmentTemplates: {} } },
    { lost: "the permissions", overrides: { threadCustomRoles: [] } },
  ])("reports a deletion when the role lost $lost", ({ overrides }) => {
    const settings = settingsWith({ ...helper, ...overrides });
    expect(findRoleChange(settings, openedHelper)).toEqual({ kind: "deleted" });
  });

  it("compares only the prompt of a built-in role", () => {
    const prompts = (worker: string) =>
      settingsWith({ ...helper, threadRoleDefaultPrompts: { worker } });
    const coder = (settings: ServerSettings) =>
      listBuiltInRoles(settings).find((role) => role.template.id === "coder")!;
    const opened = coder(DEFAULT_SERVER_SETTINGS);
    expect(findRoleChange(helper, opened)).toEqual({ kind: "none" });
    expect(findRoleChange(prompts("Theirs."), opened)).toMatchObject({
      kind: "changed",
      role: { prompt: "Theirs." },
    });
    expect(findRoleChange(prompts("Mine."), opened, coder(prompts("Mine.")))).toEqual({
      kind: "none",
    });
  });
});

it("says before a delete what the threads and the defaults lose", () => {
  const asDefault = settingsWith({ ...helper, defaultEnvironmentTemplateId: "helper" });
  expect(previewRoleDelete(asDefault, [], machine, openedHelper)).toMatchObject({
    gone: false,
    count: { total: 0 },
    defaultOf: "machine",
  });
  expect(previewRoleDelete(helper, null, machine, openedHelper)).toMatchObject({
    count: null,
    defaultOf: null,
  });
  expect(previewRoleDelete(DEFAULT_SERVER_SETTINGS, [], machine, openedHelper).gone).toBe(true);
});

it("offers a default role only when each machine has the same role", () => {
  const old = settingsWith({ environmentTemplates: { review: tools("review", "My review") } });
  expect(isRoleOnEachMachine(helper, [helper, DEFAULT_SERVER_SETTINGS], "helper")).toBe(false);
  expect(isRoleOnEachMachine(old, [old, DEFAULT_SERVER_SETTINGS], "review")).toBe(false);
  expect(isRoleOnEachMachine(old, [old, DEFAULT_SERVER_SETTINGS], "coder")).toBe(true);
});

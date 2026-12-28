import { listOwnRoles } from "@deva/client-runtime/state/constitution-settings";
import {
  BUILTIN_ENVIRONMENT_TEMPLATES as builtIns,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentTemplate,
  type RoleDefinition,
  type ServerSettings,
} from "@deva/contracts";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import { mSource as m } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import {
  copyRole,
  followRole,
  hasRoleEdits,
  openRoleEditor,
  planEditorSave,
  resolveRoleChange,
  type RoleEditor,
  type RoleTarget,
} from "./role-editor";

const tools = (name = "Release helper"): EnvironmentTemplate => ({
  ...builtIns.coder,
  id: "helper",
  name,
  builtIn: false,
});
const permissions = (prompt = "Prepare the release."): RoleDefinition => ({
  id: "helper",
  name: "Release helper",
  baseRole: "owner",
  deny: ["spawn"],
  prompt,
});
const settingsWith = (overrides: Partial<ServerSettings>): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...overrides,
});
const saved = settingsWith({
  environmentTemplates: { helper: tools() },
  threadCustomRoles: [permissions()],
});
const own: RoleTarget = { kind: "own", id: "helper" };
const open = (target: RoleTarget, settings: ServerSettings): RoleEditor => {
  const editor = openRoleEditor(target, settings, m);
  if (!editor) throw new Error("The role is missing.");
  return editor;
};
const typed = (editor: RoleEditor, prompt: string): RoleEditor => ({
  ...editor,
  permissions: { ...editor.permissions, prompt },
});
const named = (editor: RoleEditor, name: string): RoleEditor => ({
  ...editor,
  draft: { ...editor.draft, name },
});
/** One tap on Save: what the server has then, and the page while the reply is open. */
const send = (editor: RoleEditor, settings: ServerSettings) => {
  const plan = planEditorSave(editor, settings, "helper-1234abcd");
  if ("refused" in plan) throw new Error(plan.refused);
  return {
    settings: applyServerSettingsPatch(settings, plan.patch),
    editor: { ...editor, sent: plan.sent },
  };
};

describe("a save", () => {
  it.each([
    { half: "tools", settings: settingsWith({ environmentTemplates: { helper: tools() } }) },
    { half: "permissions", settings: settingsWith({ threadCustomRoles: [permissions()] }) },
  ])("completes a role that has only its $half", ({ settings }) => {
    const [role] = listOwnRoles(send(open(own, settings), settings).settings);
    expect(role).toMatchObject({ id: "helper", name: "Release helper", canComplete: true });
    expect(role?.tools && role.permissions).toBeTruthy();
  });

  it("makes one role when the reply gets lost, and keeps the text that came after it", () => {
    const first = send(named(open({ kind: "new" }, saved), "Docs"), saved);
    // The connection drops, the role arrives with the next settings, and the person types on.
    const back = followRole(typed(first.editor, "Write docs."), first.settings);
    expect(back.change).toEqual({ kind: "none" });
    expect(back.editor).toMatchObject({ kind: "own", permissions: { prompt: "Write docs." } });
    const second = send(back.editor, first.settings).settings;
    expect(listOwnRoles(second).map((role) => [role.id, role.permissions?.prompt])).toEqual([
      ["helper-1234abcd", "Write docs."],
      ["helper", "Prepare the release."],
    ]);
    // After somebody deletes the new role, one more try does not bring it back.
    expect(planEditorSave(back.editor, saved, "helper-1234abcd")).toEqual({ refused: "deleted" });
  });

  it("uses the same ID again when the first try did not reach the server", () => {
    const first = send(named(open({ kind: "new" }, saved), "Docs"), saved);
    const back = followRole(first.editor, saved);
    expect(back).toEqual({ editor: first.editor, change: { kind: "none" } });
    expect(send(back.editor, saved).settings).toEqual(first.settings);
  });

  it("writes only the prompt of a built-in role", () => {
    const editor = typed(open({ kind: "builtIn", id: "coder" }, saved), "Build small.");
    expect(planEditorSave(editor, saved, "unused")).toMatchObject({
      patch: { threadRoleDefaultPrompts: { worker: "Build small." } },
    });
    expect(planEditorSave(typed(editor, "x".repeat(8_001)), saved, "unused")).toEqual({
      refused: "prompt-too-long",
    });
  });
});

describe("a change on another device", () => {
  const theirs = settingsWith({ ...saved, threadCustomRoles: [permissions("Theirs.")] });

  it.each([
    { target: own, changed: theirs },
    {
      target: { kind: "builtIn", id: "coder" } as const,
      changed: settingsWith({ ...saved, threadRoleDefaultPrompts: { worker: "Theirs." } }),
    },
  ])("shows at once without edits, and waits for a choice with edits", ({ target, changed }) => {
    const editor = open(target, saved);
    expect(followRole(editor, changed)).toMatchObject({
      editor: { permissions: { prompt: "Theirs." } },
      change: { kind: "none" },
    });

    const mine = typed(editor, "Mine.");
    const { editor: kept, change } = followRole(mine, changed);
    expect(kept).toBe(mine);
    if (change.kind !== "changed") throw new Error(change.kind);
    for (const [use, prompt] of [
      ["mine", "Mine."],
      ["theirs", "Theirs."],
    ] as const) {
      const next = resolveRoleChange(mine, change.role, use);
      expect(followRole(next, changed)).toEqual({ editor: next, change: { kind: "none" } });
      expect(next.permissions.prompt).toBe(prompt);
      expect(hasRoleEdits(next)).toBe(use === "mine");
    }
  });

  it("keeps the text of a deleted role, and only a copy can save it", () => {
    const { editor, change } = followRole(
      typed(open(own, saved), "Mine."),
      DEFAULT_SERVER_SETTINGS,
    );
    expect(change).toEqual({ kind: "deleted" });
    expect(planEditorSave(editor, DEFAULT_SERVER_SETTINGS, "x")).toEqual({ refused: "deleted" });
    const copy = copyRole(editor, m);
    expect(hasRoleEdits(copy)).toBe(true);
    expect(listOwnRoles(send(copy, DEFAULT_SERVER_SETTINGS).settings)).toMatchObject([
      { id: "helper-1234abcd", permissions: { prompt: "Mine.", deny: ["spawn"] } },
    ]);
  });

  it("does nothing without a connection", () => {
    const mine = typed(open(own, saved), "Mine.");
    expect(followRole(mine, null)).toEqual({ editor: mine, change: { kind: "none" } });
    expect(planEditorSave(mine, null, "x")).toEqual({ refused: "not-loaded" });
  });
});

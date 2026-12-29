import type { EnvironmentTemplate, ServerSettings, ServerSettingsPatch } from "@deva/contracts";
import * as Equal from "effect/Equal";
import type { M } from "gt-i18n";

import {
  findRoleChange,
  listBuiltInRoles,
  listOwnRoles,
  NEW_ROLE_PERMISSIONS,
  ownPermissions,
  ownTools,
  planRoleSave,
  roleAfterPatch,
  type OpenedRole,
  type RoleChange,
  type RolePermissions,
  type RoleSaveResult,
} from "./constitutionSettings.ts";
import {
  createBlankTemplateDraft,
  createClonedTemplateDraft,
  draftFromTemplate,
  templateFromDraft,
  type TemplateEditorDraft,
} from "./roleDraft.ts";

const MAX_ROLE_PROMPT_CHARS = 8_000;

/** The role that a page opens. A copy carries its source, which can be the role of a thread. */
export type RoleTarget =
  | { readonly kind: "new" }
  | {
      readonly kind: "copy";
      readonly source: EnvironmentTemplate;
      readonly permissions: RolePermissions;
    }
  | { readonly kind: "own" | "builtIn"; readonly id: string };

interface RoleContent {
  readonly draft: TemplateEditorDraft;
  readonly permissions: RolePermissions;
}

/** What a person has on the page, and the saved role that it started from. */
export interface RoleEditor extends RoleContent {
  readonly kind: RoleTarget["kind"];
  /** Null for a new role until the server has it. */
  readonly opened: OpenedRole | null;
  /** The role after the last save of this page, while its reply is open or lost. */
  readonly sent: OpenedRole | null;
  readonly start: RoleContent;
}

const blankContent = (): RoleContent => ({
  draft: createBlankTemplateDraft(),
  permissions: NEW_ROLE_PERMISSIONS,
});

function contentOf(role: OpenedRole): RoleContent {
  if ("template" in role) {
    return {
      draft: draftFromTemplate(role.template),
      permissions: { baseRole: role.baseRole, deny: [], prompt: role.prompt },
    };
  }
  const tools = ownTools(role);
  return {
    draft: tools ? draftFromTemplate(tools) : createBlankTemplateDraft(),
    permissions: ownPermissions(role) ?? NEW_ROLE_PERMISSIONS,
  };
}

export function editorOf(role: OpenedRole): RoleEditor {
  const start = contentOf(role);
  const kind = "template" in role ? "builtIn" : "own";
  return { kind, opened: role, sent: null, start, ...start };
}

/** Null when the settings of the machine do not have the role. */
export function openRoleEditor(
  target: RoleTarget,
  settings: ServerSettings | null,
  m: M,
): RoleEditor | null {
  if (target.kind === "new" || target.kind === "copy") {
    const start =
      target.kind === "new"
        ? blankContent()
        : {
            draft: createClonedTemplateDraft(target.source, m),
            permissions: target.permissions,
          };
    return { kind: target.kind, opened: null, sent: null, start, ...start };
  }
  if (settings === null) return null;
  const role =
    target.kind === "own"
      ? listOwnRoles(settings).find((entry) => entry.id === target.id)
      : listBuiltInRoles(settings).find((entry) => entry.template.id === target.id);
  return role ? editorOf(role) : null;
}

/** The parts that a save stores. The ID and the spaces around a name are not a change. */
const savedForm = ({ draft, permissions }: RoleContent) => {
  const { baseRole, deny, prompt } = permissions;
  return {
    tools: templateFromDraft({ ...draft, id: "" }),
    baseRole,
    deny: [...deny].sort(),
    prompt,
  };
};

export function hasRoleEdits(editor: RoleEditor): boolean {
  return !Equal.equals(savedForm(editor), savedForm(editor.start));
}

/**
 * Brings the page up to the settings that just arrived. The own save becomes the new start, also
 * when its reply got lost. A foreign change replaces the page only while the person typed nothing.
 */
export function followRole(
  editor: RoleEditor,
  settings: ServerSettings | null,
  options?: { readonly rememberPartialCreation: boolean },
): { readonly editor: RoleEditor; readonly change: RoleChange } {
  const { opened, sent } = editor;
  if (settings === null) return { editor, change: { kind: "none" } };
  if (sent !== null) {
    const change = findRoleChange(settings, sent);
    // The web dialog also remembers a new role if only one record survived until reconnect.
    const arrived =
      change.kind === "none" ||
      (opened === null &&
        (change.kind === "changed" ||
          (options?.rememberPartialCreation &&
            "id" in sent &&
            listOwnRoles(settings).some((role) => role.id === sent.id))));
    if (arrived) {
      const start = contentOf(sent);
      const next = { ...editorOf(sent), draft: editor.draft, permissions: editor.permissions };
      return { editor: hasRoleEdits({ ...next, start }) ? next : editorOf(sent), change };
    }
  }
  if (opened === null) return { editor, change: { kind: "none" } };
  const change = findRoleChange(settings, opened, sent);
  return change.kind === "changed" && !hasRoleEdits(editor)
    ? { editor: editorOf(change.role), change: { kind: "none" } }
    : { editor, change };
}

/** The answer to the note about a foreign change. */
export function resolveRoleChange(
  editor: RoleEditor,
  role: OpenedRole,
  use: "mine" | "theirs",
): RoleEditor {
  const next = editorOf(role);
  return use === "theirs"
    ? next
    : { ...next, draft: editor.draft, permissions: editor.permissions };
}

/** Turns the page into a new role with the same content. Text that nobody saved stays an edit. */
export function copyRole(editor: RoleEditor, m: M): RoleEditor {
  const source =
    editor.opened && "template" in editor.opened
      ? editor.opened.template
      : templateFromDraft(editor.draft);
  const content = {
    draft: createClonedTemplateDraft(source, m),
    permissions: editor.permissions,
  };
  const start = hasRoleEdits(editor) ? blankContent() : content;
  return { kind: "copy", opened: null, sent: null, start, ...content };
}

type EditorSave =
  | { readonly patch: ServerSettingsPatch; readonly sent: OpenedRole | null }
  | {
      readonly refused: Extract<RoleSaveResult, { refused: string }>["refused"] | "prompt-too-long";
    };

/** `newRoleId` must stay the same for each retry of one page. */
export function planEditorSave(
  editor: RoleEditor,
  settings: ServerSettings | null,
  newRoleId: string,
): EditorSave {
  const { opened, permissions } = editor;
  if (permissions.prompt.length > MAX_ROLE_PROMPT_CHARS) return { refused: "prompt-too-long" };
  if (settings === null) return { refused: "not-loaded" };
  if (opened !== null && "template" in opened) {
    const patch = { threadRoleDefaultPrompts: { [opened.baseRole]: permissions.prompt } };
    return { patch, sent: roleAfterPatch(settings, patch, opened) ?? null };
  }
  const role = opened ?? newRoleId;
  const plan = planRoleSave(settings, {
    role,
    tools: templateFromDraft(editor.draft),
    permissions,
  });
  if ("refused" in plan) return plan;
  return { patch: plan.patch, sent: roleAfterPatch(settings, plan.patch, role) ?? null };
}

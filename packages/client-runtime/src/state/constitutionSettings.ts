import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  EnvironmentTemplateId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  isBuiltInEnvironmentTemplateId,
  ProjectId,
  resolveGovernanceRoleDefaultPrompt,
  RoleDefinition,
  RoleDefinitionId,
  type BuiltInEnvironmentTemplateId,
  type EnvironmentId,
  type EnvironmentTemplate,
  type GovernanceRoleId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@deva/contracts";
import {
  listEnvironmentTemplates,
  resolveEffectiveEnvironmentTemplateId,
  resolveEnvironmentTemplateById,
} from "@deva/shared/environmentTemplates";
import { clearProjectSettingsOverrides } from "@deva/shared/projectSettings";
import { applyServerSettingsPatch, mergeThreadCustomRoles } from "@deva/shared/serverSettings";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { msg, type M } from "gt-i18n";

import { constitutionRole, hasEditedPrompt, ROLE_LABELS } from "./constitutionRole.ts";
import { isThreadSettled } from "./mergeRules.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const isRoleDefinition = Schema.is(RoleDefinition);
const isRoleDefinitionId = Schema.is(RoleDefinitionId);
const isEnvironmentTemplateId = Schema.is(EnvironmentTemplateId);

type RoleSettings = Pick<
  ServerSettings,
  "environmentTemplates" | "threadCustomRoles" | "threadRoleDefaultPrompts"
>;

/** False for an id that names a built-in role, also if an old settings file has a record for it. */
const hasOwnTools = (settings: Pick<ServerSettings, "environmentTemplates">, id: string) =>
  resolveEnvironmentTemplateById(settings, id)?.builtIn === false;

/** A role that a person made. Its tools and its permissions are two records with one id. */
export interface OwnRole {
  readonly id: string;
  readonly name: string;
  readonly tools: EnvironmentTemplate | undefined;
  readonly permissions: RoleDefinition | undefined;
  /** False when the missing record cannot have this id. Only a copy can then hold both. */
  readonly canComplete: boolean;
}

export function listOwnRoles(settings: RoleSettings): ReadonlyArray<OwnRole> {
  const templates = listEnvironmentTemplates(settings).filter((template) => !template.builtIn);
  const withTools = templates.map((tools) => ({
    id: tools.id,
    name: tools.name,
    tools,
    permissions: settings.threadCustomRoles.find((role) => role.id === tools.id),
    canComplete: isRoleDefinitionId(tools.id),
  }));
  const withoutTools = settings.threadCustomRoles
    .filter((role) => !templates.some((template) => template.id === role.id))
    .map((permissions) => ({
      id: permissions.id,
      name: permissions.name,
      tools: undefined,
      permissions,
      canComplete:
        isEnvironmentTemplateId(permissions.id) && !isBuiltInEnvironmentTemplateId(permissions.id),
    }));
  // Hermes lacks Array.prototype.toSorted.
  return [...withTools, ...withoutTools].sort((left, right) => left.name.localeCompare(right.name));
}

export interface BuiltInRole {
  readonly template: EnvironmentTemplate;
  readonly baseRole: GovernanceRoleId;
  readonly prompt: string;
  readonly shippedPrompt: string;
  readonly edited: boolean;
  /** False for a role without a role prompt. An old text for "None" stays reachable in Default. */
  readonly hasPrompt: boolean;
}

export function listBuiltInRoles(settings: RoleSettings): ReadonlyArray<BuiltInRole> {
  return listEnvironmentTemplates(settings)
    .filter((template) => template.builtIn)
    .map((template) => {
      const baseRole = constitutionRole(template, settings).threadRole;
      const shippedPrompt = GOVERNANCE_ROLE_DEFAULT_PROMPTS[baseRole];
      const stored = resolveGovernanceRoleDefaultPrompt(
        baseRole,
        settings.threadRoleDefaultPrompts,
      );
      const hasPrompt =
        baseRole !== "none" ||
        (template.id === DEFAULT_ENVIRONMENT_TEMPLATE_ID && stored !== shippedPrompt);
      const prompt = hasPrompt ? stored : "";
      return {
        template,
        baseRole,
        prompt,
        shippedPrompt,
        edited: hasPrompt && hasEditedPrompt(prompt, shippedPrompt),
        hasPrompt,
      };
    });
}

/** The names of the other built-in roles that use the same role prompt. */
export function rolesWithSamePrompt(
  settings: RoleSettings,
  builtIn: BuiltInRole,
): ReadonlyArray<string> {
  if (!builtIn.hasPrompt) return [];
  return listBuiltInRoles(settings)
    .filter(
      (role) =>
        role.hasPrompt &&
        role.baseRole === builtIn.baseRole &&
        role.template.id !== builtIn.template.id,
    )
    .map((role) => role.template.name);
}

export type RolePermissions = Pick<RoleDefinition, "baseRole" | "deny" | "prompt">;

export const NEW_ROLE_PERMISSIONS: RolePermissions = { baseRole: "worker", deny: [], prompt: "" };

/** The permissions that an own role starts from while it has only tools. */
function initialRolePermissions(tools: EnvironmentTemplate): RolePermissions {
  return { baseRole: constitutionRole(tools, null).threadRole, deny: [], prompt: "" };
}

const TOOLS_OF_BASE_ROLE = {
  none: "default",
  owner: "owner",
  orch: "orchestrator",
  worker: "coder",
  reviewer: "review",
  answerer: "answerer",
} as const satisfies Record<GovernanceRoleId, BuiltInEnvironmentTemplateId>;

/** The tools that an own role starts from while it has only permissions. */
function initialRoleTools(role: RoleDefinition): EnvironmentTemplate {
  const tools = BUILTIN_ENVIRONMENT_TEMPLATES[TOOLS_OF_BASE_ROLE[role.baseRole]];
  return { ...tools, id: role.id, name: role.name, description: "", builtIn: false };
}

export const ownTools = (role: OwnRole): EnvironmentTemplate | undefined =>
  role.tools ?? (role.permissions ? initialRoleTools(role.permissions) : undefined);
export const ownPermissions = (role: OwnRole): RolePermissions | undefined =>
  role.permissions ?? (role.tools ? initialRolePermissions(role.tools) : undefined);

export type RoleSaveResult =
  | { readonly patch: ServerSettingsPatch }
  | { readonly refused: "not-loaded" | "deleted" | "invalid" };

function rolePatch(settings: RoleSettings, id: string, role: RoleDefinition | null) {
  const setThreadCustomRoles = { [id]: role };
  return {
    setThreadCustomRoles,
    threadCustomRoles: mergeThreadCustomRoles(settings.threadCustomRoles, setThreadCustomRoles),
  };
}

/** Writes both records together. Older servers still need the latest list from this client. */
export function planRoleSave(
  settings: RoleSettings | null | undefined,
  input: {
    /** The role as the person opened it, or the ID of a new one. A retry must pass the same ID. */
    readonly role: OwnRole | string;
    readonly tools: EnvironmentTemplate;
    readonly permissions: RolePermissions;
  },
): RoleSaveResult {
  if (!settings) return { refused: "not-loaded" };
  const { tools, permissions } = input;
  const opened = typeof input.role === "string" ? null : input.role;
  const id = typeof input.role === "string" ? input.role : input.role.id;
  const roles = settings.threadCustomRoles;
  const stored = roles.some((role) => role.id === id);
  if ((opened?.tools && !hasOwnTools(settings, id)) || (opened?.permissions && !stored)) {
    return { refused: "deleted" };
  }
  const { baseRole, deny, prompt } = permissions;
  const role = { id, name: tools.name, baseRole, deny, prompt };
  // The settings decoder drops a bad entry without a word, so refuse it here instead.
  if (!isRoleDefinition(role)) return { refused: "invalid" };
  return {
    patch: {
      environmentTemplates: { [id]: { ...tools, id } },
      ...rolePatch(settings, id, role),
    },
  };
}

/** The saved role that an editor started from. */
export type OpenedRole = OwnRole | BuiltInRole;

function findOpenedRole(settings: RoleSettings, role: OpenedRole | string): OpenedRole | undefined {
  if (typeof role !== "string" && "template" in role) {
    return listBuiltInRoles(settings).find((entry) => entry.template.id === role.template.id);
  }
  const id = typeof role === "string" ? role : role.id;
  return listOwnRoles(settings).find((entry) => entry.id === id);
}

/** The role as the server stores it after `patch`, so that an editor knows its own save again. */
export function roleAfterPatch(
  settings: ServerSettings,
  patch: ServerSettingsPatch,
  role: OpenedRole | string,
): OpenedRole | undefined {
  return findOpenedRole(applyServerSettingsPatch(settings, patch), role);
}

export type RoleChange =
  | { readonly kind: "none" }
  /** Another client removed the role or one of its records. A save must not bring it back. */
  | { readonly kind: "deleted" }
  | { readonly kind: "changed"; readonly role: OpenedRole };

/**
 * What other clients did to a role since an editor opened it. `sent` is the role after the last
 * save of this editor. The reply of a save can get lost, so its arrival is not a foreign change.
 */
export function findRoleChange(
  settings: RoleSettings | null | undefined,
  opened: OpenedRole,
  sent: OpenedRole | null = null,
): RoleChange {
  if (!settings) return { kind: "none" };
  const role = findOpenedRole(settings, opened);
  if ("template" in opened) {
    if (!role || !("template" in role)) return { kind: "none" };
    const known = [opened, sent].some(
      (entry) => entry !== null && "template" in entry && entry.prompt === role.prompt,
    );
    return known ? { kind: "none" } : { kind: "changed", role };
  }
  if (!role || "template" in role) return { kind: "deleted" };
  if ((opened.tools && !role.tools) || (opened.permissions && !role.permissions)) {
    return { kind: "deleted" };
  }
  return Equal.equals(role, opened) || Equal.equals(role, sent)
    ? { kind: "none" }
    : { kind: "changed", role };
}

/**
 * Removes each record of an own role in one patch, and each default that names it. `shown` is the
 * role that the question described, so a half that arrived later needs a new question.
 */
export function planRoleDelete(
  settings:
    | (RoleSettings &
        Pick<ServerSettings, "defaultEnvironmentTemplateId" | "projectSettingsOverrides">)
    | null
    | undefined,
  shown: OwnRole,
): { readonly patch: ServerSettingsPatch } | { readonly refused: "not-loaded" | "changed" } {
  if (!settings) return { refused: "not-loaded" };
  const { id } = shown;
  const now = listOwnRoles(settings).find((role) => role.id === id);
  if (!now?.tools !== !shown.tools || !now?.permissions !== !shown.permissions) {
    return { refused: "changed" };
  }
  const withoutRole = shown.permissions ? rolePatch(settings, id, null) : {};
  // Without own tools the same id can name a built-in role, so the defaults stay.
  if (!shown.tools) return { patch: withoutRole };
  const projects = Object.entries(settings.projectSettingsOverrides)
    .filter(([, project]) => project.defaultEnvironmentTemplateId === id)
    .map(([projectId]) => [
      projectId,
      clearProjectSettingsOverrides(settings, ProjectId.make(projectId), [
        "defaultEnvironmentTemplateId",
      ]),
    ]);
  return {
    patch: {
      environmentTemplates: { [id]: null },
      ...withoutRole,
      ...(settings.defaultEnvironmentTemplateId === id
        ? { defaultEnvironmentTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID }
        : {}),
      ...(projects.length > 0 ? { projectSettingsOverrides: Object.fromEntries(projects) } : {}),
    },
  };
}

/** The sentence of an own role in a list. It names a missing half. */
export function describeOwnRole(role: OwnRole, m: M): string {
  if (role.tools && role.permissions) {
    const base = m(ROLE_LABELS[role.permissions.baseRole]);
    return role.tools.description.trim() || m(msg`Based on ${{ role: base }}`);
  }
  if (role.canComplete) {
    return role.tools
      ? m(msg("This role has no permissions yet."))
      : m(msg("This role has no tools yet."));
  }
  return role.tools
    ? m(msg("This role has an old ID and cannot get permissions."))
    : m(msg("This role has an old ID and cannot get tools."));
}

type RoleThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "projectId"
  | "archivedAt"
  | "settledOverride"
  | "settledAt"
  | "toolOverrides"
  | "constitutionSummary"
>;

export interface RoleThreadCount {
  readonly total: number;
  readonly open: number;
  /** A thread can have the permissions of one role and the tools of another. */
  readonly withPermissions: number;
  readonly withTools: number;
}

/** The threads of one machine that take their permissions or their tools from an own role. */
export function countRoleThreads(
  threads: ReadonlyArray<RoleThread>,
  environmentId: EnvironmentId,
  settings: RoleSettings & Parameters<typeof resolveEffectiveEnvironmentTemplateId>[0],
  id: string,
): RoleThreadCount {
  const hasTools = hasOwnTools(settings, id);
  const using = threads
    .filter((thread) => thread.environmentId === environmentId)
    .map((thread) => ({
      open: thread.archivedAt === null && !isThreadSettled(thread),
      permissions: thread.constitutionSummary?.customRoleId === id,
      tools:
        hasTools &&
        resolveEffectiveEnvironmentTemplateId(settings, thread.projectId, thread.toolOverrides) ===
          id,
    }))
    .filter((thread) => thread.permissions || thread.tools);
  return {
    total: using.length,
    open: using.filter((thread) => thread.open).length,
    withPermissions: using.filter((thread) => thread.permissions).length,
    withTools: using.filter((thread) => thread.tools).length,
  };
}

export interface RoleDeletePreview {
  /** The role as it is now. Another client can add or delete a half while the question is open. */
  readonly role: OwnRole;
  readonly gone: boolean;
  /** Null while the threads of the machine are not loaded. */
  readonly count: RoleThreadCount | null;
  /** The name of the built-in role with the same id, whose tools can take the place of these. */
  readonly builtInTools: string | null;
  /** Where new threads start with this role now. */
  readonly defaultOf: "machine" | "project" | null;
}

/** What the question before a delete says. `threads` is null while they are not loaded. */
export function previewRoleDelete(
  settings:
    | (Parameters<typeof countRoleThreads>[2] &
        Pick<ServerSettings, "defaultEnvironmentTemplateId" | "projectSettingsOverrides">)
    | null,
  threads: ReadonlyArray<RoleThread> | null,
  environmentId: EnvironmentId,
  opened: OwnRole,
): RoleDeletePreview {
  const live = settings ? listOwnRoles(settings).find((entry) => entry.id === opened.id) : opened;
  const role = live ?? opened;
  const inProjects = Object.values(settings?.projectSettingsOverrides ?? {}).some(
    (project) => project.defaultEnvironmentTemplateId === role.id,
  );
  return {
    role,
    gone: live === undefined,
    count:
      settings !== null && threads !== null
        ? countRoleThreads(threads, environmentId, settings, role.id)
        : null,
    builtInTools:
      role.tools && isBuiltInEnvironmentTemplateId(role.id)
        ? BUILTIN_ENVIRONMENT_TEMPLATES[role.id].name
        : null,
    defaultOf: !role.tools
      ? null
      : settings?.defaultEnvironmentTemplateId === role.id
        ? "machine"
        : inProjects
          ? "project"
          : null,
  };
}

/**
 * False when a machine does not have the role that `settings` has for this id. An old own role can
 * have the id of a built-in role, so the same id on two machines can name two roles. A machine
 * without the role would start its threads with other tools.
 */
export function isRoleOnEachMachine(
  settings: Pick<ServerSettings, "environmentTemplates">,
  machines: ReadonlyArray<Pick<ServerSettings, "environmentTemplates">>,
  id: string,
): boolean {
  const role = resolveEnvironmentTemplateById(settings, id);
  return machines.every((machine) => {
    const found = resolveEnvironmentTemplateById(machine, id);
    return found?.name === role?.name && found?.builtIn === role?.builtIn;
  });
}

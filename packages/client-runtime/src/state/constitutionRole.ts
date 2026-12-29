import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEVA_TOOLKIT_IDS,
  isBuiltInEnvironmentTemplateId,
  NO_GOVERNANCE_AUTHORITY,
  normalizeGovernanceRoleId,
  resolveConstitutionAuthority,
  resolveStrictestOrchMergeMode,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
  type GovernanceAuthority,
  type GovernanceRoleId,
  type RoleDefinition,
  type ServerSettings,
  type ThreadConstitution,
  type ThreadConstitutionInput,
  type ThreadConstitutionSummary,
  type ThreadConstitutionUpdateInput,
  type ThreadToolOverrides,
} from "@deva/contracts";
import {
  DEVA_TOOLKIT_TOOLS,
  resolveTemplateToolkitVisibility,
} from "@deva/shared/environmentTemplates";
import { msg, type M, type Msg } from "gt-i18n";
import {
  findCustomRoleDefinition,
  resolveCurrentDefaultPrompt,
  type ThreadRoleSettings,
} from "./threadGovernance.ts";

export function hasEditedPrompt(prompt: string, original: string) {
  const normalize = (text: string) =>
    text
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .trimEnd();
  return normalize(prompt) !== normalize(original);
}

// Paired definitions share a stable id across renames. Older profiles may only specify a hierarchy role.
export function constitutionRole(
  template: EnvironmentTemplate,
  settings: ThreadRoleSettings | null,
) {
  const custom = template.builtIn ? undefined : findCustomRoleDefinition(settings, template.id);
  const role = template.hierarchyRole;
  const threadRole: GovernanceRoleId =
    custom?.baseRole ??
    (role === "owner" || role === "orch" || role === "answerer"
      ? role
      : role === "review" || (!role && template.defaultRole === "review")
        ? "reviewer"
        : role === "build" ||
            role === "fix" ||
            role === "ops" ||
            role === "scratch" ||
            role === "custom"
          ? "worker"
          : "none");
  const selection = { threadRole, customRoleId: custom?.id };
  return {
    templateId: template.id,
    ...selection,
    promptSnapshot:
      threadRole === "none" && !custom ? "" : resolveCurrentDefaultPrompt(selection, settings),
  };
}
export type ConstitutionRole = ReturnType<typeof constitutionRole>;

export const ROLE_LABELS: Record<GovernanceRoleId, string | Msg> = {
  none: msg({ context: "thread role preset, no role selected" })`None`,
  answerer: msg("Answerer"),
  owner: msg({ context: "thread role preset" })`Owner`,
  orch: msg({ context: "thread role preset" })`Orch`,
  worker: msg({ context: "thread role preset" })`Worker`,
  reviewer: msg({ context: "thread role preset" })`Reviewer`,
};

const THREAD_ROLE_DESCRIPTIONS: Readonly<Record<GovernanceRoleId, string>> = {
  none: msg("No role. The thread follows workspace and user instructions only."),
  answerer: msg("Answers questions about the paired Owner’s work without making changes."),
  owner: msg("Accountable entry point for a product, repo, or sub-product."),
  orch: msg("Coordinates workers and merges child PRs into an integration branch."),
  worker: msg("Builds one scoped task on its own branch and opens a PR. Never merges."),
  reviewer: msg("Reviews one PR at one head SHA and returns GO or NO GO. Never writes code."),
};

export function resolveThreadRoleDescription(role: GovernanceRoleId, m: M): string {
  return m(THREAD_ROLE_DESCRIPTIONS[role]);
}

/** One quiet line for a list of roles. It names only what a role may do. */
export function formatRoleAuthority(authority: GovernanceAuthority, m: M): string {
  const { canWrite, canMerge, canSpawn } = authority;
  if (canWrite && canMerge && canSpawn) return m(msg("Can write, merge and start threads"));
  if (canWrite && canMerge) return m(msg("Can write and merge"));
  if (canWrite && canSpawn) return m(msg("Can write and start threads"));
  if (canMerge && canSpawn) return m(msg("Can merge and start threads"));
  if (canWrite) return m(msg("Can write"));
  if (canMerge) return m(msg("Can merge"));
  return canSpawn ? m(msg("Can start threads")) : m(msg("Only reads"));
}

/** `matches` is false when the role and the tools of a thread come from different choices. */
export function constitutionRoleLabel(
  template: EnvironmentTemplate,
  current:
    | {
        threadRole?: GovernanceRoleId | undefined;
        customRoleId?: string | null | undefined;
        customRoleName?: string | undefined;
      }
    | null
    | undefined,
  settings: ThreadRoleSettings | null,
  m: M,
) {
  const role = constitutionRole(template, settings);
  const custom = current?.customRoleId ?? undefined;
  const id = current?.threadRole ?? "none";
  const matches = role.threadRole === id && role.customRoleId === custom;
  const name =
    current?.customRoleName ??
    findCustomRoleDefinition(settings, custom)?.name ??
    (custom
      ? m(settings ? msg("Deleted role") : msg("Role unavailable"))
      : matches
        ? template.name
        : ROLE_LABELS[id]
          ? m(ROLE_LABELS[id])
          : id);
  return { matches, name };
}

export function composerRoleLabel(
  template: EnvironmentTemplate,
  current: ThreadConstitutionInput | ThreadConstitutionSummary | null | undefined,
  pending: boolean,
  settings: ThreadRoleSettings | null,
  m: M,
) {
  const identity = pending ? draftConstitution(current ?? undefined, template, settings) : current;
  if (
    template.id === DEFAULT_ENVIRONMENT_TEMPLATE_ID &&
    !identity?.customRoleId &&
    (!identity?.threadRole || identity.threadRole === "none")
  )
    return null;
  return identity ? constitutionRoleLabel(template, identity, settings, m).name : template.name;
}

export function groupTemplateTiles(templates: readonly EnvironmentTemplate[]) {
  const presets = new Map(templates.filter((item) => item.builtIn).map((item) => [item.id, item]));
  const ordered = (...ids: string[]) => ids.flatMap((id) => presets.get(id) ?? []);
  return [
    { title: msg("General"), templates: ordered("default", "minimal") },
    {
      title: msg({ context: "Templates for leading a project" })`Lead`,
      templates: ordered("owner", "orchestrator", "answerer"),
    },
    {
      title: msg("Work"),
      templates: ordered("coder", "fix", "review", "plan", "research", "browser-qa"),
    },
    { title: msg("Your roles"), templates: templates.filter((item) => !item.builtIn) },
  ].filter((group) => group.templates.length > 0);
}

/** The effective permissions of a thread. An unknown role or a missing custom role has none. */
export function constitutionPermissions(
  current: Pick<ThreadConstitution, "threadRole" | "stakeholders"> & {
    readonly customRoleId?: string | null | undefined;
  },
  customRole: RoleDefinition | undefined,
) {
  const known = normalizeGovernanceRoleId(current.threadRole);
  const authority = known
    ? resolveConstitutionAuthority(known, current.customRoleId, customRole)
    : NO_GOVERNANCE_AUTHORITY;
  return {
    ...authority,
    canMerge:
      authority.canMerge &&
      (known !== "orch" || resolveStrictestOrchMergeMode(current.stakeholders) === "autonomous"),
  };
}

/** The number of Deva tools that a role gives, or null when it gives all of them. */
export function countRoleTools(template: EnvironmentTemplate): number | null {
  const visibility = resolveTemplateToolkitVisibility(template);
  if (!Object.values(visibility).includes("hidden")) return null;
  return DEVA_TOOLKIT_IDS.reduce(
    (total, id) => total + (visibility[id] === "hidden" ? 0 : DEVA_TOOLKIT_TOOLS[id].length),
    0,
  );
}

export function draftTemplateId(
  id: EnvironmentTemplateId | undefined,
  settings: Pick<ServerSettings, "environmentTemplates"> | null | undefined,
) {
  return id && settings && !isBuiltInEnvironmentTemplateId(id) && !settings.environmentTemplates[id]
    ? "default"
    : id;
}

export function portableRole(
  input: ThreadConstitutionInput,
  settings: ThreadRoleSettings | null | undefined,
): ThreadConstitutionInput {
  if (!settings || !input.customRoleId || findCustomRoleDefinition(settings, input.customRoleId))
    return input;
  // A missing definition may have denied writes, merges or delegation. Keep its fail-closed
  // reference unless the base already grants none of those permissions.
  return input.threadRole === "reviewer" || input.threadRole === "answerer"
    ? { ...input, customRoleId: null }
    : { ...input, threadRole: input.threadRole ?? "none" };
}

export function draftConstitution(
  input: ThreadConstitutionInput | undefined,
  template: EnvironmentTemplate,
  settings: ThreadRoleSettings | null,
): ThreadConstitutionInput {
  if (input?.threadRole || input?.customRoleId) return portableRole(input, settings);
  const { threadRole, customRoleId, promptSnapshot } = constitutionRole(template, settings);
  return { threadRole, customRoleId, promptSnapshot, ...input };
}

/** The Constitution that a new thread sends, or undefined when nothing sets a role or a rule. */
export function newThreadConstitution(
  input: ThreadConstitutionInput | undefined,
  template: EnvironmentTemplate,
  settings: ThreadRoleSettings | null,
): ThreadConstitutionInput | undefined {
  const next = draftConstitution(input, template, settings);
  return input || template.hierarchyRole || next.threadRole !== "none" || next.customRoleId
    ? next
    : undefined;
}

interface RoleWrite {
  readonly choice: ConstitutionRole;
  readonly revision: ThreadConstitution["revision"];
  readonly overrides?: ThreadToolOverrides | undefined;
  readonly toolsOnly?: boolean;
  readonly update: (
    patch: Omit<ThreadConstitutionUpdateInput, "threadId">,
  ) => Promise<ThreadConstitution["revision"]>;
  readonly tools: (overrides: ThreadToolOverrides) => Promise<void>;
}

// One writer per scoped thread. Only overlapping requests inherit the preceding reply's revision.
export function createRoleWriter() {
  let tail: Promise<ThreadConstitution["revision"]> | undefined;
  return async ({ choice, revision, overrides, toolsOnly, update, tools }: RoleWrite) => {
    const previous = tail;
    const run = async () => {
      let expectedRevision = previous ? await previous : revision;
      const { templateId, threadRole, customRoleId, promptSnapshot } = choice;
      if (!toolsOnly) {
        try {
          expectedRevision = await update({
            expectedRevision,
            threadRole,
            customRoleId: customRoleId ?? null,
            promptSnapshot,
          });
        } catch (error) {
          return { failed: "constitution" as const, error, revision: expectedRevision };
        }
      }
      try {
        await tools({ ...overrides, templateId });
        return { failed: null, revision: expectedRevision };
      } catch (error) {
        return { failed: "tools" as const, error, revision: expectedRevision };
      }
    };
    const result = run();
    const current = result.then((reply) => reply.revision);
    tail = current;
    const reply = await result;
    if (tail === current) tail = undefined;
    return reply;
  };
}

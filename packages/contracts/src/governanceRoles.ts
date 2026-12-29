import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const GOVERNANCE_ROLE_IDS = [
  "none",
  "owner",
  "orch",
  "worker",
  "reviewer",
  "answerer",
] as const;

export const GovernanceRoleId = Schema.Literals(GOVERNANCE_ROLE_IDS);
export type GovernanceRoleId = typeof GovernanceRoleId.Type;

const coordinatorBase = {
  owner:
    "You are the standing entry point and accountable Owner for this product, repo, or sub-product. Split work into issues, direct Orchs and workers, coordinate peer-to-peer with sibling Owners, merge integration PRs under your policy, and respect the enforced main merge gate.",
  orch: "You coordinate workers for your stakeholder Owners. Dispatch tasks, review child PRs, merge them into the integration branch if your merge mode allows, and report to every stakeholder Owner.",
};
const queueGuidance =
  " Keep deva_wait, deva_needs_you and deva_decision current. Omit CHANGED:, WAITING ON: and NEEDS YOU: status footers from chat.";
const groupGuidance =
  " When groups are available, launch distinct workstreams and batches in nested sub-groups (depth 3 maximum). Use deva_thread_launch group with nestUnderCurrentGroup: true or parentGroupId. Move existing threads atomically with deva_thread_group threadIds.";
const settlement =
  " The server settles a finished child after one quiet hour, except an Owner or an Orch";
const settlementGuidance = settlement + ", and a note in your next turn names the rest.";
const coordinatorGuidance =
  queueGuidance +
  " Give each child the goal, reason, hard limits and expected result. Share facts and risks the child cannot see. Omit optional steps, files and designs, even as suggestions. The child chooses how. You steer and verify." +
  settlementGuidance +
  groupGuidance;

/** Append a version for each change. Existing threads need every earlier text for matching and undo. */
export function coordinatorPromptHistory(role: "owner" | "orch") {
  const base = coordinatorBase[role];
  return [
    base,
    base + groupGuidance,
    base + queueGuidance + groupGuidance,
    base + queueGuidance + settlement + "." + groupGuidance,
    base + queueGuidance + settlementGuidance + groupGuidance,
    base + coordinatorGuidance,
  ];
}

export const GOVERNANCE_ROLE_DEFAULT_PROMPTS: Readonly<Record<GovernanceRoleId, string>> = {
  none: "",
  owner: coordinatorPromptHistory("owner").at(-1)!,
  orch: coordinatorPromptHistory("orch").at(-1)!,
  worker:
    "You build one scoped task on your own branch. Open a PR against the base you were given, make checks pass, and report back. Do not merge.",
  answerer:
    "Answer questions about the paired Owner's work directly and briefly. Read only. Never edit code. Offer to hand off change requests to the Owner.",
  reviewer:
    "You review one PR at one head SHA. Do not write code. Return GO or NO GO with cited findings.",
};

export interface GovernanceRolePreset {
  readonly id: GovernanceRoleId;
  readonly label: string;
  readonly titlePrefix: string;
  readonly description: string;
}

export const GOVERNANCE_ROLE_PRESETS: Readonly<Record<GovernanceRoleId, GovernanceRolePreset>> = {
  none: {
    id: "none",
    label: "None",
    titlePrefix: "",
    description: "No role. The thread follows workspace and user instructions only.",
  },
  owner: {
    id: "owner",
    label: "Owner",
    titlePrefix: "Owner:",
    description: "Accountable entry point for a product, repo, or sub-product.",
  },
  orch: {
    id: "orch",
    label: "Orch",
    titlePrefix: "Orch:",
    description: "Coordinates workers and merges child PRs into an integration branch.",
  },
  worker: {
    id: "worker",
    label: "Worker",
    titlePrefix: "Build:",
    description: "Builds one scoped task on its own branch and opens a PR. Never merges.",
  },
  answerer: {
    id: "answerer",
    label: "Answerer",
    titlePrefix: "Answerer:",
    description: "Answers questions about the paired Owner’s work without making changes.",
  },
  reviewer: {
    id: "reviewer",
    label: "Reviewer",
    titlePrefix: "Review:",
    description: "Reviews one PR at one head SHA and returns GO or NO GO. Never writes code.",
  },
};

/** Maps the 13 role ids that earlier builds stored onto current governance roles. */
const LEGACY_THREAD_ROLE_IDS: Readonly<Record<string, GovernanceRoleId>> = {
  build: "worker",
  fix: "worker",
  ops: "worker",
  scratch: "worker",
  custom: "worker",
  test: "reviewer",
  review: "reviewer",
  diagnose: "reviewer",
  plan: "reviewer",
  research: "reviewer",
};

const isGovernanceRoleId = Schema.is(GovernanceRoleId);

/** Returns the governance role for a current or legacy stored role string, or undefined. */
export function normalizeGovernanceRoleId(value: unknown): GovernanceRoleId | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (isGovernanceRoleId(trimmed)) return trimmed;
  return Object.hasOwn(LEGACY_THREAD_ROLE_IDS, trimmed)
    ? LEGACY_THREAD_ROLE_IDS[trimmed]
    : undefined;
}

/** Decodes stored role strings, legacy ids included. An unknown string decodes as `none`. */
export const PersistedGovernanceRoleId = Schema.String.pipe(
  Schema.decodeTo(
    GovernanceRoleId,
    SchemaTransformation.transform<GovernanceRoleId, string>({
      decode: (value) => normalizeGovernanceRoleId(value) ?? "none",
      encode: (value) => value,
    }),
  ),
);

export const RoleDenyCapability = Schema.Literals(["write", "merge", "spawn"]);
export type RoleDenyCapability = typeof RoleDenyCapability.Type;

const ROLE_DEFINITION_NAME_MAX_LENGTH = 80;
const ROLE_DEFINITION_PROMPT_MAX_LENGTH = 8_000;

export const RoleDefinitionId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/),
);
export type RoleDefinitionId = typeof RoleDefinitionId.Type;

/** A named custom role. It extends one governance role and can only narrow its authority. */
export const RoleDefinition = Schema.Struct({
  id: RoleDefinitionId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(ROLE_DEFINITION_NAME_MAX_LENGTH)),
  baseRole: GovernanceRoleId,
  deny: Schema.Array(RoleDenyCapability),
  prompt: Schema.String.check(Schema.isMaxLength(ROLE_DEFINITION_PROMPT_MAX_LENGTH)),
});
export type RoleDefinition = typeof RoleDefinition.Type;

export interface GovernanceAuthority {
  readonly canWrite: boolean;
  readonly canMerge: boolean;
  readonly canSpawn: boolean;
}

const GOVERNANCE_ROLE_BASE_AUTHORITY: Readonly<Record<GovernanceRoleId, GovernanceAuthority>> = {
  none: { canWrite: true, canMerge: false, canSpawn: true },
  owner: { canWrite: true, canMerge: true, canSpawn: true },
  orch: { canWrite: true, canMerge: true, canSpawn: true },
  worker: { canWrite: true, canMerge: false, canSpawn: false },
  answerer: { canWrite: false, canMerge: false, canSpawn: false },
  reviewer: { canWrite: false, canMerge: false, canSpawn: false },
};

/**
 * Intersects the thread role, the custom role's base role, and the custom role's deny list.
 * Every step only removes authority, so a custom role can never widen what its base allows.
 */
export function resolveEffectiveAuthority(
  threadRole: GovernanceRoleId,
  customRole?: Pick<RoleDefinition, "baseRole" | "deny"> | null,
): GovernanceAuthority {
  const base = GOVERNANCE_ROLE_BASE_AUTHORITY[threadRole];
  if (customRole == null) return base;
  const extended = GOVERNANCE_ROLE_BASE_AUTHORITY[customRole.baseRole];
  const deny = new Set(customRole.deny);
  return {
    canWrite: base.canWrite && extended.canWrite && !deny.has("write"),
    canMerge: base.canMerge && extended.canMerge && !deny.has("merge"),
    canSpawn: base.canSpawn && extended.canSpawn && !deny.has("spawn"),
  };
}

/** The authority of a thread whose custom role no longer exists in settings. */
export const NO_GOVERNANCE_AUTHORITY: GovernanceAuthority = {
  canWrite: false,
  canMerge: false,
  canSpawn: false,
};

/**
 * Resolves the authority of a stored constitution. A `customRoleId` without a matching role in
 * settings fails closed to no authority, so deleting a custom role never restores the base role.
 */
export function resolveConstitutionAuthority(
  threadRole: GovernanceRoleId,
  customRoleId: string | null | undefined,
  customRole: Pick<RoleDefinition, "baseRole" | "deny"> | null | undefined,
): GovernanceAuthority {
  if (customRoleId != null && customRole == null) return NO_GOVERNANCE_AUTHORITY;
  return resolveEffectiveAuthority(threadRole, customRole ?? null);
}

/** Settings override first, then the built-in default prompt. */
export function resolveGovernanceRoleDefaultPrompt(
  threadRole: GovernanceRoleId,
  overrides?: Partial<Record<GovernanceRoleId, string>> | null,
): string {
  return overrides?.[threadRole] ?? GOVERNANCE_ROLE_DEFAULT_PROMPTS[threadRole];
}

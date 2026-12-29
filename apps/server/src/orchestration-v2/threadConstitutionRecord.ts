import {
  computePromptSourceHash,
  coordinatorPromptHistory,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  hasActiveThreadConstitution,
  IsoDateTime,
  MainMergeGrant,
  NonNegativeInt,
  normalizeGovernanceRoleId,
  OwnerScope,
  renderThreadConstitutionPrompt,
  resolveGovernanceRoleDefaultPrompt,
  resolveMainMergeGrant,
  StandingAuthority,
  RoleDefinitionId,
  ThreadStakeholders,
  type GovernanceRoleId,
  type RoleDefinition,
  type ThreadConstitution,
  type ThreadConstitutionInput,
  type ThreadConstitutionSummary,
  ThreadId,
} from "@deva/contracts";
import type { ProviderThreadConstitutionInput } from "@deva/provider-core/server/ProviderAdapter";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const DEFAULT_CONSTITUTION_UPDATED_AT = IsoDateTime.make("1970-01-01T00:00:00.000Z");

/**
 * Stands in for a stored custom role id that no longer decodes. No settings role can match it,
 * so the thread fails closed to no authority instead of silently keeping its base role.
 */
const UNREADABLE_CUSTOM_ROLE_ID = RoleDefinitionId.make("unreadable-stored-role-id");

function decodeStoredCustomRoleId(raw: string | null) {
  if (raw === null) return undefined;
  return Option.getOrElse(decodeCustomRoleId(raw), () => UNREADABLE_CUSTOM_ROLE_ID);
}

export interface ThreadConstitutionRow {
  readonly thread_id: string;
  readonly standing_authority?: string | null;
  readonly thread_role: string;
  readonly custom_role_id: string | null;
  readonly owner_scope_json: string | null;
  readonly stakeholders_json: string;
  readonly main_merge_grant_json: string | null;
  readonly prompt_snapshot: string;
  readonly prompt_revision: number;
  readonly prompt_source_hash: string;
  readonly thread_doc: string;
  readonly revision: number;
  readonly updated_at: string;
}

/** The columns a shell summary needs. Shell reads never load `thread_doc` text itself. */
export type ThreadConstitutionSummaryRow = Pick<
  ThreadConstitutionRow,
  | "thread_id"
  | "standing_authority"
  | "thread_role"
  | "custom_role_id"
  | "owner_scope_json"
  | "main_merge_grant_json"
  | "prompt_revision"
  | "revision"
> & { readonly has_thread_doc: number };

/** Role prompt sources from settings: per-role overrides and named custom roles. */
export interface ThreadRolePromptSources {
  readonly defaultPrompts?: Partial<Record<GovernanceRoleId, string>>;
  readonly customRoles?: ReadonlyArray<RoleDefinition>;
}

const decodeStanding = Schema.decodeUnknownOption(StandingAuthority);
const decodeCustomRoleId = Schema.decodeUnknownOption(RoleDefinitionId);
// An Answerer has no Owner scope. Its pair, or the mark of a helper, uses the same nullable JSON slot.
const Pairing = Schema.fromJsonString(
  Schema.Struct({
    pairedOwnerThreadId: Schema.optional(ThreadId),
    tunesThreadId: Schema.optional(ThreadId),
    tuneEndsAt: Schema.optional(IsoDateTime),
  }),
);
const decodePairing = Schema.decodeUnknownOption(Pairing);
export const encodePairingJson = Schema.encodeSync(Pairing);

function pairingFromRow(row: Pick<ThreadConstitutionRow, "thread_role" | "owner_scope_json">) {
  return row.thread_role === "answerer"
    ? decodeOptionalJson(row.owner_scope_json, decodePairing)
    : undefined;
}

const decodeOwnerScope = Schema.decodeUnknownOption(Schema.fromJsonString(OwnerScope));
const decodeStakeholders = Schema.decodeUnknownOption(Schema.fromJsonString(ThreadStakeholders));
const decodeGrant = Schema.decodeUnknownOption(Schema.fromJsonString(MainMergeGrant));
export const encodeOwnerScopeJson = Schema.encodeSync(Schema.fromJsonString(OwnerScope));
export const encodeStakeholdersJson = Schema.encodeSync(Schema.fromJsonString(ThreadStakeholders));
export const encodeGrantJson = Schema.encodeSync(Schema.fromJsonString(MainMergeGrant));

const nonNegative = (value: number) => NonNegativeInt.make(Math.max(0, Math.trunc(value)));

function decodeOptionalJson<A>(
  json: string | null,
  decode: (input: unknown) => Option.Option<A>,
): A | undefined {
  return json === null ? undefined : Option.getOrUndefined(decode(json));
}

const oldPrompts = (role: "owner" | "orch") =>
  new Map(
    coordinatorPromptHistory(role)
      .slice(0, -1)
      .map((text) => [computePromptSourceHash(text), text]),
  );

const shipped = { owner: oldPrompts("owner"), orch: oldPrompts("orch") };

function previousPrompt(role: string, hash: string) {
  return role === "owner" || role === "orch" ? shipped[role].get(hash) : undefined;
}

export function canRefreshCoordinatorPrompt(current: ThreadConstitution) {
  return (
    current.customRoleId === undefined &&
    current.promptSnapshot !== GOVERNANCE_ROLE_DEFAULT_PROMPTS[current.threadRole] &&
    previousPrompt(current.threadRole, current.promptSourceHash) === current.promptSnapshot
  );
}

// The source column holds the current digest and, until a manual edit, one prior
// digest for undo. Neither the wire hash nor the provider instructions include it.
export function storedPromptSource(current: ThreadConstitution) {
  return current.previousDefaultPrompt === undefined
    ? current.promptSourceHash
    : current.promptSourceHash + ":" + computePromptSourceHash(current.previousDefaultPrompt);
}

export function decodeConstitutionRow(
  threadId: ThreadId,
  row: ThreadConstitutionRow,
): ThreadConstitution {
  const customRoleId = decodeStoredCustomRoleId(row.custom_role_id);
  const ownerScope = decodeOptionalJson(row.owner_scope_json, decodeOwnerScope);
  const [promptSourceHash = "", previous] = row.prompt_source_hash.split(":");
  const previousDefaultPrompt = previous && previousPrompt(row.thread_role, previous);
  return {
    threadId,
    ...pairingFromRow(row),
    standingAuthority: Option.getOrElse(
      decodeStanding(row.standing_authority),
      () => "ask-first" as const,
    ),
    threadRole: normalizeGovernanceRoleId(row.thread_role) ?? "none",
    ...(customRoleId === undefined ? {} : { customRoleId }),
    ...(ownerScope === undefined ? {} : { ownerScope }),
    stakeholders: Option.getOrElse(decodeStakeholders(row.stakeholders_json), () => []),
    mainMergeGrant: decodeOptionalJson(row.main_merge_grant_json, decodeGrant) ?? null,
    promptSnapshot: row.prompt_snapshot,
    promptRevision: nonNegative(row.prompt_revision),
    promptSourceHash,
    ...(previousDefaultPrompt ? { previousDefaultPrompt } : {}),
    threadDoc: row.thread_doc,
    revision: nonNegative(row.revision),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
}

export function summaryFromConstitutionRow(
  row: ThreadConstitutionSummaryRow,
): ThreadConstitutionSummary {
  const customRoleId = decodeStoredCustomRoleId(row.custom_role_id);
  const ownerScope = decodeOptionalJson(row.owner_scope_json, decodeOwnerScope);
  const grant = decodeOptionalJson(row.main_merge_grant_json, decodeGrant);
  const standingAuthority = Option.getOrUndefined(decodeStanding(row.standing_authority));
  const { tuneEndsAt: _, ...pairing } = pairingFromRow(row) ?? {};
  return {
    ...pairing,
    ...(standingAuthority && standingAuthority !== "ask-first" ? { standingAuthority } : {}),
    threadRole: normalizeGovernanceRoleId(row.thread_role) ?? "none",
    ...(customRoleId === undefined ? {} : { customRoleId }),
    revision: nonNegative(row.revision),
    promptRevision: nonNegative(row.prompt_revision),
    hasThreadDoc: row.has_thread_doc !== 0,
    ...(grant === undefined ? {} : { mainMergePreset: grant.preset }),
    ...(ownerScope === undefined ? {} : { ownerScopeTarget: ownerScope.target }),
  };
}

export function defaultConstitution(threadId: ThreadId): ThreadConstitution {
  return {
    threadId,
    standingAuthority: "ask-first",
    threadRole: "none",
    stakeholders: [],
    mainMergeGrant: null,
    promptSnapshot: "",
    promptRevision: NonNegativeInt.make(0),
    promptSourceHash: computePromptSourceHash(""),
    threadDoc: "",
    revision: NonNegativeInt.make(0),
    updatedAt: DEFAULT_CONSTITUTION_UPDATED_AT,
  };
}

export function findCustomRole(
  sources: ThreadRolePromptSources,
  customRoleId: string | undefined,
): RoleDefinition | undefined {
  if (customRoleId === undefined) return undefined;
  return sources.customRoles?.find((role) => role.id === customRoleId);
}

/** The prompt a role or custom role starts from: custom role prompt, settings override, default. */
function resolveRolePromptSource(
  threadRole: GovernanceRoleId,
  customRoleId: string | undefined,
  sources: ThreadRolePromptSources,
): string {
  const customRole = findCustomRole(sources, customRoleId);
  if (customRole !== undefined && customRole.prompt.trim().length > 0) return customRole.prompt;
  return resolveGovernanceRoleDefaultPrompt(threadRole, sources.defaultPrompts);
}

export interface ConstitutionStamp {
  readonly updatedAt: string;
  readonly updatedBy: string;
}

/**
 * Applies an input to a constitution. A role change without an explicit prompt snapshot takes
 * the new role's prompt source. Every prompt change advances `promptRevision`.
 */
export function applyConstitutionInput(
  current: ThreadConstitution,
  input: ThreadConstitutionInput,
  sources: ThreadRolePromptSources,
  stamp: ConstitutionStamp,
): ThreadConstitution {
  const threadRole = input.threadRole ?? current.threadRole;
  const pairedOwnerThreadId =
    input.pairedOwnerThreadId ??
    (threadRole === "answerer" ? current.pairedOwnerThreadId : undefined);
  const roleChanged = threadRole !== current.threadRole;
  const customRoleId =
    input.customRoleId === undefined
      ? roleChanged
        ? undefined
        : current.customRoleId
      : (input.customRoleId ?? undefined);
  const ownerScope =
    threadRole === "answerer"
      ? undefined
      : input.ownerScope === undefined
        ? current.ownerScope
        : (input.ownerScope ?? undefined);
  const mainMergeGrant =
    input.mainMergeGrant === undefined
      ? current.mainMergeGrant
      : input.mainMergeGrant === null
        ? null
        : resolveMainMergeGrant(input.mainMergeGrant, stamp);

  let promptSnapshot = current.promptSnapshot;
  let promptSourceHash = current.promptSourceHash;
  if (input.promptSnapshot !== undefined) {
    promptSnapshot = input.promptSnapshot;
  } else if (roleChanged || customRoleId !== current.customRoleId) {
    promptSnapshot = resolveRolePromptSource(threadRole, customRoleId, sources);
    promptSourceHash = computePromptSourceHash(promptSnapshot);
  }
  const promptChanged = promptSnapshot !== current.promptSnapshot;

  return {
    threadId: current.threadId,
    standingAuthority: input.standingAuthority ?? current.standingAuthority,
    threadRole,
    ...(pairedOwnerThreadId === undefined ? {} : { pairedOwnerThreadId }),
    ...(customRoleId === undefined ? {} : { customRoleId }),
    ...(ownerScope === undefined ? {} : { ownerScope }),
    stakeholders: input.stakeholders ?? current.stakeholders,
    mainMergeGrant,
    promptSnapshot,
    promptRevision: promptChanged
      ? NonNegativeInt.make(current.promptRevision + 1)
      : current.promptRevision,
    promptSourceHash,
    previousDefaultPrompt:
      promptChanged || roleChanged || customRoleId !== current.customRoleId
        ? undefined
        : current.previousDefaultPrompt,
    threadDoc: input.threadDoc ?? current.threadDoc,
    revision: NonNegativeInt.make(current.revision + 1),
    updatedAt: IsoDateTime.make(stamp.updatedAt),
  };
}

/** Replaces the snapshot with the current prompt source of the thread's role. */
export function syncConstitutionDefaultPrompt(
  current: ThreadConstitution,
  sources: ThreadRolePromptSources,
  stamp: ConstitutionStamp,
): ThreadConstitution {
  const promptSnapshot = resolveRolePromptSource(current.threadRole, current.customRoleId, sources);
  return {
    ...current,
    previousDefaultPrompt: undefined,
    promptSnapshot,
    promptRevision:
      promptSnapshot === current.promptSnapshot
        ? current.promptRevision
        : NonNegativeInt.make(current.promptRevision + 1),
    promptSourceHash: computePromptSourceHash(promptSnapshot),
    revision: NonNegativeInt.make(current.revision + 1),
    updatedAt: IsoDateTime.make(stamp.updatedAt),
  };
}

export function toProviderConstitutionInput(
  constitution: ThreadConstitution,
  sources: ThreadRolePromptSources,
): ProviderThreadConstitutionInput | undefined {
  if (!hasActiveThreadConstitution(constitution)) {
    if (constitution.revision === 0) return undefined;
    return {
      threadRole: constitution.threadRole,
      revision: constitution.revision,
      renderedText: "",
      authorityHeader: "",
      sections: [],
      truncated: false,
      cleared: true,
    };
  }
  const rendered = renderThreadConstitutionPrompt(constitution, {
    customRole: findCustomRole(sources, constitution.customRoleId) ?? null,
  });
  return {
    threadRole: constitution.threadRole,
    revision: constitution.revision,
    renderedText: rendered.text,
    authorityHeader: rendered.authorityHeader,
    sections: rendered.sections,
    truncated: rendered.truncated,
  };
}

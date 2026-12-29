import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { canonicalJsonDigest } from "./canonicalDigest.ts";
import {
  MainMergeGrant,
  MainMergeGrantInput,
  MainMergeGrantPreset,
  OwnerScope,
  ThreadConstitutionEscalationForbiddenError,
  ThreadStakeholders,
  resolveStrictestOrchMergeMode,
} from "./governance.ts";
import {
  GOVERNANCE_ROLE_PRESETS,
  GovernanceRoleId,
  RoleDefinitionId,
  normalizeGovernanceRoleId,
  resolveConstitutionAuthority,
  type RoleDefinition,
} from "./governanceRoles.ts";
import {
  sliceUtf8Bytes,
  splitThreadConstitutionSections,
  utf8ByteLength,
} from "./threadConstitutionText.ts";

export const THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES = 4_000;
export const THREAD_CONSTITUTION_SOFT_WARN_BYTES = 3_200;
export const THREAD_CONSTITUTION_HARD_MAX_BYTES = 16_000;
/** The header bounds every field it prints, so it always fits one provider section. */
const THREAD_CONSTITUTION_AUTHORITY_HEADER_MAX_BYTES = 2_000;
export const THREAD_CONSTITUTION_AUTHORITY_HEADING = "## Effective Authority (enforced)";

export const StandingAuthority = Schema.Literals(["ask-first", "act-and-log", "autonomous"]);
export type StandingAuthority = typeof StandingAuthority.Type;
export const ThreadConstitution = Schema.Struct({
  standingAuthority: Schema.optional(StandingAuthority).pipe(
    Schema.withDecodingDefault(Effect.succeed("ask-first" as const)),
  ),
  threadId: ThreadId,
  threadRole: GovernanceRoleId,
  pairedOwnerThreadId: Schema.optional(ThreadId),
  /** Set once by the server on a helper thread. No input schema carries these two fields. */
  tunesThreadId: Schema.optional(ThreadId),
  tuneEndsAt: Schema.optional(IsoDateTime),
  customRoleId: Schema.optional(RoleDefinitionId),
  ownerScope: Schema.optional(OwnerScope),
  stakeholders: ThreadStakeholders,
  mainMergeGrant: Schema.NullOr(MainMergeGrant),
  /** The role prompt this thread renders. It is a copy, so a later default change does not drift it. */
  promptSnapshot: Schema.String,
  promptRevision: NonNegativeInt,
  /** Digest of the default prompt the snapshot came from, to detect a newer default. */
  promptSourceHash: Schema.String,
  /** The shipped text before an automatic refresh. A manual prompt edit clears it. */
  previousDefaultPrompt: Schema.optional(Schema.String),
  threadDoc: Schema.String,
  revision: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type ThreadConstitution = typeof ThreadConstitution.Type;

/** Shell rows carry only this summary. They never carry `threadDoc` or `promptSnapshot`. */
export const ThreadConstitutionSummary = Schema.Struct({
  standingAuthority: Schema.optional(StandingAuthority),
  threadRole: GovernanceRoleId,
  pairedOwnerThreadId: Schema.optional(ThreadId),
  tunesThreadId: Schema.optional(ThreadId),
  customRoleId: Schema.optional(RoleDefinitionId),
  customRoleName: Schema.optional(TrimmedNonEmptyString),
  revision: NonNegativeInt,
  promptRevision: NonNegativeInt,
  hasThreadDoc: Schema.Boolean,
  mainMergePreset: Schema.optional(MainMergeGrantPreset),
  ownerScopeTarget: Schema.optional(TrimmedNonEmptyString),
});
export type ThreadConstitutionSummary = typeof ThreadConstitutionSummary.Type;

const LegacyThreadConstitutionSummary = Schema.Struct({
  role: Schema.String,
  revision: NonNegativeInt,
  hasThreadDoc: Schema.Boolean,
  customLabel: Schema.optional(Schema.String),
});

const LegacyThreadConstitutionSummaryToCurrent = LegacyThreadConstitutionSummary.pipe(
  Schema.decodeTo(
    ThreadConstitutionSummary,
    SchemaTransformation.transform<
      typeof ThreadConstitutionSummary.Encoded,
      typeof LegacyThreadConstitutionSummary.Type
    >({
      decode: (legacy) => {
        const customRoleName = legacy.customLabel?.trim();
        return {
          threadRole: normalizeGovernanceRoleId(legacy.role) ?? "none",
          ...(customRoleName ? { customRoleName } : {}),
          revision: legacy.revision,
          promptRevision: 0,
          hasThreadDoc: legacy.hasThreadDoc,
        };
      },
      encode: (summary) => ({
        role: summary.threadRole,
        revision: summary.revision,
        hasThreadDoc: summary.hasThreadDoc,
      }),
    }),
  ),
);

/**
 * Stored thread payloads and older servers may carry the 13-role summary shape. It decodes to
 * the current shape, and anything else drops, so one bad summary cannot fail a thread decode.
 */
export const PersistedThreadConstitutionSummary = Schema.Union([
  ThreadConstitutionSummary,
  LegacyThreadConstitutionSummaryToCurrent,
]).pipe(Schema.catchDecoding(() => Effect.succeedNone));

const ConstitutionFields = {
  standingAuthority: Schema.optional(StandingAuthority),
  threadRole: Schema.optional(GovernanceRoleId),
  pairedOwnerThreadId: Schema.optional(ThreadId),
  customRoleId: Schema.optional(Schema.NullOr(RoleDefinitionId)),
  ownerScope: Schema.optional(Schema.NullOr(OwnerScope)),
  stakeholders: Schema.optional(ThreadStakeholders),
  mainMergeGrant: Schema.optional(Schema.NullOr(MainMergeGrantInput)),
  promptSnapshot: Schema.optional(Schema.String),
  threadDoc: Schema.optional(Schema.String),
};

export const ThreadConstitutionInput = Schema.Struct(ConstitutionFields);
export type ThreadConstitutionInput = typeof ThreadConstitutionInput.Type;

export const ThreadConstitutionGetInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadConstitutionGetInput = typeof ThreadConstitutionGetInput.Type;

export const ThreadConstitutionGetResult = Schema.Struct({
  constitution: ThreadConstitution,
});
export type ThreadConstitutionGetResult = typeof ThreadConstitutionGetResult.Type;

export const ThreadConstitutionUpdateInput = Schema.Struct({
  threadId: ThreadId,
  ...ConstitutionFields,
  expectedRevision: Schema.optional(NonNegativeInt),
});
export type ThreadConstitutionUpdateInput = typeof ThreadConstitutionUpdateInput.Type;

export const ThreadConstitutionUpdateResult = Schema.Struct({
  constitution: ThreadConstitution,
});
export type ThreadConstitutionUpdateResult = typeof ThreadConstitutionUpdateResult.Type;

/** Replaces the prompt snapshot with the current default prompt of the thread's role. */
export const ThreadConstitutionSyncDefaultInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: Schema.optional(NonNegativeInt),
});
export type ThreadConstitutionSyncDefaultInput = typeof ThreadConstitutionSyncDefaultInput.Type;

export const ThreadConstitutionSyncDefaultResult = ThreadConstitutionUpdateResult;
export type ThreadConstitutionSyncDefaultResult = ThreadConstitutionUpdateResult;

export class ThreadConstitutionRevisionConflictError extends Schema.TaggedError<ThreadConstitutionRevisionConflictError>()(
  "ThreadConstitutionRevisionConflictError",
  {
    threadId: ThreadId,
    expectedRevision: NonNegativeInt,
    actualRevision: NonNegativeInt,
  },
) {
  override get message(): string {
    return `Thread constitution revision conflict for thread ${this.threadId}: expected revision ${this.expectedRevision}, found ${this.actualRevision}.`;
  }
}

export class ThreadConstitutionValidationError extends Schema.TaggedError<ThreadConstitutionValidationError>()(
  "ThreadConstitutionValidationError",
  {
    threadId: ThreadId,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid thread constitution for thread ${this.threadId}: ${this.reason}`;
  }
}

export class ThreadConstitutionOperationError extends Schema.TaggedError<ThreadConstitutionOperationError>()(
  "ThreadConstitutionOperationError",
  {
    threadId: ThreadId,
    operation: Schema.Literals(["get", "summary", "update", "initialize", "syncDefault"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} thread constitution for thread ${this.threadId}.`;
  }
}

export const ThreadConstitutionError = Schema.Union([
  ThreadConstitutionRevisionConflictError,
  ThreadConstitutionValidationError,
  ThreadConstitutionOperationError,
  ThreadConstitutionEscalationForbiddenError,
]);
export type ThreadConstitutionError = typeof ThreadConstitutionError.Type;

export type ThreadConstitutionContent = Pick<
  ThreadConstitution,
  | "threadRole"
  | "pairedOwnerThreadId"
  | "tunesThreadId"
  | "customRoleId"
  | "ownerScope"
  | "stakeholders"
  | "mainMergeGrant"
  | "promptSnapshot"
  | "threadDoc"
  | "standingAuthority"
>;

export function computePromptSourceHash(prompt: string): string {
  return canonicalJsonDigest({ prompt });
}

export function hasActiveThreadConstitution(
  constitution: ThreadConstitutionContent | null | undefined,
): boolean {
  if (constitution == null) return false;
  return (
    (constitution.standingAuthority ?? "ask-first") !== "ask-first" ||
    constitution.threadRole !== "none" ||
    constitution.customRoleId !== undefined ||
    constitution.ownerScope !== undefined ||
    constitution.stakeholders.length > 0 ||
    constitution.mainMergeGrant !== null ||
    constitution.promptSnapshot.trim().length > 0 ||
    constitution.threadDoc.trim().length > 0
  );
}

export function summarizeThreadConstitution(
  constitution: ThreadConstitutionContent & Pick<ThreadConstitution, "revision" | "promptRevision">,
  options?: { readonly customRoleName?: string | undefined },
): ThreadConstitutionSummary {
  const customRoleName = options?.customRoleName?.trim();
  return {
    ...(constitution.standingAuthority && constitution.standingAuthority !== "ask-first"
      ? { standingAuthority: constitution.standingAuthority }
      : {}),
    threadRole: constitution.threadRole,
    ...(constitution.pairedOwnerThreadId === undefined
      ? {}
      : { pairedOwnerThreadId: constitution.pairedOwnerThreadId }),
    ...(constitution.tunesThreadId === undefined
      ? {}
      : { tunesThreadId: constitution.tunesThreadId }),
    ...(constitution.customRoleId === undefined ? {} : { customRoleId: constitution.customRoleId }),
    ...(customRoleName ? { customRoleName } : {}),
    revision: constitution.revision,
    promptRevision: constitution.promptRevision,
    hasThreadDoc: constitution.threadDoc.trim().length > 0,
    ...(constitution.mainMergeGrant === null
      ? {}
      : { mainMergePreset: constitution.mainMergeGrant.preset }),
    ...(constitution.ownerScope === undefined
      ? {}
      : { ownerScopeTarget: constitution.ownerScope.target }),
  };
}

const HEADER_VALUE_MAX_BYTES = 120;
const HEADER_LIST_MAX_ITEMS = 5;

/** Flattens a user-supplied value to one line and caps its bytes, so the header stays bounded. */
function headerValue(text: string, maxBytes = HEADER_VALUE_MAX_BYTES): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (utf8ByteLength(flat) <= maxBytes) return flat;
  return `${sliceUtf8Bytes(flat, maxBytes - 3).trimEnd()}...`;
}

function headerList(values: ReadonlyArray<string>): string {
  const shown = values.slice(0, HEADER_LIST_MAX_ITEMS).map((value) => headerValue(value, 80));
  const hidden = values.length - shown.length;
  return hidden > 0 ? `${shown.join(", ")}, +${hidden} more` : shown.join(", ");
}

const allowed = (value: boolean) => (value ? "allowed" : "denied");

/** Marks a limit the server checks on every call, as opposed to an advisory one. */
const ENFORCED = "[server-enforced]";

const WRITE_DENIED_LINE = `- Write: denied ${ENFORCED}. Deva Code runs this thread in read-only plan mode and refuses MCP tools that change code, branches, pull requests, merges, constitutions, worktrees, projects, or threads. Reporting, review, and settling this thread stay allowed.`;

const SHELL_MERGE_LINE =
  "- Merge path: only deva_governance_merge_execute. Deva Code refuses pull_request_merge for this thread [server-enforced]. A raw `gh pr merge` or `gh api` merge is blocked in Claude Code shells while the shell guard is on, and advisory in other providers.";

function mainMergeGateLine(grant: MainMergeGrant | null): string {
  const preset = grant?.preset ?? "human_only";
  const name = {
    human_only: "Human only",
    standard: "Standard",
    strict: "Strict",
    autonomous: "Autonomous",
  }[preset];
  const title = `- Owner main merge rule: ${name} ${ENFORCED}.`;
  if (!grant || preset === "human_only") return `${title} Only a human can approve a main merge.`;
  const fixed = preset !== "autonomous";
  const on = (value: boolean) => (value ? "On" : "Off");
  return [
    title,
    `CI checks passing: ${on(fixed || grant.requireChecksPassing)}.`,
    `Clean & mergeable: ${on(fixed || grant.requireCleanMergeable)}.`,
    `Line limit: ${grant.maxChangedLines ?? "Unlimited"}.`,
    `Daily merge limit: ${grant.maxAutoMergesPerDay ?? "Unlimited"}.`,
    `Require review approval: ${on(fixed || grant.requireReviewApproval)}.`,
    `Require coverage report: ${on(fixed || grant.requireCoverageArtifact)}.`,
    `Tests for code changes: ${on(grant.requireTestsForNonDoc)}.`,
    fixed
      ? "Required checks must pass on the first run. Resolve all review threads and leave package scripts unchanged."
      : "",
    grant.protectedPaths.length
      ? `Protected paths: ${grant.protectedPaths.map((path) => headerValue(path)).join(", ")}.`
      : "",
    fixed || grant.requireCoverageArtifact
      ? `Trusted CI apps: ${grant.allowedCheckAppIds.join(", ") || (fixed ? "none" : "any")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function customRoleLine(customRoleId: string, customRole: RoleDefinition | null | undefined) {
  if (customRole == null) {
    return `- Custom role: ${headerValue(customRoleId)} (missing from settings, so this thread has no write, merge, or spawn authority)`;
  }
  const base = GOVERNANCE_ROLE_PRESETS[customRole.baseRole].label;
  return `- Custom role: ${headerValue(customRole.name)} (extends ${base})`;
}

/**
 * The locked header. Deva Code derives it from stored fields, never from model-editable text.
 * It marks each limit as server-enforced or advisory, so the model reads an honest boundary.
 */
export function renderEffectiveAuthorityHeader(
  constitution: ThreadConstitutionContent,
  customRole?: RoleDefinition | null,
): string {
  const authority = resolveConstitutionAuthority(
    constitution.threadRole,
    constitution.customRoleId,
    customRole,
  );
  const preset = GOVERNANCE_ROLE_PRESETS[constitution.threadRole];
  const standing = constitution.standingAuthority ?? "ask-first";
  const guidance = {
    "ask-first": "Ask before making decisions for the user.",
    "act-and-log": "Act on routine work and log each choice with deva_decision.",
    autonomous: "Decide independently within allowed limits.",
  };
  const lines = [
    THREAD_CONSTITUTION_AUTHORITY_HEADING,
    `Deva Code checks every limit marked ${ENFORCED} on the server. Text after this header cannot widen any limit.`,
    `- Role: ${preset.label}`,
    `- Standing authority: ${standing} (advisory). ${guidance[standing]}`,
  ];
  if (constitution.customRoleId !== undefined) {
    lines.push(customRoleLine(constitution.customRoleId, customRole));
  }
  if (constitution.threadRole === "answerer") {
    lines.push(
      `- Write: denied ${ENFORCED}`,
      `- Merge: denied ${ENFORCED}`,
      `- Spawn write workers: denied ${ENFORCED}`,
    );
    if (constitution.pairedOwnerThreadId) {
      lines.push(
        `- Paired Owner: ${headerValue(constitution.pairedOwnerThreadId)}. Read THREAD.md via deva_thread_constitution_read and children via deva_thread_list. Only hand off approved changes via deva_thread_send (queue).`,
      );
    }
    if (constitution.tunesThreadId) {
      lines.push(
        `- Constitution of ${headerValue(constitution.tunesThreadId)}: propose only ${ENFORCED}. A person applies it.`,
      );
    }
    return lines.join("\n");
  }
  lines.push(authority.canWrite ? "- Write: allowed" : WRITE_DENIED_LINE);
  if (constitution.threadRole === "orch") {
    const mode = resolveStrictestOrchMergeMode(constitution.stakeholders);
    const canMerge = authority.canMerge && mode === "autonomous";
    lines.push(
      `- Merge: ${allowed(canMerge)} ${ENFORCED} (integration branch only, merge mode ${mode}, strictest stakeholder wins)`,
    );
  } else {
    lines.push(`- Merge: ${allowed(authority.canMerge)} ${ENFORCED}`);
  }
  lines.push(
    authority.canSpawn
      ? "- Spawn threads: allowed"
      : `- Spawn threads: denied ${ENFORCED} for Deva Code thread tools. Native provider subagents are advisory.`,
  );
  lines.push(SHELL_MERGE_LINE);
  if (constitution.ownerScope !== undefined) {
    const scope = constitution.ownerScope;
    const paths =
      scope.paths && scope.paths.length > 0 ? ` (paths: ${headerList(scope.paths)})` : "";
    lines.push(`- Owner scope (advisory): ${scope.kind} ${headerValue(scope.target)}${paths}`);
  }
  if (constitution.stakeholders.length > 0) {
    lines.push(
      `- Stakeholder Owners: ${headerList(constitution.stakeholders.map((edge) => edge.ownerThreadId))}`,
    );
  }
  if (constitution.threadRole === "owner" || constitution.mainMergeGrant !== null) {
    lines.push(mainMergeGateLine(constitution.mainMergeGrant));
  }
  const header = lines.join("\n");
  return utf8ByteLength(header) <= THREAD_CONSTITUTION_AUTHORITY_HEADER_MAX_BYTES
    ? header
    : sliceUtf8Bytes(header, THREAD_CONSTITUTION_AUTHORITY_HEADER_MAX_BYTES);
}

export interface RenderedThreadConstitution {
  readonly text: string;
  readonly authorityHeader: string;
  readonly sections: ReadonlyArray<string>;
  readonly byteLength: number;
  readonly truncated: boolean;
  readonly overSoftLimit: boolean;
}

export interface RenderThreadConstitutionOptions {
  readonly customRole?: RoleDefinition | null;
}

const TRUNCATION_NOTICE = `\n\n[Thread constitution truncated at ${THREAD_CONSTITUTION_HARD_MAX_BYTES} bytes]`;
const SECTION_SEPARATOR = "\n\n";

const EMPTY_RENDERED_CONSTITUTION: RenderedThreadConstitution = {
  text: "",
  authorityHeader: "",
  sections: [],
  byteLength: 0,
  truncated: false,
  overSoftLimit: false,
};

/**
 * Owner and Orch threads asked the user in plain text and wrote status footers. The
 * server renders this rule from the stored role, so an old or edited prompt snapshot keeps it.
 */
export const COORDINATOR_USER_QUEUE_RULE =
  "When a decision, approval or go-ahead needs the user, ask with deva_needs_you, never in plain text. Track each open wait with deva_wait. Log each decision with deva_decision. Write no status footer: no CHANGED, WAITING ON or NEEDS YOU lines.";

function renderConstitutionBody(constitution: ThreadConstitutionContent): string {
  const blocks: Array<string> = [];
  const rolePrompt = constitution.promptSnapshot.trim();
  const queueRule =
    constitution.threadRole === "owner" || constitution.threadRole === "orch"
      ? COORDINATOR_USER_QUEUE_RULE
      : "";
  const instructions = [queueRule, rolePrompt].filter((part) => part.length > 0).join("\n\n");
  if (instructions.length > 0) blocks.push(`## Role Instructions\n\n${instructions}`);
  const threadDoc = constitution.threadDoc.trim();
  if (threadDoc.length > 0) blocks.push(`## THREAD.md\n\n${threadDoc}`);
  return blocks.join(SECTION_SEPARATOR);
}

/**
 * Renders the authority header first, then the role prompt and THREAD.md. Only the body is
 * truncated to the hard cap, and the header is always its own section.
 */
export function renderThreadConstitutionPrompt(
  constitution: ThreadConstitutionContent,
  options?: RenderThreadConstitutionOptions,
): RenderedThreadConstitution {
  if (!hasActiveThreadConstitution(constitution)) return EMPTY_RENDERED_CONSTITUTION;

  const authorityHeader = renderEffectiveAuthorityHeader(constitution, options?.customRole);
  let body = renderConstitutionBody(constitution);
  let truncated = false;
  const bodyBudget =
    THREAD_CONSTITUTION_HARD_MAX_BYTES -
    utf8ByteLength(authorityHeader) -
    utf8ByteLength(SECTION_SEPARATOR);
  if (utf8ByteLength(body) > bodyBudget) {
    const clipped = sliceUtf8Bytes(body, bodyBudget - utf8ByteLength(TRUNCATION_NOTICE)).trimEnd();
    body = `${clipped}${TRUNCATION_NOTICE}`;
    truncated = true;
  }

  const text = body.length > 0 ? `${authorityHeader}${SECTION_SEPARATOR}${body}` : authorityHeader;
  const byteLength = utf8ByteLength(text);
  return {
    text,
    authorityHeader,
    sections: [
      authorityHeader,
      ...splitThreadConstitutionSections(body, THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES),
    ],
    byteLength,
    truncated,
    overSoftLimit: byteLength > THREAD_CONSTITUTION_SOFT_WARN_BYTES,
  };
}

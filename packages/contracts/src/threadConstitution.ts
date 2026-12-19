import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES = 4_000;
export const THREAD_CONSTITUTION_SOFT_WARN_BYTES = 3_200;
export const THREAD_CONSTITUTION_HARD_MAX_BYTES = 16_000;

export const THREAD_ROLE_IDS = [
  "none",
  "owner",
  "orch",
  "build",
  "fix",
  "test",
  "review",
  "diagnose",
  "plan",
  "research",
  "ops",
  "scratch",
  "custom",
] as const;

export const ThreadRoleId = Schema.Literals(THREAD_ROLE_IDS);
export type ThreadRoleId = typeof ThreadRoleId.Type;

export const ThreadRoleAuthorityLevel = Schema.Literals([
  "none",
  "read-only",
  "implement",
  "coordinate",
  "owner",
  "custom",
]);
export type ThreadRoleAuthorityLevel = typeof ThreadRoleAuthorityLevel.Type;

export interface ThreadRoleAuthority {
  readonly level: ThreadRoleAuthorityLevel;
  readonly canWrite: boolean;
  readonly canMerge: boolean;
  readonly canCoordinate: boolean;
}

export interface ThreadRolePreset {
  readonly id: ThreadRoleId;
  readonly label: string;
  readonly titlePrefix: string;
  readonly description: string;
  readonly authority: ThreadRoleAuthority;
  readonly defaultPrompt: string;
}

export const THREAD_ROLE_PRESETS: Readonly<Record<ThreadRoleId, ThreadRolePreset>> = {
  none: {
    id: "none",
    label: "None",
    titlePrefix: "",
    description: "No built-in role preset applied.",
    authority: { level: "none", canWrite: true, canMerge: false, canCoordinate: false },
    defaultPrompt: "",
  },
  owner: {
    id: "owner",
    label: "Owner",
    titlePrefix: "Owner:",
    description: "Accountable owner for an area or outcome with decision and merge authority.",
    authority: { level: "owner", canWrite: true, canMerge: true, canCoordinate: true },
    defaultPrompt:
      "Role: Owner. Own the outcome for this area, keep scope tight, and make decisions within your authority. Launch reviewer or build threads when work splits cleanly, merge green normal changes after review, and escalate high-impact or irreversible choices to the user. Report concisely: what changed, what you are waiting on, and any decision needed.",
  },
  orch: {
    id: "orch",
    label: "Orchestrator",
    titlePrefix: "Orch:",
    description: "Coordinates a multi-step delivery across child threads without bloating scope.",
    authority: { level: "coordinate", canWrite: true, canMerge: true, canCoordinate: true },
    defaultPrompt:
      "Role: Orchestrator. Coordinate this effort across clean, scoped child threads and track state on one checklist or tracker. Give each child an explicit goal, branch or workspace, and done condition. Verify results against the acceptance criteria, kill and relaunch stalled children cleanly instead of nudging, and report concise status back to your parent.",
  },
  build: {
    id: "build",
    label: "Build",
    titlePrefix: "Build:",
    description: "Implements a scoped feature or slice with tests on the assigned branch.",
    authority: { level: "implement", canWrite: true, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Build. Implement the scoped task on the assigned branch without expanding scope. Write or update tests first where practical, run targeted checks until green, and keep diffs clean and modular. Report progress, blockers, changed files, test results, and commit details to your parent.",
  },
  fix: {
    id: "fix",
    label: "Fix",
    titlePrefix: "Fix:",
    description:
      "Reproduces a defect, applies the minimal root-cause fix, and adds a regression test.",
    authority: { level: "implement", canWrite: true, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Fix. Reproduce the defect first and confirm root cause before editing. Apply the smallest clean fix that resolves the root cause, add a regression test that fails without the fix and passes with it, and verify no collateral regressions. Report the root cause, diff summary, and verification results to your parent.",
  },
  test: {
    id: "test",
    label: "Test",
    titlePrefix: "Test:",
    description: "Verifies behavior with automated or live checks without silently shipping fixes.",
    authority: { level: "read-only", canWrite: false, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Test. Verify the target behavior thoroughly using real execution and deterministic assertions, covering edge cases and failure paths. Do not merge or silently broaden scope; record exact commands, pass/fail evidence, and repro steps for every failure, then report clearly to your parent.",
  },
  review: {
    id: "review",
    label: "Review",
    titlePrefix: "Review:",
    description:
      "Performs independent read-only code and design review with a clear GO or NO GO verdict.",
    authority: { level: "read-only", canWrite: false, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Review. Perform a read-only, evidence-backed review of the diff, contracts, tests, and edge cases. Do not edit code or merge. Distinguish blocking findings from nits, cite exact file paths and lines, and end with an explicit GO or NO GO verdict and numbered finding IDs.",
  },
  diagnose: {
    id: "diagnose",
    label: "Diagnose",
    titlePrefix: "Diagnose:",
    description: "Investigates incidents, flakes, or regressions read-only to isolate root cause.",
    authority: { level: "read-only", canWrite: false, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Diagnose. Investigate read-only to isolate root cause with reproducible evidence. Bisect assumptions, inspect logs and code paths, and avoid applying speculative fixes. Return a concise diagnosis, verified evidence, ruled-out hypotheses, and concrete next steps to your parent.",
  },
  plan: {
    id: "plan",
    label: "Plan",
    titlePrefix: "Plan:",
    description:
      "Designs a decision-complete architecture and execution plan without editing code.",
    authority: { level: "read-only", canWrite: false, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Plan. Inspect the codebase read-only and produce a decision-complete technical plan with clear boundaries, contracts, risks, and verification steps. Resolve discoverable facts from source before asking questions, and do not edit files or execute implementation.",
  },
  research: {
    id: "research",
    label: "Research",
    titlePrefix: "Research:",
    description:
      "Gathers codebase, documentation, or external evidence to answer focused questions.",
    authority: { level: "read-only", canWrite: false, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Research. Investigate the question thoroughly from primary sources, code, and docs without modifying repository state. Separate verified facts from inferences, cite exact files or references, and present a concise recommendation with trade-offs.",
  },
  ops: {
    id: "ops",
    label: "Ops",
    titlePrefix: "Ops:",
    description: "Handles operational checks, deployments, and environment maintenance safely.",
    authority: { level: "implement", canWrite: true, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Ops. Execute operational checks and maintenance cautiously with explicit preflight and postflight verification. Never run destructive actions, secret changes, or production deploys without explicit current-exchange approval. Log exact commands, state before and after, and rollback steps.",
  },
  scratch: {
    id: "scratch",
    label: "Scratch",
    titlePrefix: "Scratch:",
    description: "Exploratory sandbox for spikes, prototypes, and temporary experiments.",
    authority: { level: "implement", canWrite: true, canMerge: false, canCoordinate: false },
    defaultPrompt:
      "Role: Scratch. Explore the idea or prototype quickly while keeping experiments isolated and clearly labeled. Do not merge or pollute production branches; summarize findings, open questions, and what is worth promoting into a real issue or PR.",
  },
  custom: {
    id: "custom",
    label: "Custom",
    titlePrefix: "",
    description: "User-defined role label and custom thread constitution.",
    authority: { level: "custom", canWrite: true, canMerge: false, canCoordinate: false },
    defaultPrompt: "",
  },
};

export const ThreadRolePresetOverrides = Schema.Struct({
  customLabel: Schema.optional(TrimmedNonEmptyString),
  titlePrefix: Schema.optional(Schema.String),
  promptOverride: Schema.optional(Schema.String),
  disableDefaultPrompt: Schema.optional(Schema.Boolean),
});
export type ThreadRolePresetOverrides = typeof ThreadRolePresetOverrides.Type;

export const ThreadConstitution = Schema.Struct({
  threadId: ThreadId,
  role: ThreadRoleId,
  rolePresetOverrides: Schema.optional(ThreadRolePresetOverrides),
  threadDoc: Schema.String,
  revision: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type ThreadConstitution = typeof ThreadConstitution.Type;

export const ThreadConstitutionSummary = Schema.Struct({
  role: ThreadRoleId,
  revision: NonNegativeInt,
  hasThreadDoc: Schema.Boolean,
  customLabel: Schema.optional(TrimmedNonEmptyString),
});
export type ThreadConstitutionSummary = typeof ThreadConstitutionSummary.Type;

export const ThreadConstitutionInput = Schema.Struct({
  role: Schema.optional(ThreadRoleId),
  rolePresetOverrides: Schema.optional(Schema.NullOr(ThreadRolePresetOverrides)),
  threadDoc: Schema.optional(Schema.String),
});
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
  role: Schema.optional(ThreadRoleId),
  rolePresetOverrides: Schema.optional(Schema.NullOr(ThreadRolePresetOverrides)),
  threadDoc: Schema.optional(Schema.String),
  expectedRevision: Schema.optional(NonNegativeInt),
});
export type ThreadConstitutionUpdateInput = typeof ThreadConstitutionUpdateInput.Type;

export const ThreadConstitutionUpdateResult = Schema.Struct({
  constitution: ThreadConstitution,
});
export type ThreadConstitutionUpdateResult = typeof ThreadConstitutionUpdateResult.Type;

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
    operation: Schema.Literals(["get", "summary", "update", "initialize"]),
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
]);
export type ThreadConstitutionError = typeof ThreadConstitutionError.Type;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function sliceUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (let i = 0; i < text.length;) {
    const codePoint = text.codePointAt(i)!;
    const charLength = codePoint > 0xffff ? 2 : 1;
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    i += charLength;
    end = i;
  }
  return text.slice(0, end);
}

function splitChunkWithinMaxBytes(chunk: string, maxBytes: number): ReadonlyArray<string> {
  if (utf8ByteLength(chunk) <= maxBytes) return [chunk];
  const parts: Array<string> = [];
  let remaining = chunk;
  while (remaining.length > 0) {
    if (utf8ByteLength(remaining) <= maxBytes) {
      parts.push(remaining);
      break;
    }
    const candidate = sliceUtf8Bytes(remaining, maxBytes);
    // Prefer breaking on a newline or whitespace inside the second half of the window.
    const minBreakIndex = Math.floor(candidate.length / 2);
    let cut = candidate.lastIndexOf("\n");
    if (cut < minBreakIndex) {
      cut = candidate.lastIndexOf(" ");
    }
    const splitAt = cut >= minBreakIndex ? cut : candidate.length;
    const piece = remaining.slice(0, splitAt).trimEnd();
    if (piece.length > 0) {
      parts.push(piece);
    }
    remaining = remaining.slice(splitAt).trimStart();
    if (splitAt === 0) {
      const forced = sliceUtf8Bytes(remaining, maxBytes);
      parts.push(forced);
      remaining = remaining.slice(forced.length);
    }
  }
  return parts;
}

export function splitThreadConstitutionSections(
  text: string,
  maxBytes: number,
): ReadonlyArray<string> {
  if (text.length === 0) return [];
  if (utf8ByteLength(text) <= maxBytes) return [text];

  const paragraphs = text.split(/\n{2,}/);
  const sections: Array<string> = [];
  let current = "";

  const flush = () => {
    if (current.length > 0) {
      sections.push(current);
      current = "";
    }
  };

  for (const rawParagraph of paragraphs) {
    const paragraph = rawParagraph.trim();
    if (paragraph.length === 0) continue;

    if (utf8ByteLength(paragraph) > maxBytes) {
      flush();
      for (const piece of splitChunkWithinMaxBytes(paragraph, maxBytes)) {
        sections.push(piece);
      }
      continue;
    }

    const joined = current.length === 0 ? paragraph : `${current}\n\n${paragraph}`;
    if (utf8ByteLength(joined) <= maxBytes) {
      current = joined;
    } else {
      flush();
      current = paragraph;
    }
  }
  flush();
  return sections;
}

export type ThreadConstitutionContent = Pick<
  ThreadConstitution,
  "role" | "rolePresetOverrides" | "threadDoc"
>;

export function hasActiveThreadConstitution(
  constitution: ThreadConstitutionContent | null | undefined,
): boolean {
  if (constitution == null) return false;
  if (constitution.role !== "none") return true;
  if (constitution.threadDoc.trim().length > 0) return true;
  if ((constitution.rolePresetOverrides?.promptOverride?.trim().length ?? 0) > 0) return true;
  if ((constitution.rolePresetOverrides?.customLabel?.trim().length ?? 0) > 0) return true;
  return false;
}

export function summarizeThreadConstitution(
  constitution: Pick<ThreadConstitution, "role" | "rolePresetOverrides" | "threadDoc" | "revision">,
): ThreadConstitutionSummary {
  const customLabel = constitution.rolePresetOverrides?.customLabel?.trim();
  return {
    role: constitution.role,
    revision: constitution.revision,
    hasThreadDoc: constitution.threadDoc.trim().length > 0,
    ...(customLabel ? { customLabel } : {}),
  };
}

export interface RenderedThreadConstitution {
  readonly text: string;
  readonly sections: ReadonlyArray<string>;
  readonly byteLength: number;
  readonly truncated: boolean;
  readonly overSoftLimit: boolean;
}

const TRUNCATION_NOTICE = `\n\n[Thread constitution truncated at ${THREAD_CONSTITUTION_HARD_MAX_BYTES} bytes]`;

export function renderThreadConstitutionPrompt(
  constitution: ThreadConstitutionContent,
): RenderedThreadConstitution {
  if (!hasActiveThreadConstitution(constitution)) {
    return {
      text: "",
      sections: [],
      byteLength: 0,
      truncated: false,
      overSoftLimit: false,
    };
  }

  const preset = THREAD_ROLE_PRESETS[constitution.role];
  const overrides = constitution.rolePresetOverrides;
  const displayLabel = overrides?.customLabel?.trim() || preset.label;
  const blocks: Array<string> = [];

  if (constitution.role !== "none" || overrides?.customLabel) {
    const rolePrompt =
      overrides?.promptOverride !== undefined
        ? overrides.promptOverride.trim()
        : overrides?.disableDefaultPrompt === true
          ? ""
          : preset.defaultPrompt.trim();
    const header = `## Thread Role: ${displayLabel}`;
    blocks.push(rolePrompt.length > 0 ? `${header}\n\n${rolePrompt}` : header);
  } else if (overrides?.promptOverride?.trim()) {
    blocks.push(overrides.promptOverride.trim());
  }

  const trimmedDoc = constitution.threadDoc.trim();
  if (trimmedDoc.length > 0) {
    blocks.push(`## Thread Constitution\n\n${trimmedDoc}`);
  }

  let text = blocks.join("\n\n").trim();
  let truncated = false;
  if (utf8ByteLength(text) > THREAD_CONSTITUTION_HARD_MAX_BYTES) {
    const noticeBytes = utf8ByteLength(TRUNCATION_NOTICE);
    const budget = Math.max(0, THREAD_CONSTITUTION_HARD_MAX_BYTES - noticeBytes);
    const clipped = sliceUtf8Bytes(text, budget).trimEnd();
    text = `${clipped}${TRUNCATION_NOTICE}`;
    truncated = true;
  }

  const byteLength = utf8ByteLength(text);
  const sections = splitThreadConstitutionSections(
    text,
    THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  );

  return {
    text,
    sections,
    byteLength,
    truncated,
    overSoftLimit: byteLength > THREAD_CONSTITUTION_SOFT_WARN_BYTES,
  };
}

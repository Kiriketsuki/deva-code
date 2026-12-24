import {
  buildMainMergeGrant,
  resolveConstitutionAuthority,
  type EnvironmentId,
  type MainMergeGrant,
  type MainMergeGrantPreset,
  type RoleDefinition,
  type ThreadConstitution,
  type ThreadConstitutionSummary,
  type ThreadId,
} from "@deva/contracts";
import { mSource, msg, type M, type Msg } from "gt-i18n";

/** Migration 167 added `thread_constitutions` with `main_merge_grant_json` and `mainMergePreset`. */
export const MERGE_RULES_MIN_DATABASE_MIGRATION = 167;

export const MERGE_RULES_PRESETS: ReadonlyArray<MainMergeGrantPreset> = [
  "human_only",
  "standard",
  "strict",
  "autonomous",
];

const PREVIEW_STAMP = { updatedAt: "1970-01-01T00:00:00.000Z", updatedBy: "preview" } as const;

export const MERGE_RULES_COPY = {
  settingsTitle: msg("Settings"),
  mergeRulesTitle: msg("Merge rules"),
  pauseMainMerges: msg("Pause main merges"),
  resumeMainMerges: msg("Resume main merges"),
  localMergeGuard: msg("Local merge guard"),
  pauseDescription: msg(
    "Pausing stops each merge of Deva Code into the default branch or a protected branch, also a merge that you approve. Merges on GitHub still work. Each Owner keeps its saved rule.",
  ),
  localMergeGuardDescription: msg`Blocks raw ${{ command: "gh pr merge" }} commands in Claude shell tools, so merges go through the Deva Code Merge rules. Other providers do not run this check.`,
  presets: {
    human_only: msg({ context: "main merge preset" })`Human only`,
    standard: msg({ context: "main merge preset" })`Standard`,
    strict: msg({ context: "main merge preset" })`Strict`,
    autonomous: msg({ context: "main merge preset" })`Autonomous`,
  } satisfies Readonly<Record<MainMergeGrantPreset, string | Msg>>,
} as const;

/** Machine-specific pause copy used when a screen names the selected computer. */
export function pauseDescriptionForMachine(machineLabel: string, resolve: M = mSource): string {
  return resolve(
    msg`Pausing stops each merge of Deva Code into the default branch or a protected branch on ${{ machine: machineLabel }}, also a merge that you approve. Merges on GitHub still work. Each Owner keeps its saved rule.`,
  );
}

function isMainMergePreset(value: string): value is MainMergeGrantPreset {
  return (
    value === "human_only" || value === "standard" || value === "strict" || value === "autonomous"
  );
}

export type ServerPresetSupport = "loading" | "supported" | "unsupported";

/**
 * Older servers omit `databaseMigration`, so an absent number on a loaded descriptor means the
 * server may not report `mainMergePreset`. A null/undefined descriptor means config still loads.
 */
export function resolveServerPresetSupport(
  environment: { readonly databaseMigration?: number | null | undefined } | null | undefined,
): ServerPresetSupport {
  if (environment === null || environment === undefined) return "loading";
  const migration = environment.databaseMigration;
  if (migration === null || migration === undefined) return "unsupported";
  return migration >= MERGE_RULES_MIN_DATABASE_MIGRATION ? "supported" : "unsupported";
}

function sameSortedStrings(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((value, index) => value === b[index]);
}

function sameSortedNumbers(left: ReadonlyArray<number>, right: ReadonlyArray<number>): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort((x, y) => x - y);
  const b = [...right].sort((x, y) => x - y);
  return a.every((value, index) => value === b[index]);
}

export function mainMergePresetLabel(preset: MainMergeGrantPreset, resolve: M = mSource): string {
  return resolve(MERGE_RULES_COPY.presets[preset]);
}

/** True when an Autonomous rule differs from the built-in Autonomous defaults. */
export function isCustomizedAutonomousGrant(grant: MainMergeGrant): boolean {
  if (grant.preset !== "autonomous") return false;
  const defaults = buildMainMergeGrant("autonomous", PREVIEW_STAMP);
  return (
    grant.requireChecksPassing !== defaults.requireChecksPassing ||
    grant.requireCleanMergeable !== defaults.requireCleanMergeable ||
    grant.requireReviewApproval !== defaults.requireReviewApproval ||
    grant.requireCoverageArtifact !== defaults.requireCoverageArtifact ||
    grant.requireTestsForNonDoc !== defaults.requireTestsForNonDoc ||
    grant.maxChangedLines !== defaults.maxChangedLines ||
    grant.maxAutoMergesPerDay !== defaults.maxAutoMergesPerDay ||
    !sameSortedStrings(grant.protectedPaths, defaults.protectedPaths) ||
    !sameSortedNumbers(grant.allowedCheckAppIds, defaults.allowedCheckAppIds)
  );
}

/** Uses the cached constitution only when its revision is at least the summary's revision. */
export function selectFreshCachedConstitution<
  T extends Pick<ThreadConstitution, "revision" | "mainMergeGrant" | "customRoleId">,
>(
  cached: T | null | undefined,
  summary: { readonly revision: number } | null | undefined,
): T | null {
  if (cached === null || cached === undefined) return null;
  if (summary !== null && summary !== undefined && cached.revision < summary.revision) {
    return null;
  }
  return cached;
}

/** One short summary for a preset when only the preset name is known. */
export function describeMainMergePreset(
  preset: MainMergeGrantPreset,
  resolve: M = mSource,
): string {
  if (preset === "human_only") {
    return resolve(msg("You approve each merge into main."));
  }
  if (preset === "autonomous") {
    return resolve(msg("Merges into main without asking you, when its saved requirements pass."));
  }
  const limits = buildMainMergeGrant(preset, PREVIEW_STAMP);
  const lines = String(limits.maxChangedLines);
  const merges = String(limits.maxAutoMergesPerDay);
  if (limits.requireTestsForNonDoc) {
    return limits.maxAutoMergesPerDay === 1
      ? resolve(
          msg`At most ${{ lines }} changed lines and 1 automatic merge a day. Code changes must include tests. CI, coverage, and independent review must pass.`,
        )
      : resolve(
          msg`At most ${{ lines }} changed lines and ${{ merges }} automatic merges a day. Code changes must include tests. CI, coverage, and independent review must pass.`,
        );
  }
  return limits.maxAutoMergesPerDay === 1
    ? resolve(
        msg`At most ${{ lines }} changed lines and 1 automatic merge a day. CI, coverage, and independent review must pass.`,
      )
    : resolve(
        msg`At most ${{ lines }} changed lines and ${{ merges }} automatic merges a day. CI, coverage, and independent review must pass.`,
      );
}

/** Honest summary for a loaded Autonomous rule, reflecting custom switches and caps. */
export function describeAutonomousRequirements(
  grant: MainMergeGrant,
  resolve: M = mSource,
): string {
  if (!isCustomizedAutonomousGrant(grant)) {
    return resolve(
      msg("Merges into main without asking you, when CI checks pass and the PR is clean."),
    );
  }
  const parts: Array<string> = [];
  if (!grant.requireChecksPassing) {
    parts.push(resolve(msg("CI checks off")));
  } else {
    parts.push(resolve(msg("CI checks on")));
  }
  if (!grant.requireCleanMergeable) {
    parts.push(resolve(msg("clean mergeability off")));
  }
  if (grant.requireReviewApproval) {
    parts.push(resolve(msg("review approval required")));
  }
  if (grant.requireCoverageArtifact) {
    parts.push(resolve(msg("coverage report required")));
  }
  if (grant.requireTestsForNonDoc) {
    parts.push(resolve(msg("tests required for code changes")));
  }
  if (grant.maxChangedLines !== null) {
    parts.push(resolve(msg`at most ${{ lines: String(grant.maxChangedLines) }} lines`));
  }
  if (grant.maxAutoMergesPerDay !== null) {
    parts.push(
      grant.maxAutoMergesPerDay === 1
        ? resolve(msg("at most 1 merge a day"))
        : resolve(msg`at most ${{ merges: String(grant.maxAutoMergesPerDay) }} merges a day`),
    );
  }
  if (grant.protectedPaths.length > 0) {
    parts.push(resolve(msg("protected paths set")));
  }
  if (grant.allowedCheckAppIds.length > 0) {
    parts.push(resolve(msg("trusted CI apps set")));
  }
  return resolve(
    msg`Merges into main without asking you, with custom requirements: ${{ details: parts.join(", ") }}.`,
  );
}

/** Reports custom-role merge blocks only when the machine's custom-role list is loaded. */
export function resolveOwnerCustomRoleMergeStatus(
  customRoleId: string | null | undefined,
  customRoles: ReadonlyArray<RoleDefinition> | null | undefined,
): {
  readonly customRoleDeniedMerge: boolean;
  readonly customRoleMissing: boolean;
} {
  if (!customRoleId || customRoles === null || customRoles === undefined) {
    return { customRoleDeniedMerge: false, customRoleMissing: false };
  }
  const matched = customRoles.find((role) => role.id === customRoleId);
  if (matched === undefined) {
    return { customRoleDeniedMerge: true, customRoleMissing: true };
  }
  const authority = resolveConstitutionAuthority("owner", customRoleId, matched);
  return { customRoleDeniedMerge: !authority.canMerge, customRoleMissing: false };
}

export type OwnerMergeRuleState =
  | "loading"
  | "paused"
  | "role_blocked"
  | "human_only"
  | "standard"
  | "strict"
  | "autonomous"
  | "autonomous_custom"
  | "unknown_preset"
  | "not_reported";

export interface ResolveOwnerMergeRuleInput {
  /** Raw preset from `ThreadConstitutionSummary.mainMergePreset` (accepts unknown strings from newer servers). */
  readonly preset?: string | null | undefined;
  /** Saved `MainMergeGrant` when full constitution is loaded. Never pass unsaved draft edits here. */
  readonly savedGrant?: MainMergeGrant | null | undefined;
  /** True when the thread has no `constitutionSummary` to read from. */
  readonly summaryMissing?: boolean | undefined;
  /** Whether the server config is still loading, supports `mainMergePreset`, or is an older server. */
  readonly serverPresetSupport?: ServerPresetSupport | undefined;
  /** True while server settings or constitution data are not yet ready, preventing a false flash. */
  readonly loading?: boolean | undefined;
  readonly machinePaused: boolean;
  readonly customRoleDeniedMerge?: boolean | undefined;
  readonly customRoleMissing?: boolean | undefined;
}

export interface OwnerMergeRuleView {
  readonly effectiveLabel: string;
  readonly savedRuleLabel: string | null;
  readonly summary: string;
  readonly source: string;
  readonly tone: "default" | "warning" | "info" | "muted";
  readonly state: OwnerMergeRuleState;
}

/** Resolves the effective merge rule, meaning, and source for one Owner thread. */
export function resolveOwnerMergeRule(
  input: ResolveOwnerMergeRuleInput,
  resolve: M = mSource,
): OwnerMergeRuleView {
  if (input.loading === true || input.serverPresetSupport === "loading") {
    return {
      effectiveLabel: "",
      savedRuleLabel: null,
      summary: resolve(msg("Loading merge rule…")),
      source: "",
      tone: "muted",
      state: "loading",
    };
  }

  let savedState: Exclude<OwnerMergeRuleState, "loading" | "paused" | "role_blocked">;
  let savedRuleLabel: string;
  let savedSummary: string;
  let savedSource: string;

  if (input.savedGrant !== undefined) {
    if (input.savedGrant === null) {
      savedState = "human_only";
      savedRuleLabel = mainMergePresetLabel("human_only", resolve);
      savedSummary = describeMainMergePreset("human_only", resolve);
      savedSource = resolve(msg("Default"));
    } else if (isMainMergePreset(input.savedGrant.preset)) {
      if (input.savedGrant.preset === "autonomous") {
        const customized = isCustomizedAutonomousGrant(input.savedGrant);
        savedState = customized ? "autonomous_custom" : "autonomous";
        savedRuleLabel = customized
          ? resolve(msg("Autonomous (custom)"))
          : mainMergePresetLabel("autonomous", resolve);
        savedSummary = describeAutonomousRequirements(input.savedGrant, resolve);
      } else {
        savedState = input.savedGrant.preset;
        savedRuleLabel = mainMergePresetLabel(input.savedGrant.preset, resolve);
        savedSummary = describeMainMergePreset(input.savedGrant.preset, resolve);
      }
      savedSource = resolve(msg("Set in: this thread"));
    } else {
      savedState = "unknown_preset";
      savedRuleLabel = resolve(msg("Saved rule"));
      savedSummary = resolve(
        msg(
          "This server uses a merge rule that this app version does not recognize. Open this thread or update Deva Code.",
        ),
      );
      savedSource = resolve(msg("Set in: this thread"));
    }
  } else if (input.preset !== undefined && input.preset !== null) {
    if (isMainMergePreset(input.preset)) {
      savedState = input.preset;
      savedRuleLabel = mainMergePresetLabel(input.preset, resolve);
      savedSummary = describeMainMergePreset(input.preset, resolve);
      savedSource = resolve(msg("Set in: this thread"));
    } else {
      savedState = "unknown_preset";
      savedRuleLabel = resolve(msg("Saved rule"));
      savedSummary = resolve(
        msg(
          "This server uses a merge rule that this app version does not recognize. Open this thread or update Deva Code.",
        ),
      );
      savedSource = resolve(msg("Set in: this thread"));
    }
  } else if (input.summaryMissing === true || input.serverPresetSupport === "unsupported") {
    savedState = "not_reported";
    savedRuleLabel = resolve(msg("Rule not reported"));
    savedSummary = resolve(
      msg("This server does not report the merge rule here. Open this thread to check it."),
    );
    savedSource =
      input.serverPresetSupport === "unsupported"
        ? resolve(msg("Older server"))
        : resolve(msg("Not reported"));
  } else {
    savedState = "human_only";
    savedRuleLabel = mainMergePresetLabel("human_only", resolve);
    savedSummary = describeMainMergePreset("human_only", resolve);
    savedSource = resolve(msg("Default"));
  }

  if (input.machinePaused) {
    return {
      effectiveLabel: resolve(msg({ context: "state, main merges are paused" })`Paused`),
      savedRuleLabel,
      summary:
        savedState === "not_reported"
          ? resolve(msg("Main merges are paused on this machine."))
          : resolve(
              msg`Main merges are paused on this machine. Saved rule: ${{ rule: savedRuleLabel }}.`,
            ),
      source: resolve(msg("Paused on this machine")),
      tone: "warning",
      state: "paused",
    };
  }

  if (input.customRoleMissing === true || input.customRoleDeniedMerge === true) {
    return {
      effectiveLabel: resolve(msg("Blocked by role")),
      savedRuleLabel,
      summary:
        input.customRoleMissing === true
          ? resolve(msg("This thread uses a missing custom role, so it cannot merge."))
          : resolve(msg("This thread's custom role denies merges.")),
      source:
        input.customRoleMissing === true
          ? resolve(msg("Missing custom role"))
          : resolve(msg("Set in: custom role")),
      tone: "warning",
      state: "role_blocked",
    };
  }

  return {
    effectiveLabel: savedRuleLabel,
    savedRuleLabel,
    summary: savedSummary,
    source: savedSource,
    tone:
      savedState === "autonomous" || savedState === "autonomous_custom"
        ? "info"
        : savedState === "unknown_preset" || savedState === "not_reported"
          ? "muted"
          : "default",
    state: savedState,
  };
}

export interface OwnerMergeRuleThreadCandidate {
  readonly id: ThreadId;
  readonly environmentId?: EnvironmentId | undefined;
  readonly title: string;
  readonly archivedAt: string | null;
  readonly settledOverride?: "settled" | "active" | null | undefined;
  readonly settledAt?: string | null | undefined;
  readonly constitutionSummary?: ThreadConstitutionSummary | undefined;
}

export interface OwnerMergeRuleThreadItem<T extends OwnerMergeRuleThreadCandidate> {
  readonly thread: T;
  readonly settled: boolean;
}

function isOwnerThreadSettled(
  thread: Pick<OwnerMergeRuleThreadCandidate, "settledOverride" | "settledAt">,
): boolean {
  return (
    thread.settledOverride === "settled" ||
    (thread.settledOverride !== "active" && thread.settledAt != null)
  );
}

/** Active Owner threads on one machine first, then settled Owners. Archived Owners stay out. */
export function selectEnvironmentOwnerThreads<T extends OwnerMergeRuleThreadCandidate>(
  threads: ReadonlyArray<T>,
  environmentId: EnvironmentId,
): ReadonlyArray<OwnerMergeRuleThreadItem<T>> {
  const owners = threads
    .filter(
      (thread) =>
        (thread.environmentId === undefined || thread.environmentId === environmentId) &&
        thread.archivedAt === null &&
        thread.constitutionSummary?.threadRole === "owner",
    )
    .map((thread) => ({ thread, settled: isOwnerThreadSettled(thread) }));

  // Hermes lacks Array.prototype.toSorted.
  return owners.sort((left, right) => {
    if (left.settled !== right.settled) return left.settled ? 1 : -1;
    const titleOrder = left.thread.title.localeCompare(right.thread.title);
    return titleOrder !== 0 ? titleOrder : left.thread.id.localeCompare(right.thread.id);
  });
}

function withPeriod(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** One combined screen-reader label: thread name, settled status if set, rule, meaning, source. */
export function formatOwnerMergeRuleAccessibilityLabel(
  input: {
    readonly threadTitle: string;
    readonly rule: OwnerMergeRuleView;
    readonly settled?: boolean | undefined;
  },
  resolve: M = mSource,
): string {
  const parts = [
    withPeriod(input.threadTitle),
    ...(input.settled === true ? [withPeriod(resolve(msg("Settled")))] : []),
    withPeriod(input.rule.effectiveLabel),
    withPeriod(input.rule.summary),
    withPeriod(input.rule.source),
  ].filter((part) => part.length > 0);
  return parts.join(" ");
}

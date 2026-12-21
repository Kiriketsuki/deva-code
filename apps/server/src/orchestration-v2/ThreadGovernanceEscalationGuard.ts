import {
  type GovernanceActor,
  type GovernanceRoleId,
  type MainMergeGrant,
  type StakeholderEdge,
  type ThreadConstitution,
  ThreadConstitutionEscalationForbiddenError,
  resolveConstitutionAuthority,
} from "@deva/contracts";
import * as Effect from "effect/Effect";

import { findCustomRole, type ThreadRolePromptSources } from "./threadConstitutionRecord.ts";

/** `none` ranks with `worker`. The authority check catches a `worker -> none` spawn gain. */
const ROLE_RANK: Readonly<Record<GovernanceRoleId, number>> = {
  answerer: 0,
  reviewer: 0,
  worker: 1,
  none: 1,
  orch: 2,
  owner: 3,
};

/** `strict` is narrower than `standard`, so `strict -> standard` widens the grant. */
const GRANT_RANK = { human_only: 0, strict: 1, standard: 2, autonomous: 3 } as const;

const grantRank = (grant: MainMergeGrant | null) => (grant === null ? 0 : GRANT_RANK[grant.preset]);

const sortedIds = (ids: ReadonlyArray<number>) => [...ids].sort((a, b) => a - b);

const sameIds = (left: ReadonlyArray<number>, right: ReadonlyArray<number>) => {
  const a = sortedIds(left);
  const b = sortedIds(right);
  return a.length === b.length && a.every((id, index) => id === b[index]);
};

function roleEscalations(
  current: ThreadConstitution,
  next: ThreadConstitution,
  sources: ThreadRolePromptSources,
): ReadonlyArray<string> {
  const reasons: Array<string> = [];
  if (ROLE_RANK[next.threadRole] > ROLE_RANK[current.threadRole]) {
    reasons.push(`it raises the role from ${current.threadRole} to ${next.threadRole}`);
  }
  // A dangling custom role holds no authority, so clearing it is a widening only the user makes.
  const before = resolveConstitutionAuthority(
    current.threadRole,
    current.customRoleId,
    findCustomRole(sources, current.customRoleId),
  );
  const after = resolveConstitutionAuthority(
    next.threadRole,
    next.customRoleId,
    findCustomRole(sources, next.customRoleId),
  );
  for (const capability of ["canWrite", "canMerge", "canSpawn"] as const) {
    if (after[capability] && !before[capability]) {
      reasons.push(`it grants ${capability}`);
    }
  }
  return reasons;
}

function stakeholderEscalations(
  current: ReadonlyArray<StakeholderEdge>,
  next: ReadonlyArray<StakeholderEdge>,
): ReadonlyArray<string> {
  const reasons: Array<string> = [];
  const before = new Map(current.map((edge) => [edge.ownerThreadId, edge.orchMergeMode]));
  const after = new Map(next.map((edge) => [edge.ownerThreadId, edge.orchMergeMode]));
  for (const [owner, mode] of after) {
    const previous = before.get(owner);
    if (mode === "autonomous" && previous !== "autonomous") {
      reasons.push(
        previous === undefined
          ? `it adds an autonomous stakeholder edge for ${owner}`
          : `it loosens the stakeholder edge for ${owner} to autonomous`,
      );
    }
  }
  for (const [owner, mode] of before) {
    if (mode === "report_to_owner" && !after.has(owner)) {
      reasons.push(`it removes the capping stakeholder ${owner}`);
    }
  }
  return reasons;
}

function grantEscalations(
  current: MainMergeGrant | null,
  next: MainMergeGrant | null,
): ReadonlyArray<string> {
  if (next === null || next.preset === "human_only") return [];
  if (grantRank(next) > grantRank(current)) {
    return [`it widens the main merge grant to ${next.preset}`];
  }
  if (current === null || current.preset === "human_only") return [];
  const reasons: Array<string> = [];
  if (
    current.maxChangedLines !== null &&
    (next.maxChangedLines === null || next.maxChangedLines > current.maxChangedLines)
  )
    reasons.push("it raises maxChangedLines");
  if (
    current.maxAutoMergesPerDay !== null &&
    (next.maxAutoMergesPerDay === null || next.maxAutoMergesPerDay > current.maxAutoMergesPerDay)
  ) {
    reasons.push("it raises maxAutoMergesPerDay");
  }
  for (const key of [
    "requireTestsForNonDoc",
    "requireChecksPassing",
    "requireCleanMergeable",
    "requireReviewApproval",
    "requireCoverageArtifact",
  ] as const) {
    if (current[key] && !next[key]) reasons.push(`it turns off ${key}`);
  }
  const kept = new Set(next.protectedPaths);
  const removed = current.protectedPaths.filter((path) => !kept.has(path));
  if (removed.length > 0) reasons.push(`it removes protected paths ${removed.join(", ")}`);
  if (!sameIds(current.allowedCheckAppIds, next.allowedCheckAppIds)) {
    reasons.push("it changes allowedCheckAppIds");
  }
  return reasons;
}

const standingRank = { "ask-first": 0, "act-and-log": 1, autonomous: 2 };

/**
 * Lists every way `next` widens the authority of `current`. Narrowing changes and THREAD.md edits
 * produce no reason.
 */
function findConstitutionEscalations(
  current: ThreadConstitution,
  next: ThreadConstitution,
  sources: ThreadRolePromptSources,
): ReadonlyArray<string> {
  return [
    ...(standingRank[next.standingAuthority ?? "ask-first"] >
    standingRank[current.standingAuthority ?? "ask-first"]
      ? ["raised standing authority"]
      : []),
    ...roleEscalations(current, next, sources),
    ...stakeholderEscalations(current.stakeholders, next.stakeholders),
    ...grantEscalations(current.mainMergeGrant, next.mainMergeGrant),
  ];
}

/** Only the user can widen authority. An agent can narrow it or edit the thread document. */
export const assertConstitutionChangeAllowed = (
  actor: GovernanceActor,
  current: ThreadConstitution,
  next: ThreadConstitution,
  sources: ThreadRolePromptSources,
): Effect.Effect<void, ThreadConstitutionEscalationForbiddenError> => {
  if (actor.kind === "user") return Effect.void;
  const reasons = findConstitutionEscalations(current, next, sources);
  return reasons.length === 0
    ? Effect.void
    : Effect.fail(
        new ThreadConstitutionEscalationForbiddenError({
          threadId: current.threadId,
          reason: `Only the user can widen authority. ${reasons.map((reason) => `${reason[0]?.toUpperCase()}${reason.slice(1)}.`).join(" ")}`,
        }),
      );
};

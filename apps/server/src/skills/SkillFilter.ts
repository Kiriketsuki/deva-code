import type { CentralSkillSummary, ProjectId, ProviderInstanceId, ThreadId } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Session identity passed into per-session skill filtering seams (e.g. environment templates). */
export interface SkillFilterContext {
  readonly threadId?: ThreadId | undefined;
  readonly sessionId?: string | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly isRemoteSession: boolean;
}

export type JitSkillUnlockScope = "turn" | "thread";

/** Only server-verified human invocations (`"human"`) may grant JIT skill unlocks. */
export type SkillUnlockProvenance = "human" | "agent" | "system";

export interface JitSkillUnlockTarget {
  readonly threadId?: ThreadId | undefined;
  readonly sessionId?: string | undefined;
}

export type SkillFilterPredicate = (
  skill: Pick<CentralSkillSummary, "id" | "name" | "source" | "tags">,
  context: SkillFilterContext,
) => boolean;

/** Per-session skill visibility rules evaluated case-insensitively on skill id and name. */
export interface SkillFilter {
  readonly allow?: ReadonlyArray<string> | undefined;
  readonly deny?: ReadonlyArray<string> | undefined;
  readonly predicate?: SkillFilterPredicate | undefined;
  /** Skills elevated via server-verified human JIT unlock; bypass allow/deny/predicate rules. */
  readonly jitUnlockedSkills?: ReadonlyArray<string> | undefined;
}

const normalizeKey = (value: string) => value.trim().toLowerCase();

export function withJitUnlockedSkills(
  filter: SkillFilter | undefined,
  unlocked: ReadonlySet<string>,
): SkillFilter | undefined {
  if (filter === undefined || unlocked.size === 0) return filter;
  const merged = new Set<string>([
    ...(filter.jitUnlockedSkills ?? []).map(normalizeKey),
    ...unlocked,
  ]);
  return {
    ...filter,
    jitUnlockedSkills: [...merged],
  };
}

export function matchesSkillFilter(
  skill: Pick<CentralSkillSummary, "id" | "name" | "source" | "tags">,
  filter: SkillFilter | undefined,
  context: SkillFilterContext,
): boolean {
  if (filter === undefined) return true;
  const idKey = normalizeKey(skill.id);
  const nameKey = normalizeKey(skill.name);
  if (filter.jitUnlockedSkills !== undefined && filter.jitUnlockedSkills.length > 0) {
    const unlocked = new Set(filter.jitUnlockedSkills.map(normalizeKey));
    if (unlocked.has(idKey) || unlocked.has(nameKey)) return true;
  }
  if (filter.allow !== undefined) {
    const allowed = new Set(filter.allow.map(normalizeKey));
    if (!allowed.has(idKey) && !allowed.has(nameKey)) return false;
  }
  if (filter.deny !== undefined) {
    const denied = new Set(filter.deny.map(normalizeKey));
    if (denied.has(idKey) || denied.has(nameKey)) return false;
  }
  if (filter.predicate !== undefined && !filter.predicate(skill, context)) {
    return false;
  }
  return true;
}

export class SkillSessionFilter extends Context.Service<
  SkillSessionFilter,
  {
    readonly resolveFilter: (context: SkillFilterContext) => Effect.Effect<SkillFilter | undefined>;
  }
>()("deva/skills/SkillFilter/SkillSessionFilter") {}

export const layerAllowAll = Layer.succeed(
  SkillSessionFilter,
  SkillSessionFilter.of({
    resolveFilter: Effect.fn("SkillSessionFilter.resolveFilter")(() => Effect.undefined),
  }),
);

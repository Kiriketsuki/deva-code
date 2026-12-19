import type { CentralSkillSummary, ProjectId, ProviderInstanceId, ThreadId } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** Session identity passed into per-session skill filtering seams (e.g. environment templates). */
export interface SkillFilterContext {
  readonly threadId?: ThreadId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly isRemoteSession: boolean;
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
}

const normalizeKey = (value: string) => value.trim().toLowerCase();

export function matchesSkillFilter(
  skill: Pick<CentralSkillSummary, "id" | "name" | "source" | "tags">,
  filter: SkillFilter | undefined,
  context: SkillFilterContext,
): boolean {
  if (filter === undefined) return true;
  const idKey = normalizeKey(skill.id);
  const nameKey = normalizeKey(skill.name);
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

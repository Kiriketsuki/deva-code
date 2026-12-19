import type { ServerProviderSkill } from "@deva/contracts";
import {
  isProviderSkillUserInvocable,
  providerSkillSearchText,
} from "@deva/client-runtime/providerSkills";
import { scoreQueryMatch } from "@deva/shared/searchRanking";

/** Lower is better; `null` when the skill does not match. */
export function scoreSlashSkillQuery(skill: ServerProviderSkill, query: string): number | null {
  if (!isProviderSkillUserInvocable(skill)) return null;
  const normalizedQuery = providerSkillSearchText(query);
  const skillQuery =
    normalizedQuery === "skill"
      ? ""
      : normalizedQuery.startsWith("skill:")
        ? normalizedQuery.slice("skill:".length)
        : normalizedQuery;
  if (!skillQuery) return 0;
  const scores = [
    scoreQueryMatch({
      value: providerSkillSearchText(skill.name),
      query: skillQuery,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: providerSkillSearchText(skill.displayName),
      query: skillQuery,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
    }),
    scoreQueryMatch({
      value: providerSkillSearchText(skill.shortDescription),
      query: skillQuery,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
    scoreQueryMatch({
      value: providerSkillSearchText(skill.description),
      query: skillQuery,
      exactBase: 30,
      prefixBase: 32,
      boundaryBase: 34,
      includesBase: 36,
    }),
    scoreQueryMatch({
      value: providerSkillSearchText(skill.scope),
      query: skillQuery,
      exactBase: 40,
      prefixBase: 42,
      includesBase: 44,
    }),
    scoreQueryMatch({
      value: providerSkillSearchText(skill.source),
      query: skillQuery,
      exactBase: 41,
      prefixBase: 43,
      includesBase: 45,
    }),
  ].filter((score): score is number => score !== null);
  return scores.length > 0 ? Math.min(...scores) : null;
}

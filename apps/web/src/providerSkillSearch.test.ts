import { describe, expect, it } from "vite-plus/test";

import type { ServerProviderSkill } from "@deva/contracts";

import { searchProviderSkills } from "./providerSkillSearch";

function makeSkill(input: Partial<ServerProviderSkill> & Pick<ServerProviderSkill, "name">) {
  return {
    path: `/tmp/${input.name}/SKILL.md`,
    enabled: true,
    ...input,
  } satisfies ServerProviderSkill;
}

describe("searchProviderSkills", () => {
  // regression: #12098 unicode currency symbols must work as skill aliases
  it.each(["$"])("searches skills with a %s prefix", (prefix) => {
    const skill = makeSkill({ name: "review" });
    expect(searchProviderSkills([skill], `${prefix}review`)).toEqual([skill]);
  });

  it("uses fuzzy ranking for abbreviated queries", () => {
    const skills = [
      makeSkill({ name: "gh-fix-ci", displayName: "Gh Fix Ci" }),
      makeSkill({ name: "github", displayName: "Github" }),
      makeSkill({ name: "agent-browser", displayName: "Agent Browser" }),
    ];

    expect(searchProviderSkills(skills, "gfc").map((skill) => skill.name)).toEqual(["gh-fix-ci"]);
  });

  it("matches decomposed and composed text alike", () => {
    const korean = makeSkill({ name: "hangul-review", displayName: "한글 리뷰".normalize("NFD") });
    const french = makeSkill({ name: "notes", description: "Résumé du café".normalize("NFD") });
    const composed = makeSkill({ name: "cafe-notes", displayName: "Café notes" });

    expect(searchProviderSkills([korean, french], "한글")).toEqual([korean]);
    expect(searchProviderSkills([korean, french], "café")).toEqual([french]);
    expect(searchProviderSkills([composed], "café".normalize("NFD"))).toEqual([composed]);
  });

  it("searches merged central, project, and native skills with zero duplicates", () => {
    const skills = [
      makeSkill({
        name: "deploy",
        source: "project",
        scope: "project",
        description: "Repo deploy",
      }),
      makeSkill({
        name: "Deploy",
        source: "central",
        scope: "central",
        description: "Central deploy",
      }),
      makeSkill({
        name: "triage",
        source: "central",
        scope: "central",
        description: "Issue triage",
      }),
      makeSkill({ name: "native-help", source: "native", description: "Built-in help" }),
    ];

    expect(
      searchProviderSkills(skills, "").map((skill) => `${skill.name}:${skill.source}`),
    ).toEqual(["deploy:project", "triage:central", "native-help:native"]);
    expect(searchProviderSkills(skills, "central").map((skill) => skill.name)).toEqual(["triage"]);
  });
});

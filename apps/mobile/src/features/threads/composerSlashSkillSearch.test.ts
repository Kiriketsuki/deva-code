import { describe, expect, it } from "vite-plus/test";

import { scoreSlashSkillQuery } from "./composerSlashSkillSearch";

describe("scoreSlashSkillQuery", () => {
  it("matches decomposed and composed text alike", () => {
    const skill = {
      name: "hangul-review",
      path: "/tmp/hangul-review/SKILL.md",
      enabled: true,
      displayName: "한글 리뷰".normalize("NFD"),
      description: "Café notes",
    };

    expect(scoreSlashSkillQuery(skill, "skill:한글")).not.toBeNull();
    expect(scoreSlashSkillQuery(skill, "café".normalize("NFD"))).not.toBeNull();
  });

  it("scores central, project, and native sources and skips non-user-invocable skills", () => {
    const central = {
      name: "triage",
      path: "/central/triage/SKILL.md",
      enabled: true,
      source: "central" as const,
      scope: "central",
    };
    const project = {
      name: "deploy",
      path: "/repo/.agents/skills/deploy/SKILL.md",
      enabled: true,
      source: "project" as const,
      scope: "project",
    };
    const hidden = {
      name: "internal-only",
      path: "/central/internal-only/SKILL.md",
      enabled: true,
      source: "central" as const,
      userInvocable: false,
    };

    expect(scoreSlashSkillQuery(central, "skill:central")).not.toBeNull();
    expect(scoreSlashSkillQuery(project, "skill:project")).not.toBeNull();
    expect(scoreSlashSkillQuery(hidden, "skill:internal")).toBeNull();
  });
});

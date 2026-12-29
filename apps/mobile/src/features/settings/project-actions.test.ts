import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@deva/contracts";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import { expect, it } from "vite-plus/test";
import { actionList, actionPatch, replaceAction } from "./project-actions";

const setup = {
  id: "setup",
  name: "Setup",
  command: "npm ci",
  icon: "configure",
  runOnWorktreeCreate: true,
  runOnSettle: true,
} as const;
const check = {
  id: "check",
  name: "Check",
  command: "npm test",
  icon: "test",
  runOnWorktreeCreate: false,
} as const;
it("changes one automatic role without removing the other or touching a sibling project setting", () => {
  const project = { id: ProjectId.make("app"), scripts: [] };
  const other = { id: ProjectId.make("other"), scripts: [] };
  const defaults = applyServerSettingsPatch(
    { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true },
    actionPatch(null, [setup, check]),
  );
  const current = actionList(defaults, project);
  const next = replaceAction(current.scripts, { ...check, runOnSettle: true });
  const concurrent = applyServerSettingsPatch(defaults, {
    projectSettingsOverrides: { [project.id]: { defaultAutoPull: true } },
  });
  const saved = applyServerSettingsPatch(concurrent, actionPatch(project, next));
  expect(actionList(saved, project)).toEqual({
    custom: true,
    scripts: [
      { ...setup, runOnSettle: false },
      { ...check, runOnSettle: true },
    ],
  });
  expect(actionList(saved, other)).toEqual(current);
  expect(saved.projectSettingsOverrides[project.id]?.defaultAutoPull).toBe(true);
  const empty = applyServerSettingsPatch(saved, actionPatch(project, []));
  expect(actionList(empty, project)).toEqual({ custom: true, scripts: [] });
  const reset = applyServerSettingsPatch(empty, actionPatch(project, null));
  expect(actionList(reset, project)).toEqual(current);
  expect(reset.projectSettingsOverrides[project.id]?.defaultAutoPull).toBe(true);
});

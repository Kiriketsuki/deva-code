import type {
  ProjectId,
  ProjectScript,
  ServerSettings,
  ServerSettingsPatch,
} from "@deva/contracts";
import { resolveProjectScripts } from "@deva/shared/projectScripts";

export type ActionProject = { readonly id: ProjectId; readonly scripts: readonly ProjectScript[] };
export type ActionList = { readonly custom: boolean; readonly scripts: readonly ProjectScript[] };

export function actionList(settings: ServerSettings, project: ActionProject | null): ActionList {
  if (!project) return { custom: false, scripts: settings.defaultProjectScripts };
  const scripts = resolveProjectScripts(settings, project);
  const stored = settings.projectSettingsOverrides[project.id]?.defaultProjectScripts;
  const legacy = settings.projectScriptOverrides[project.id];
  const custom =
    stored !== undefined ||
    (!settings.projectSettingsFolded &&
      (legacy !== undefined ? legacy !== null : project.scripts.length > 0));
  return { custom, scripts };
}

export function actionPatch(
  project: ActionProject | null,
  scripts: readonly ProjectScript[] | null,
): ServerSettingsPatch {
  // The server folds this field into the current project entry and keeps concurrent sibling edits.
  return project
    ? { projectScriptOverrides: { [project.id]: scripts } }
    : { defaultProjectScripts: scripts ?? [] };
}

export function replaceAction(scripts: readonly ProjectScript[], action: ProjectScript) {
  const next = scripts.map((s) =>
    s.id === action.id
      ? action
      : {
          ...s,
          ...(action.runOnWorktreeCreate && s.runOnWorktreeCreate
            ? { runOnWorktreeCreate: false }
            : {}),
          ...(action.runOnSettle && s.runOnSettle ? { runOnSettle: false } : {}),
        },
  );
  if (!scripts.some((s) => s.id === action.id)) next.push(action);
  return next;
}

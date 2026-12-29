import type { EnvironmentProject } from "@deva/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  type ProjectScript,
} from "@deva/contracts";
import { projectScriptMenuLabel } from "@deva/shared/projectScriptsCopy";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";

import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { actionList, actionPatch, replaceAction, type ActionList } from "./project-actions";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { useComputerSetting } from "./useComputerSetting";

const icons = {
  test: "flask",
  lint: "checkmark.circle",
  configure: "wrench.and.screwdriver",
  build: "hammer",
  debug: "terminal",
  play: "play",
} as const;

export function ProjectActions() {
  const gt = useGT();
  const { selectedIds, selectedProjectKey, projectGroups } = useSettingsEnvironmentFilter();
  const { environments } = useEnvironments();
  const group = projectGroups.find((g) => g.key === selectedProjectKey);
  const entries = environments.flatMap((environment) => {
    if (selectedIds && !selectedIds.has(environment.environmentId)) return [];
    const projects: readonly (EnvironmentProject | null)[] =
      selectedProjectKey === null
        ? [null]
        : (group?.members
            .map((m) => m.project)
            .filter((p) => p.environmentId === environment.environmentId) ?? []);
    return projects.map((project) => (
      <ActionRow
        key={JSON.stringify([environment.environmentId, project?.id])}
        environment={environment}
        project={project}
      />
    ));
  });
  if (!entries.length) return null;
  return (
    <SettingsSection title={selectedProjectKey ? gt`Project actions` : gt`Default project actions`}>
      {entries}
    </SettingsSection>
  );
}

type Edit = {
  readonly before: ActionList;
  readonly defaults: readonly ProjectScript[];
  readonly action: ProjectScript | null;
  readonly operation: "edit" | "remove" | "reset";
  readonly review: boolean;
  readonly sent?: ActionList;
};

function ActionRow({
  environment,
  project,
}: {
  readonly environment: EnvironmentPresentation;
  readonly project: EnvironmentProject | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, label, connection } = environment;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const current = actionList(settings, project);
  const scope = project ? gt`${{ computer: label }} · ${{ folder: project.workspaceRoot }}` : label;
  const denial =
    !write || !operate
      ? gt`This connection cannot change actions.`
      : config?.environment.capabilities.projectSettingsOverrides !== true
        ? gt`Update this computer to edit actions.`
        : undefined;
  const { disabled, status, submit } = useComputerSetting(
    { environmentId, connected: connection.phase === "connected", config },
    ["defaultProjectScripts"],
    current,
    denial,
  );
  const stale =
    edit !== null &&
    (!Equal.equals(edit.before, current) ||
      (edit.operation === "reset" && !Equal.equals(edit.defaults, settings.defaultProjectScripts)));
  if (edit?.sent && !disabled && Equal.equals(edit.sent, current)) setEdit(null);
  else if (edit?.review && (disabled || stale)) setEdit({ ...edit, review: false });
  const action = edit?.action;
  const valid = action && action.name.trim() && action.command.trim();
  const locked = disabled || stale;
  function start(next: ProjectScript | null) {
    setAdvanced(false);
    setEdit({
      before: current,
      defaults: settings.defaultProjectScripts,
      action: next,
      operation: next ? "edit" : "reset",
      review: !next,
    });
  }
  function change(patch: Partial<ProjectScript>) {
    if (!edit || !action || locked) return;
    setEdit({ ...edit, action: { ...action, ...patch }, review: false, sent: undefined });
  }
  function save() {
    if (!edit?.review || locked) return;
    let scripts: readonly ProjectScript[] | null = null;
    if (edit.operation === "remove" && action)
      scripts = current.scripts.filter((s) => s.id !== action.id);
    if (edit.operation === "edit") {
      if (!valid) return;
      const { previewUrl, autoOpenPreview, ...rest } = action;
      scripts = replaceAction(current.scripts, {
        ...rest,
        name: action.name.trim(),
        command: action.command.trim(),
        ...(previewUrl?.trim()
          ? { previewUrl: previewUrl.trim(), autoOpenPreview: autoOpenPreview ?? false }
          : {}),
      });
    }
    const next = {
      custom: project !== null && scripts !== null,
      scripts: scripts ?? settings.defaultProjectScripts,
    };
    if (Equal.equals(next, current)) {
      setEdit(null);
      return;
    }
    setEdit({ ...edit, review: false, sent: next });
    void submit(next, actionPatch(project, scripts));
  }
  const iconLabels = {
    play: gt`Play`,
    build: gt`Build`,
    configure: gt`Configure`,
    test: gt`Test`,
    debug: gt`Debug`,
    lint: gt`Lint`,
  };
  const options = Object.entries(iconLabels);
  const preview =
    edit?.operation === "reset" ? settings.defaultProjectScripts : action ? [action] : [];
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Actions on ${{ scope }}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-14 flex-row items-center gap-3 px-4 py-3"
      >
        <SymbolView name="terminal" size={18} tintColorClassName="accent-icon" />
        <Text className="flex-1 text-base text-foreground">{scope}</Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={15}
          tintColorClassName="accent-icon"
        />
      </Pressable>
      {open ? (
        <View className="border-t border-border-subtle">
          {!edit ? (
            <>
              <Text className="px-4 pt-3 text-sm text-foreground-muted">
                {!project
                  ? gt`Applies to every project without its own actions.`
                  : current.custom
                    ? gt`This project has its own actions.`
                    : gt`Editing makes a copy for this project.`}
              </Text>
              {current.scripts.map((s) => (
                <ListActionRow
                  key={s.id}
                  icon={icons[s.icon]}
                  label={projectScriptMenuLabel(s, m)}
                  description={s.command}
                  disabled={disabled}
                  onPress={() => start(s)}
                />
              ))}
              <ListActionRow
                label={gt`Add action`}
                icon="plus"
                disabled={disabled}
                onPress={() =>
                  start({
                    id: uuidv4().slice(0, 24),
                    name: "",
                    command: "",
                    icon: "play",
                    runOnWorktreeCreate: false,
                  })
                }
              />
              {project && current.custom ? (
                <ListActionRow
                  label={gt`Use computer defaults`}
                  disabled={disabled}
                  onPress={() => start(null)}
                />
              ) : null}
            </>
          ) : (
            <View className="gap-2 py-3">
              {edit.review ? (
                <View className="gap-2 px-4">
                  <Text className="text-base font-t3-medium text-foreground">
                    {edit.operation === "reset"
                      ? gt`Replace project actions with computer defaults?`
                      : edit.operation === "remove"
                        ? gt`Remove this action?`
                        : gt`Save this command?`}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {project ? scope : gt`All projects that use defaults on ${{ computer: label }}`}
                  </Text>
                  {preview.map((s) => (
                    <View key={s.id} className="gap-1">
                      <Text className="text-base text-foreground">
                        {projectScriptMenuLabel(s, m)}
                      </Text>
                      <Text selectable className="text-sm text-foreground">
                        {s.command}
                      </Text>
                    </View>
                  ))}
                  {edit.operation !== "remove" &&
                  preview.some((s) => s.runOnSettle || s.runOnWorktreeCreate) ? (
                    <Text className="text-sm text-danger-foreground">{gt`These commands can run automatically. Only one action can hold each automatic role.`}</Text>
                  ) : null}
                </View>
              ) : action ? (
                <View className="gap-2">
                  <View className="gap-2 px-4">
                    <AppTextInput
                      accessibilityLabel={gt`Action name`}
                      placeholder={gt`Action name`}
                      value={action.name}
                      editable={!locked}
                      onChangeText={(name) => change({ name })}
                      className="min-h-12 rounded-xl bg-subtle px-3 text-base text-foreground"
                    />
                    <AppTextInput
                      accessibilityLabel={gt`Command`}
                      placeholder={gt`Command`}
                      value={action.command}
                      multiline
                      autoCorrect={false}
                      autoCapitalize="none"
                      editable={!locked}
                      onChangeText={(command) => change({ command })}
                      className="min-h-14 rounded-xl bg-subtle px-3 py-2 text-base text-foreground"
                    />
                    <View className="flex-row flex-wrap items-center gap-2">
                      <Menu
                        accessible
                        accessibilityRole="button"
                        accessibilityLabel={gt`Action icon`}
                        actions={options.map(([id, title]) => ({
                          id,
                          title,
                          state: action.icon === id ? "on" : "off",
                        }))}
                        onPressAction={({ nativeEvent }) => {
                          const icon = nativeEvent.event;
                          if (Object.hasOwn(iconLabels, icon))
                            change({ icon: icon as ProjectScript["icon"] });
                        }}
                      >
                        <ControlPill
                          icon={icons[action.icon]}
                          label={iconLabels[action.icon]}
                          accessibilityLabel={gt`Action icon`}
                        />
                      </Menu>
                      <Button label={gt`Advanced`} onPress={() => setAdvanced(!advanced)} />
                    </View>
                  </View>
                  {advanced ? (
                    <>
                      <SettingsSwitchRow
                        label={gt`Run automatically on worktree creation`}
                        value={action.runOnWorktreeCreate}
                        disabled={locked}
                        onValueChange={(v) => change({ runOnWorktreeCreate: v })}
                      />
                      {action.runOnWorktreeCreate ? (
                        <SettingsSwitchRow
                          label={gt`Wait before starting the agent`}
                          value={action.async === false}
                          disabled={locked}
                          onValueChange={(v) => change({ async: !v })}
                        />
                      ) : null}
                      <SettingsSwitchRow
                        label={gt`Run when the thread settles`}
                        value={!!action.runOnSettle}
                        disabled={locked}
                        onValueChange={(v) => change({ runOnSettle: v })}
                      />
                      <SettingsSwitchRow
                        label={gt`Stop when the thread settles`}
                        value={!!action.stopOnSettle}
                        disabled={locked}
                        onValueChange={(v) => change({ stopOnSettle: v })}
                      />
                      <AppTextInput
                        accessibilityLabel={gt`Preview URL`}
                        placeholder={gt`Preview URL`}
                        value={action.previewUrl ?? ""}
                        autoCorrect={false}
                        autoCapitalize="none"
                        editable={!locked}
                        onChangeText={(previewUrl) => change({ previewUrl })}
                        className="mx-4 min-h-12 rounded-xl bg-subtle px-3 text-base text-foreground"
                      />
                      {action.previewUrl?.trim() ? (
                        <SettingsSwitchRow
                          label={gt`Open preview automatically`}
                          disabled={locked}
                          value={!!action.autoOpenPreview}
                          onValueChange={(v) => change({ autoOpenPreview: v })}
                        />
                      ) : null}
                    </>
                  ) : null}
                </View>
              ) : null}
              <View className="flex-row flex-wrap justify-end gap-2 px-4">
                {!edit.review && action && current.scripts.some((s) => s.id === action.id) ? (
                  <Button
                    label={gt`Remove`}
                    tone="danger"
                    disabled={locked}
                    onPress={() =>
                      setEdit({
                        ...edit,
                        operation: "remove",
                        review: true,
                        action: current.scripts.find((s) => s.id === action.id) ?? null,
                      })
                    }
                  />
                ) : null}
                <Button
                  label={edit.review && edit.operation === "edit" ? gt`Back` : gt`Cancel`}
                  onPress={() =>
                    setEdit(
                      edit.review && edit.operation === "edit" ? { ...edit, review: false } : null,
                    )
                  }
                />
                {edit.review ? (
                  <Button
                    tone={edit.operation === "edit" ? "primary" : "danger"}
                    label={edit.operation === "remove" ? gt`Remove` : gt`Save`}
                    onPress={save}
                    disabled={locked}
                  />
                ) : action ? (
                  <Button
                    label={gt`Review`}
                    disabled={locked || !valid}
                    onPress={() => setEdit({ ...edit, operation: "edit", review: true })}
                  />
                ) : null}
              </View>
            </View>
          )}
          {disabled || stale || ((!edit || edit.sent) && status) ? (
            <Text
              accessibilityLiveRegion="polite"
              className="px-4 pb-3 text-sm text-foreground-muted"
            >
              {disabled
                ? status
                : stale
                  ? gt`Actions changed. Cancel to see the latest list.`
                  : status}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

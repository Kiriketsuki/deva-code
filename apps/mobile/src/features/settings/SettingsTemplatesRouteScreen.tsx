import {
  formatRoleAuthority,
  groupTemplateTiles,
} from "@deva/client-runtime/state/constitution-role";
import {
  describeOwnRole,
  isRoleOnEachMachine,
  listBuiltInRoles,
  listOwnRoles,
  ownPermissions,
  ownTools,
  type OwnRole,
} from "@deva/client-runtime/state/constitution-settings";
import { resolveServerPresetSupport } from "@deva/client-runtime/state/merge-rules";
import {
  AuthSettingsWriteScope,
  isBuiltInEnvironmentTemplateId,
  resolveEffectiveAuthority,
  type EnvironmentId,
  type GovernanceAuthority,
  type ServerSettings,
} from "@deva/contracts";
import {
  listEnvironmentTemplates,
  resolveEnvironmentTemplateById,
} from "@deva/shared/environmentTemplates";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsProjectOverridesSection } from "./components/SettingsProjectOverridesSection";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import type { RoleTarget } from "./role-editor";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";
import { roleIcons, TemplatePicker, TemplatePickerRow } from "./TemplatePicker";
import { useRoleLocks } from "./useRoleLocks";
import { useSettingsWriter } from "./useSettingsWriter";

/** Settings -> Constitutions: the role for new threads, the built-in roles and the own roles. */
export function SettingsTemplatesRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const project = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (project?.members.map((member) => member.project) ?? []) : null,
  );
  const writable = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();
  const [pendingWrites, setPendingWrites] = useState(0);
  const [picking, setPicking] = useState(false);
  const target = targets[0];
  const locks = useRoleLocks(target?.environment.environmentId ?? null);
  const unavailable = useUnavailableMessage(projectSelected);

  const managed = managedSettingReason(targets, ["defaultEnvironmentTemplateId"], m);
  const canWriteDefault =
    pendingWrites === 0 &&
    managed === undefined &&
    targets.every(
      ({ environment }) =>
        writable.has(environment.environmentId) &&
        resolveServerPresetSupport(environment.serverConfig.environment) !== "unsupported",
    );
  const write = (writes: ReturnType<typeof planMobileScopedSettingsPatch>) => {
    if (!canWriteDefault || writes.length === 0) return;
    setPendingWrites((count) => count + 1);
    void writeSettings(targets, writes).finally(() => setPendingWrites((count) => count - 1));
  };
  const machines = targets.map((entry) => entry.settings);
  const roles = target ? listEnvironmentTemplates(target.settings) : [];
  const offered = target
    ? roles.filter((role) => isRoleOnEachMachine(target.settings, machines, role.id))
    : [];
  const uniform = uniformMobileSetting(targets, "defaultEnvironmentTemplateId");
  const current = offered.some((role) => role.id === uniform) ? uniform : null;

  if (picking) {
    const back = () => setPicking(false);
    return (
      <SettingsScreen title={gt`New threads start as`} onBack={back} guardBack>
        <TemplatePicker
          templates={offered}
          selectedId={current}
          disabledReason={
            canWriteDefault ? undefined : (managed ?? gt`You cannot change the default role now.`)
          }
          onSelect={(id) =>
            write(
              planMobileScopedSettingsPatch(targets, projectSelected, {
                defaultEnvironmentTemplateId: id,
              }),
            )
          }
          onBack={back}
        />
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen title={gt`Constitutions`} guardBack={false} menus={[environmentMenu]}>
      <ScrollView
        // Android keeps the scroll offset of a covered page, and it then hides the one short line.
        key={target === undefined ? "unavailable" : "roles"}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {target === undefined || locks.outdated ? (
          <Text className="px-2 text-base text-foreground-muted">
            {locks.outdated && target ? locks.outdated : unavailable}
          </Text>
        ) : (
          <>
            {projectSelected ? (
              <SettingsProjectOverridesSection
                projectLabel={project?.label ?? gt`Unavailable project`}
                hasOverrides={targets.some(
                  (entry) => entry.sources.defaultEnvironmentTemplateId === "project",
                )}
                pending={pendingWrites > 0}
                disabled={!canWriteDefault}
                onClear={() =>
                  write(planMobileScopedSettingsClear(targets, ["defaultEnvironmentTemplateId"]))
                }
              />
            ) : null}
            <SettingsSection
              footer={
                managed ??
                gt`You can choose another role for each thread. A project can have its own default.`
              }
            >
              <TemplatePickerRow
                label={gt`New threads start as`}
                value={
                  current === null
                    ? gt`Mixed`
                    : (resolveEnvironmentTemplateById(target.settings, current)?.name ?? current)
                }
                onPress={() => setPicking(true)}
              />
            </SettingsSection>
            <RoleSections
              environmentId={target.environment.environmentId}
              settings={target.environment.serverConfig.settings}
              locks={locks}
            />
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

/** Why the page has no machine to show. */
function useUnavailableMessage(projectSelected: boolean): string {
  const gt = useGT();
  const { environments } = useEnvironments();
  const { selectedIds, selectedTargets } = useSettingsEnvironmentFilter();
  if (projectSelected && selectedTargets.length > 0) {
    return gt`Select a project with a checkout on a connected environment.`;
  }
  const waiting = environments.filter(
    (entry) => selectedIds === null || selectedIds.has(entry.environmentId),
  );
  const [first] = waiting;
  if (!first) return gt`Connect an environment to view and manage its roles.`;
  if (
    waiting.some(({ connection }) =>
      ["available", "connecting", "connected"].includes(connection.phase),
    )
  ) {
    return gt`Loading roles…`;
  }
  return waiting.length === 1
    ? gt`${{ environment: first.label }} is offline. Reconnect to view or change its roles.`
    : gt`Selected machines are offline. Reconnect a machine to view or change its roles.`;
}

function RoleSections(props: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
  readonly locks: ReturnType<typeof useRoleLocks>;
}) {
  const { environmentId, settings, locks } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  // The default above goes to each selected machine, but the roles are those of one machine.
  const machine = environments.length > 1 ? locks.label : undefined;
  const open = (role: RoleTarget) => navigation.navigate("SettingsRole", { environmentId, role });
  const locked = locks.lockedReason !== undefined;
  const builtInRoles = listBuiltInRoles(settings);
  const ownRoles = listOwnRoles(settings);

  const missingHalf = (role: OwnRole) => {
    if (role.tools && role.permissions) return undefined;
    if (role.canComplete) {
      return {
        label: role.tools ? gt`Set permissions` : gt`Add tools`,
        onPress: () => open({ kind: "own", id: role.id }),
      };
    }
    const source = ownTools(role);
    const permissions = ownPermissions(role);
    return {
      label: gt`Make a copy`,
      onPress: () => {
        if (source && permissions) open({ kind: "copy", source, permissions });
      },
    };
  };

  return (
    <>
      <SettingsSection
        title={machine ? gt`Built-in roles on ${{ machine }}` : gt`Built-in roles`}
        footer={locks.promptLockedReason ?? gt`You can change the prompt of a built-in role.`}
      >
        {groupTemplateTiles(builtInRoles.map((role) => role.template)).map((group) => (
          <View key={group.templates[0]!.id}>
            <Text
              accessibilityRole="header"
              textRole="label"
              className="px-4 pb-1 pt-3 font-t3-semibold text-foreground-muted"
            >
              {m(group.title)}
            </Text>
            {group.templates
              .flatMap((template) => builtInRoles.filter((role) => role.template === template))
              .map((role) => (
                <RoleRow
                  key={role.template.id}
                  icon={
                    isBuiltInEnvironmentTemplateId(role.template.id)
                      ? roleIcons[role.template.id]
                      : OWN_ROLE_ICON
                  }
                  name={role.template.name}
                  sentence={templatePickerDescription(role.template, m)}
                  edited={role.edited}
                  authority={resolveEffectiveAuthority(role.baseRole)}
                  onOpen={() => open({ kind: "builtIn", id: role.template.id })}
                />
              ))}
          </View>
        ))}
      </SettingsSection>
      <SettingsSection
        title={machine ? gt`Your roles on ${{ machine }}` : gt`Your roles`}
        {...(locks.lockedReason ? { footer: locks.lockedReason } : {})}
        trailing={
          <Button
            label={gt`New role`}
            icon="plus"
            disabled={locked}
            onPress={() => open({ kind: "new" })}
          />
        }
      >
        {ownRoles.length === 0 ? (
          <View className="gap-1 px-4 py-4">
            <Text className="text-foreground">
              <T>No roles of your own yet</T>
            </Text>
            <Text textRole="footnote" className="text-foreground-muted">
              <T>Make a new role, or open a built-in role and save it as your own.</T>
            </Text>
          </View>
        ) : (
          ownRoles.map((role, index) => (
            <RoleRow
              key={role.id}
              icon={OWN_ROLE_ICON}
              name={role.name}
              sentence={describeOwnRole(role, m)}
              separated={index > 0}
              authority={
                role.permissions
                  ? resolveEffectiveAuthority(role.permissions.baseRole, role.permissions)
                  : null
              }
              action={missingHalf(role)}
              locked={locked}
              onOpen={() => open({ kind: "own", id: role.id })}
            />
          ))
        )}
      </SettingsSection>
    </>
  );
}

const OWN_ROLE_ICON: AppSymbolName = "square.grid.2x2";

function RoleRow(props: {
  readonly icon: AppSymbolName;
  readonly name: string;
  readonly sentence: string;
  readonly edited?: boolean;
  readonly separated?: boolean;
  readonly authority: GovernanceAuthority | null;
  readonly action?: { readonly label: string; readonly onPress: () => void } | undefined;
  readonly locked?: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const editedLabel = props.edited
    ? gt({ context: "badge, prompt differs from the shipped default" })`Edited`
    : null;
  const rights = props.authority ? formatRoleAuthority(props.authority, m) : null;
  return (
    <View className={cn(props.separated && "border-t border-border-subtle")}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[props.name, editedLabel, props.sentence, rights]
          .filter(Boolean)
          .join(", ")}
        className="min-h-16 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
        onPress={props.onOpen}
      >
        <SymbolView name={props.icon} size={22} tintColorClassName="accent-icon" />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row flex-wrap items-center gap-x-2">
            <Text textRole="body" className="font-t3-medium text-foreground">
              {props.name}
            </Text>
            {editedLabel ? (
              <View className="rounded-full bg-warning/15 px-2 py-0.5">
                <Text className="font-t3-medium text-2xs text-warning-foreground">
                  {editedLabel}
                </Text>
              </View>
            ) : null}
          </View>
          <Text textRole="footnote" className="text-foreground">
            {props.sentence}
          </Text>
          {rights ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {rights}
            </Text>
          ) : null}
        </View>
        {props.action ? null : (
          <SymbolView name="chevron.right" size={14} tintColorClassName="accent-chevron" />
        )}
      </Pressable>
      {props.action ? (
        <View className="pb-3 pl-[46px] pr-4">
          <Button
            label={props.action.label}
            accessibilityLabel={gt`${{ label: props.action.label }}, ${{ value: props.name }}`}
            disabled={props.locked ?? false}
            onPress={props.action.onPress}
          />
        </View>
      ) : null}
    </View>
  );
}

import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  formatOwnerMergeRuleAccessibilityLabel,
  MERGE_RULES_COPY,
  pauseDescriptionForMachine,
  resolveOwnerCustomRoleMergeStatus,
  resolveOwnerMergeRule,
  resolveServerPresetSupport,
  selectEnvironmentOwnerThreads,
  selectFreshCachedConstitution,
  type OwnerMergeRuleThreadCandidate,
  type ServerPresetSupport,
} from "@deva/client-runtime/state/merge-rules";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type RoleDefinition,
  type ServerSettingsPatch,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { threadGovernanceEnvironment } from "../../state/threadGovernance";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  GovernanceCustomRolesSection,
  GovernanceRolePromptsSection,
} from "./components/GovernanceRoleSettings";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

function ruleToneClassName(tone: "default" | "warning" | "info" | "muted"): string {
  switch (tone) {
    case "warning":
      return "text-warning-foreground";
    case "info":
      return "text-primary-text";
    case "muted":
      return "text-foreground-muted";
    case "default":
      return "text-foreground";
  }
}

function OwnerMergeRuleRow(props: {
  readonly environmentId: EnvironmentId;
  readonly thread: OwnerMergeRuleThreadCandidate;
  readonly settled: boolean;
  readonly separated: boolean;
  readonly machinePaused: boolean;
  readonly serverPresetSupport: ServerPresetSupport;
  readonly customRoles: ReadonlyArray<RoleDefinition>;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const cached = useAtomValue(
    threadConstitutionEnvironment.cachedAtom(scopeThreadRef(props.environmentId, props.thread.id)),
  );
  const freshCached = selectFreshCachedConstitution(cached, props.thread.constitutionSummary);
  const customRoleStatus = resolveOwnerCustomRoleMergeStatus(
    freshCached !== null
      ? freshCached.customRoleId
      : props.thread.constitutionSummary?.customRoleId,
    props.customRoles,
  );
  const rule = resolveOwnerMergeRule(
    {
      preset: props.thread.constitutionSummary?.mainMergePreset,
      ...(freshCached !== null ? { savedGrant: freshCached.mainMergeGrant } : {}),
      summaryMissing: props.thread.constitutionSummary === undefined,
      serverPresetSupport: props.serverPresetSupport,
      machinePaused: props.machinePaused,
      ...customRoleStatus,
    },
    m,
  );
  const sourceLine = props.settled
    ? rule.source.length > 0
      ? gt`${{ source: rule.source }} · Settled`
      : gt`Settled`
    : rule.source;
  return (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={formatOwnerMergeRuleAccessibilityLabel(
        { threadTitle: props.thread.title, rule, settled: props.settled },
        m,
      )}
      onPress={props.onPress}
      className={
        props.separated
          ? "min-h-12 gap-1 border-t border-border-subtle px-4 py-3 active:opacity-70"
          : "min-h-12 gap-1 px-4 py-3 active:opacity-70"
      }
    >
      <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <Text
          numberOfLines={2}
          ellipsizeMode="tail"
          className="min-w-40 flex-1 font-t3-medium text-base text-foreground"
        >
          {props.thread.title}
        </Text>
        <View className="ml-auto shrink-0 flex-row items-center gap-1.5">
          {rule.effectiveLabel.length > 0 ? (
            <Text className={`font-t3-medium text-sm ${ruleToneClassName(rule.tone)}`}>
              {rule.effectiveLabel}
            </Text>
          ) : null}
          <SymbolView name="chevron.right" size={14} tintColorClassName="accent-chevron" />
        </View>
      </View>
      <Text className="text-sm text-foreground-muted">{rule.summary}</Text>
      {sourceLine.length > 0 ? (
        <Text className="text-xs text-foreground-muted">{sourceLine}</Text>
      ) : null}
    </Pressable>
  );
}

export type SettingsGovernanceRouteParams =
  | { readonly environmentId?: EnvironmentId | undefined }
  | undefined;

/**
 * Rules edit one environment at a time. A patch replaces the custom role list
 * whole, so a write to several environments would copy one list over the others.
 */
export function SettingsGovernanceRouteScreen({
  route,
}: StaticScreenProps<SettingsGovernanceRouteParams>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, selectedIds, selectEnvironment } = useSettingsEnvironmentFilter();
  const requestedEnvironmentId = route.params?.environmentId ?? null;
  const appliedRouteEnvRef = useRef<EnvironmentId | null>(null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- aligns the Settings machine filter with the route's machine once on entry
  useEffect(() => {
    if (requestedEnvironmentId === null || appliedRouteEnvRef.current === requestedEnvironmentId) {
      return;
    }
    appliedRouteEnvRef.current = requestedEnvironmentId;
    selectEnvironment(requestedEnvironmentId);
  }, [requestedEnvironmentId, selectEnvironment]);
  const { environments } = useEnvironments();
  const threadShells = useThreadShells();
  const scopedTargets =
    requestedEnvironmentId !== null && selectedIds === null
      ? selectedTargets.filter((entry) => entry.environmentId === requestedEnvironmentId)
      : selectedTargets;
  const target = resolveMobileSettingsTargets(scopedTargets, null)[0] ?? null;
  const environmentId = target?.environment.environmentId ?? null;
  const shellHasSnapshot = useEnvironmentShellHasSnapshot(environmentId);
  const writable = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const canWrite = environmentId !== null && writable.has(environmentId);
  const canSetKillSwitch = useAtomValue(
    threadGovernanceEnvironment.setKillSwitch.permissionAtom(environmentId),
  );
  const setKillSwitch = useAtomCommand(threadGovernanceEnvironment.setKillSwitch, {
    label: "governance kill switch",
    reportFailure: false,
  });
  const writeSettings = useSettingsWriter();
  const [pendingWrites, setPendingWrites] = useState(0);
  // The settings stream confirms the switch a moment after the RPC returns.
  const [pendingPaused, setPendingPaused] = useState<{
    readonly environmentId: EnvironmentId;
    readonly paused: boolean;
  } | null>(null);
  const [killSwitchBusyEnv, setKillSwitchBusyEnv] = useState<EnvironmentId | null>(null);
  const savedPaused = target?.settings.governanceMainAutoMergePaused ?? false;
  const activePendingPaused =
    pendingPaused !== null && pendingPaused.environmentId === environmentId
      ? pendingPaused.paused
      : null;
  if (activePendingPaused !== null && activePendingPaused === savedPaused) {
    setPendingPaused(null);
  }
  const killSwitchBusy = killSwitchBusyEnv !== null && killSwitchBusyEnv === environmentId;

  const pauseManagedReason =
    target === null
      ? undefined
      : managedSettingReason([target], ["governanceMainAutoMergePaused"], m);
  const guardManagedReason =
    target === null
      ? undefined
      : managedSettingReason([target], ["governanceLocalShellGuardEnabled"], m);

  const write = (patch: ServerSettingsPatch) => {
    if (target === null || !canWrite) return;
    setPendingWrites((count) => count + 1);
    void writeSettings([target], planMobileScopedSettingsPatch([target], false, patch)).finally(
      () => setPendingWrites((count) => count - 1),
    );
  };
  const setPaused = async (paused: boolean) => {
    if (environmentId === null || pauseManagedReason !== undefined) return;
    const targetEnvironmentId = environmentId;
    setKillSwitchBusyEnv(targetEnvironmentId);
    const result = await setKillSwitch({ environmentId: targetEnvironmentId, input: { paused } });
    setKillSwitchBusyEnv((current) => (current === targetEnvironmentId ? null : current));
    if (result._tag === "Success") {
      setPendingPaused({ environmentId: targetEnvironmentId, paused });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      paused ? gt`Could not pause main merges` : gt`Could not resume main merges`,
      error instanceof Error ? error.message : gt`Try again.`,
    );
  };

  const disabled = !canWrite || pendingWrites > 0;
  const paused = activePendingPaused ?? savedPaused;
  const ownerRows =
    environmentId === null ? [] : selectEnvironmentOwnerThreads(threadShells, environmentId);
  const serverPresetSupport = resolveServerPresetSupport(
    target?.environment.serverConfig.environment,
  );
  const unreadySelection =
    target === null
      ? environments.filter((entry) =>
          selectedIds !== null
            ? selectedIds.has(entry.environmentId)
            : requestedEnvironmentId !== null
              ? entry.environmentId === requestedEnvironmentId
              : true,
        )
      : [];
  const selectionConnecting =
    unreadySelection.length > 0 &&
    unreadySelection.every(
      (entry) =>
        entry.connection.phase === "available" ||
        entry.connection.phase === "connecting" ||
        (entry.connection.phase === "connected" && entry.serverConfig === null),
    );
  const unavailableMessage =
    unreadySelection.length === 0
      ? null
      : selectionConnecting
        ? unreadySelection.length === 1
          ? gt`Loading Merge rules for ${{ environment: unreadySelection[0]!.label }}…`
          : gt`Loading Merge rules…`
        : unreadySelection.length === 1
          ? gt`${{ environment: unreadySelection[0]!.label }} is offline. Reconnect to view or change Merge rules.`
          : gt`Selected machines are offline. Reconnect a machine to view or change Merge rules.`;

  return (
    <SettingsScreen title={gt`Rules`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {target === null ? (
          <Text className="px-2 text-base text-foreground-muted">
            {unavailableMessage ?? <T>Use the filter above to select a connected environment.</T>}
          </Text>
        ) : (
          <>
            {scopedTargets.length > 1 ? (
              <Text className="px-2 text-sm text-foreground-muted">
                {gt`Changes here apply to ${{ environment: target.environment.label }} only.`}
              </Text>
            ) : null}
            <SettingsSection
              title={m(MERGE_RULES_COPY.mergeRulesTitle)}
              footer={
                pauseManagedReason
                  ? gt`${{ policy: pauseManagedReason }} ${{ details: pauseDescriptionForMachine(target.environment.label, m) }}`
                  : pauseDescriptionForMachine(target.environment.label, m)
              }
            >
              <View className="gap-3 px-4 py-3">
                <Text className="text-base text-foreground">
                  {paused
                    ? gt`Paused on ${{ environment: target.environment.label }}`
                    : gt`Active on ${{ environment: target.environment.label }}`}
                </Text>
                <Button
                  label={
                    paused
                      ? m(MERGE_RULES_COPY.resumeMainMerges)
                      : m(MERGE_RULES_COPY.pauseMainMerges)
                  }
                  accessibilityLabel={
                    paused
                      ? gt`Resume main merges on ${{ environment: target.environment.label }}`
                      : gt`Pause main merges on ${{ environment: target.environment.label }}`
                  }
                  tone={paused ? "primary" : "danger"}
                  loading={killSwitchBusy}
                  fullWidth
                  disabled={!canSetKillSwitch || killSwitchBusy || pauseManagedReason !== undefined}
                  onPress={() => void setPaused(!paused)}
                />
              </View>
            </SettingsSection>
            <SettingsSection
              footer={
                guardManagedReason
                  ? gt`${{ policy: guardManagedReason }} Local merge guard applies to ${{ environment: target.environment.label }}.`
                  : gt`Local merge guard applies to ${{ environment: target.environment.label }}.`
              }
            >
              <SettingsSwitchRow
                label={m(MERGE_RULES_COPY.localMergeGuard)}
                subtitle={m(MERGE_RULES_COPY.localMergeGuardDescription)}
                disabled={disabled || guardManagedReason !== undefined}
                value={target.settings.governanceLocalShellGuardEnabled}
                onValueChange={(enabled) => write({ governanceLocalShellGuardEnabled: enabled })}
              />
            </SettingsSection>
            <SettingsSection
              title={gt`Owners`}
              footer={gt`Tap an Owner thread to change its merge rule in its Constitution.`}
            >
              {!shellHasSnapshot ? (
                <Text className="px-4 py-3 text-sm text-foreground-muted">
                  {gt`Loading Owners…`}
                </Text>
              ) : ownerRows.length === 0 ? (
                <Text className="px-4 py-3 text-sm text-foreground-muted">
                  {gt`No Owner threads on this machine.`}
                </Text>
              ) : (
                ownerRows.map(({ thread, settled }, index) => (
                  <OwnerMergeRuleRow
                    key={thread.id}
                    environmentId={target.environment.environmentId}
                    thread={thread}
                    settled={settled}
                    separated={index > 0}
                    machinePaused={paused}
                    serverPresetSupport={serverPresetSupport}
                    customRoles={target.settings.threadCustomRoles}
                    onPress={() =>
                      navigation.navigate("ThreadConstitution", {
                        environmentId: target.environment.environmentId,
                        threadId: thread.id,
                        focusSection: "main-merges",
                      })
                    }
                  />
                ))
              )}
            </SettingsSection>
            <GovernanceRolePromptsSection
              overrides={target.settings.threadRoleDefaultPrompts}
              disabled={disabled}
              onChange={write}
            />
            <GovernanceCustomRolesSection
              roles={target.settings.threadCustomRoles}
              disabled={disabled}
              onChange={write}
            />
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

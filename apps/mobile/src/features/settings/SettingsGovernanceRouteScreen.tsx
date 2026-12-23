import { T, useGT } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope, type ServerSettingsPatch } from "@deva/contracts";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentsWithScope } from "../../state/session";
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
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

/**
 * Rules edit one environment at a time. A patch replaces the custom role list
 * whole, so a write to several environments would copy one list over the others.
 */
export function SettingsGovernanceRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const target = resolveMobileSettingsTargets(selectedTargets, null)[0] ?? null;
  const environmentId = target?.environment.environmentId ?? null;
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
  const [pendingPaused, setPendingPaused] = useState<boolean | null>(null);
  const [killSwitchBusy, setKillSwitchBusy] = useState(false);
  const savedPaused = target?.settings.governanceMainAutoMergePaused ?? false;
  if (pendingPaused !== null && pendingPaused === savedPaused) setPendingPaused(null);

  const write = (patch: ServerSettingsPatch) => {
    if (target === null || !canWrite) return;
    setPendingWrites((count) => count + 1);
    void writeSettings([target], planMobileScopedSettingsPatch([target], false, patch)).finally(
      () => setPendingWrites((count) => count - 1),
    );
  };
  const setPaused = async (paused: boolean) => {
    if (environmentId === null) return;
    setKillSwitchBusy(true);
    const result = await setKillSwitch({ environmentId, input: { paused } });
    setKillSwitchBusy(false);
    if (result._tag === "Success") {
      setPendingPaused(paused);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      paused
        ? gt`Could not pause automatic main merges`
        : gt`Could not resume automatic main merges`,
      error instanceof Error ? error.message : gt`Try again.`,
    );
  };

  const disabled = !canWrite || pendingWrites > 0;
  const paused = pendingPaused ?? savedPaused;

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
            <T>Use the filter above to select a connected environment.</T>
          </Text>
        ) : (
          <>
            {selectedTargets.length > 1 ? (
              <Text className="px-2 text-sm text-foreground-muted">
                {gt`Changes here apply to ${{ environment: target.environment.label }} only.`}
              </Text>
            ) : null}
            <SettingsSection
              title={gt`Merge rules`}
              footer={gt`Pausing stops automatic merges into the default branch on ${{ environment: target.environment.label }}. Each Owner keeps their saved preset.`}
            >
              <View className="gap-3 px-4 py-3">
                <Text className="text-base text-foreground">
                  {paused
                    ? gt`Paused on ${{ environment: target.environment.label }}`
                    : gt`Active on ${{ environment: target.environment.label }}`}
                </Text>
                <Button
                  label={
                    paused ? gt`Resume automatic main merges` : gt`Pause automatic main merges`
                  }
                  accessibilityLabel={
                    paused
                      ? gt`Resume automatic main merges on ${{ environment: target.environment.label }}`
                      : gt`Pause automatic main merges on ${{ environment: target.environment.label }}`
                  }
                  tone={paused ? "primary" : "danger"}
                  loading={killSwitchBusy}
                  fullWidth
                  disabled={!canSetKillSwitch || killSwitchBusy}
                  onPress={() => void setPaused(!paused)}
                />
              </View>
            </SettingsSection>
            <SettingsSection
              footer={gt`Local merge guard applies to ${{ environment: target.environment.label }}.`}
            >
              <SettingsSwitchRow
                label={gt`Local merge guard`}
                subtitle={gt`Blocks raw ${{ command: "gh pr merge" }} commands in Claude shell tools, so merges go through the Deva Code Merge rules. Other providers do not run this check.`}
                disabled={disabled}
                value={target.settings.governanceLocalShellGuardEnabled}
                onValueChange={(enabled) => write({ governanceLocalShellGuardEnabled: enabled })}
              />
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

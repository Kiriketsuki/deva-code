import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { useGT, useMessages } from "gt-react-native";
import { TextInput, View, Switch } from "react-native";
import { AuthSettingsWriteScope, type EnvironmentId } from "@deva/contracts";
import { useEnvironmentScope } from "../../state/session";
import {
  quotaDraft,
  quotaPatch,
  quotaSections,
  type QuotaDraft,
} from "@deva/client-runtime/state/quota-editor";
import { priorityQuota } from "../../state/priorityQuota";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { uuidv4 } from "../../lib/uuid";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SettingsScreen } from "./components/SettingsScreen";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { ProviderQuota } from "../threads/PriorityQuota";

export function SettingsQuotaRouteScreen() {
  const gt = useGT();
  const menu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  return (
    <SettingsScreen title={gt`Quota and fallback`} menus={[menu]}>
      <ScreenScrollView
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4 pb-12"
      >
        {selectedTargets.length ? (
          selectedTargets.map((target) => (
            <QuotaEditor key={target.environmentId} environmentId={target.environmentId} />
          ))
        ) : (
          <Text className="text-foreground-muted">{gt`Select a connected environment.`}</Text>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
function QuotaEditor({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const snapshot = useAtomValue(priorityQuota.snapshotAtom(environmentId));
  const granted = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope) && granted;
  const save = useAtomCommand(serverEnvironment.updateSettings);
  const [draft, setDraft] = useState<QuotaDraft | null>(null);
  const [pending, setPending] = useState(false);
  if (!config) return null;
  const providers = config.providers.map((provider) => provider.instanceId);
  const sections = quotaSections(
    draft ?? quotaDraft(config.settings),
    setDraft,
    config.settings,
    providers,
    uuidv4,
  );
  const patch = draft && quotaPatch(draft);
  const disabled = !canWrite || pending;
  return (
    <View className="gap-3">
      <Text className="font-t3-medium text-lg text-foreground">{config.environment.label}</Text>
      {snapshot?.providers.length ? (
        snapshot.providers.map((provider) => (
          <ProviderQuota key={provider.providerInstanceId} provider={provider} />
        ))
      ) : (
        <Text className="text-foreground-muted">{gt`No quota data available`}</Text>
      )}
      {sections.map((section) => (
        <View
          key={section.key}
          className="flex-row flex-wrap items-center gap-3 rounded-xl bg-grouped-card p-3"
        >
          {section.title ? (
            <Text className="w-full font-t3-medium text-foreground">{m(section.title)}</Text>
          ) : null}
          {section.controls.map((control) => {
            const label = m(control.label);
            switch (control.kind) {
              case "text":
                return (
                  <View key={control.label} className="w-full gap-1">
                    <Text className="text-sm text-foreground-muted">{label}</Text>
                    <TextInput
                      accessibilityLabel={label}
                      editable={!disabled}
                      autoCapitalize="none"
                      autoCorrect={false}
                      className="rounded-lg bg-subtle-strong px-3 py-2 text-base text-foreground"
                      keyboardType={control.numeric ? "decimal-pad" : "default"}
                      value={control.value}
                      onChangeText={control.change}
                    />
                  </View>
                );
              case "toggle":
                return (
                  <View
                    key={control.label}
                    className="w-full flex-row items-center justify-between"
                  >
                    <Text className="text-foreground">{label}</Text>
                    <Switch
                      accessibilityLabel={label}
                      disabled={disabled}
                      value={control.selected}
                      onValueChange={control.run}
                    />
                  </View>
                );
              case "action":
                return (
                  <Button
                    key={control.label}
                    size="compact"
                    disabled={disabled || control.disabled}
                    onPress={control.run}
                    label={label}
                  />
                );
              case "choices":
                return (
                  <View key={control.label} className="w-full gap-1">
                    <Text className="text-sm text-foreground-muted">{label}</Text>
                    <View className="flex-row flex-wrap gap-1">
                      {control.choices.map((option) => (
                        <Button
                          key={option.value}
                          tone={option.selected ? "primary" : "secondary"}
                          size="compact"
                          disabled={disabled}
                          onPress={option.run}
                          label={m(option.label)}
                        />
                      ))}
                    </View>
                  </View>
                );
            }
          })}
        </View>
      ))}
      {draft && !patch ? (
        <Text className="text-foreground-muted">{gt`Use a threshold from 0 to 100, positive whole numbers for limits and waits, and a label for each chain.`}</Text>
      ) : null}
      <View className="flex-row gap-2">
        <Button
          tone="primary"
          disabled={!patch || disabled}
          label={gt`Save`}
          onPress={async () => {
            if (!patch || !canWrite || pending) return;
            setPending(true);
            const response = await save({ environmentId, input: { patch } });
            setPending(false);
            if (response._tag === "Success") setDraft(null);
            else Dialog.alert(gt`Could not save quota settings`, gt`Try again.`);
          }}
        />
        <Button disabled={!draft || pending} label={gt`Cancel`} onPress={() => setDraft(null)} />
      </View>
    </View>
  );
}

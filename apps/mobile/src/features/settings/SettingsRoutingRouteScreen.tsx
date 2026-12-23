import {
  DecisionRoutingMode,
  DekideProviderKind,
  type DecisionEngineTier,
  type DecisionEngineSettingsPatch,
  type DecisionEngineStatusResult,
  AuthSettingsWriteScope,
  AuthOrchestrationReadScope,
  type DecisionEngineSettings,
} from "@deva/contracts";
import {
  routingCascade,
  moveRoutingTier,
  routingLimits,
  routingNumberPatch,
} from "@deva/client-runtime/routing";
import { useEffect, useEffectEvent, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentsWithScope } from "../../state/session";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { managedSettingReason, resolveMobileSettingsTargets } from "./settings-scoped-server";

export function SettingsRoutingRouteScreen() {
  const gt = useGT();
  const messages = useMessages();
  const menu = useSettingsEnvironmentMenu();
  const { selectedTargets, selectedProjectKey } = useSettingsEnvironmentFilter();
  const target =
    selectedTargets.length === 1 && selectedProjectKey === null ? selectedTargets[0] : undefined;
  const read = useEnvironmentsWithScope(selectedTargets, AuthOrchestrationReadScope);
  const write = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const managed = managedSettingReason(
    resolveMobileSettingsTargets(selectedTargets, null),
    ["decisionEngine"],
    messages,
  );
  return (
    <SettingsScreen title={gt`Thread routing`} menus={[menu]}>
      {target ? (
        <RoutingForm
          key={target.environmentId}
          target={target}
          canRead={read.has(target.environmentId)}
          managed={Boolean(managed)}
          canWrite={write.has(target.environmentId)}
        />
      ) : (
        <Text className="p-5 text-foreground-muted">{gt`Choose one environment to configure thread routing.`}</Text>
      )}
    </SettingsScreen>
  );
}

function RoutingForm({
  target,
  canRead,
  canWrite,
  managed,
}: {
  target: SettingsTarget;
  canRead: boolean;
  canWrite: boolean;
  managed: boolean;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentId = target.environmentId;
  const canManage = useAtomValue(
    serverEnvironment.decisionEngineTestConnection.permissionAtom(environmentId),
  );
  const saved = target.serverConfig.settings.decisionEngine;
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<DecisionEngineSettingsPatch>({});
  const [numberDraft, setNumberDraft] = useState<
    Partial<Record<keyof typeof routingLimits, string>>
  >({});
  const values: DecisionEngineSettings = { ...saved, ...draft };
  const patch = (change: DecisionEngineSettingsPatch) =>
    setDraft((prev) => ({ ...prev, ...change }));
  const [status, setStatus] = useState<DecisionEngineStatusResult | null>(null);
  const [request, refresh] = useState({ environmentId, input: undefined });
  const [result, setResult] = useState("");
  const [testing, setTesting] = useState(false);
  const read = useAtomCommand(serverEnvironment.decisionEngineStatus, { reportFailure: false });
  const test = useAtomCommand(serverEnvironment.decisionEngineTestConnection, {
    reportFailure: false,
  });
  const requestStatus = useEffectEvent((target: typeof request, signal: AbortSignal) =>
    read(target, { signal }),
  );
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- refresh the remote calibration snapshot after saves and connection tests
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    void requestStatus(request, controller.signal).then((response) => {
      if (!controller.signal.aborted)
        setStatus(response._tag === "Success" ? response.value : null);
    });
    return () => controller.abort();
  }, [canRead, request]);
  const check = async (tier: DecisionEngineTier) => {
    if (managed || !canManage || testing) return;
    setTesting(true);
    const response = await test({ environmentId, input: { tier } });
    setTesting(false);
    const name = tiers[tier];
    if (response._tag === "Failure") setResult(gt`Connection test failed`);
    else {
      const message = response.value.ok
        ? gt`Connection succeeded`
        : response.value.message === "Tier is not configured."
          ? gt`Not configured`
          : gt`Connection failed`;
      setResult(gt`${{ name }} · ${{ message }} · ${{ ms: response.value.latencyMs }} ms`);
    }
    refresh({ environmentId, input: undefined });
  };
  const tiers = {
    dekide: gt`deKide`,
    localLlm: gt`Local LLM`,
    textGeneration: gt`Text generation`,
    deterministic: gt`Deterministic`,
  };
  const order = routingCascade(values.cascadeOrder);
  const modes = { off: gt`Off`, suggest: gt`Suggest only`, auto: gt`Auto-route` };
  const providers = { gemini: gt`Gemini Decision 1`, typesafe: gt`TypeSafe Jev` };
  const numbers = {
    confidenceThreshold: gt`Confidence threshold (%)`,
    scopeThreshold: gt`Companion scope threshold (%)`,
    timeoutMs: gt`Fail-open timeout (ms)`,
    cooldownSeconds: gt`Circuit breaker cooldown (s)`,
  };
  const privacy = gt`On the Gemini free tier, private and unverified repositories skip deKide and use the next tier. Enable only for a paid account.`;
  const stats = status?.stats;
  const summary =
    stats &&
    gt`Decisions ${{ total: stats.total }} · Accepted ${{ accepted: stats.accepted }} · Overridden ${{ overridden: stats.overridden }} · Dismissed ${{ dismissed: stats.dismissed }} · Undone ${{ undone: stats.undone }} · Accept rate ${{ rate: Math.round(stats.acceptRate * 100) }}%`;
  const disabled = managed || saving || testing;
  const providerDisabled = disabled || !canManage;
  const dirty = Object.keys(draft).length > 0 || Object.keys(numberDraft).length > 0;
  const invalid = Object.entries(numberDraft).some(
    ([key, text]) => !routingNumberPatch(key as keyof typeof routingLimits, text),
  );
  const reset = () => {
    setDraft({});
    setNumberDraft({});
  };
  const save = async () => {
    if (disabled || !dirty || invalid) return;
    setSaving(true);
    const response = await update({ environmentId, input: { patch: { decisionEngine: draft } } });
    setSaving(false);
    if (response._tag === "Success") {
      reset();
      refresh({ environmentId, input: undefined });
      setResult(gt`Saved`);
    } else setResult(gt`Could not save settings`);
  };
  const field = (
    key:
      | "dekideApiKey"
      | "localApiKey"
      | "dekideEndpoint"
      | "localEndpointUrl"
      | "dekideModel"
      | "localModel",
    title: string,
  ) => {
    const secret = key === "dekideApiKey" || key === "localApiKey";
    const value = secret ? draft[key] : values[key];
    return (
      <View className="gap-1 px-4 py-2">
        <Text className="text-sm text-foreground-muted">{title}</Text>
        <AppTextInput
          accessibilityLabel={title}
          secureTextEntry={secret}
          autoCorrect={false}
          autoCapitalize="none"
          editable={!providerDisabled}
          value={typeof value === "string" ? value : ""}
          placeholder={
            secret && saved[key] && value === undefined
              ? gt`Stored secret, enter a new value to replace`
              : gt`Not set`
          }
          className="min-h-10 rounded-xl bg-subtle px-3 text-base text-foreground"
          onChangeText={(text) => patch({ [key]: text })}
        />
        {secret && Boolean(saved[key]) && (
          <Button
            label={gt`Clear`}
            disabled={providerDisabled}
            size="compact"
            onPress={() => patch({ [key]: "" })}
          />
        )}
      </View>
    );
  };
  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      className="flex-1"
      contentContainerClassName="gap-5 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
    >
      <SettingsSection title={gt`Routing mode`}>
        <View className="flex-row flex-wrap gap-1 p-3">
          {DecisionRoutingMode.literals.map((mode) => (
            <Button
              key={mode}
              size="compact"
              label={modes[mode]}
              tone={values.mode === mode ? "primary" : "secondary"}
              disabled={disabled || !canWrite}
              onPress={() => patch({ mode })}
            />
          ))}
        </View>
        <Text className="px-4 pb-3 text-sm text-foreground-muted">{gt`Routing evaluates unsent prompts. Only calibrated decisions can route automatically.`}</Text>
      </SettingsSection>
      <SettingsSection title={gt`Cascade order`}>
        {order.map((tier, i) => {
          const state = canRead && status?.tiers.find((t) => t.tier === tier);
          const detail = !state
            ? ""
            : state.cooldownRemainingMs > 0
              ? gt`Cooldown ${{ seconds: Math.ceil(state.cooldownRemainingMs / 1000) }} s`
              : state.configured
                ? gt`Configured`
                : gt`Not configured`;
          const name = tiers[tier];
          return (
            <View key={tier} className="gap-2 border-b border-border/50 px-4 py-3">
              <View className="flex-row items-center gap-1">
                <View className="flex-1">
                  <Text className="text-foreground">{name}</Text>
                  <Text className="text-xs text-foreground-muted">{detail}</Text>
                </View>
                {([-1, 1] as const).map((offset) => (
                  <Button
                    key={offset}
                    size="compact"
                    label={offset === -1 ? "↑" : "↓"}
                    accessibilityLabel={
                      offset === -1 ? gt`Move ${{ name }} up` : gt`Move ${{ name }} down`
                    }
                    disabled={providerDisabled || !order[i + offset]}
                    onPress={() => patch({ cascadeOrder: moveRoutingTier(order, i, offset) })}
                  />
                ))}
              </View>
              <Button
                size="compact"
                label={gt`Test connection`}
                disabled={providerDisabled || dirty}
                onPress={() => void check(tier)}
              />
            </View>
          );
        })}
        {canRead && (
          <Text className="p-4 text-sm text-foreground-muted">
            {summary ?? gt`Status unavailable`}
          </Text>
        )}
        {result !== "" && (
          <Text accessibilityLiveRegion="polite" className="p-4 text-sm text-foreground">
            {result}
          </Text>
        )}
      </SettingsSection>
      <SettingsSection title={tiers.dekide}>
        <View className="flex-row flex-wrap gap-1 p-3">
          {DekideProviderKind.literals.map((dekideProvider) => (
            <Button
              key={dekideProvider}
              size="compact"
              label={providers[dekideProvider]}
              accessibilityLabel={gt`Routing provider: ${{ name: providers[dekideProvider] }}`}
              tone={values.dekideProvider === dekideProvider ? "primary" : "secondary"}
              disabled={providerDisabled}
              onPress={() => patch({ dekideProvider })}
            />
          ))}
        </View>
        {field("dekideModel", gt`deKide model`)}
        {field("dekideEndpoint", gt`Custom endpoint (optional)`)}
        {field("dekideApiKey", gt`deKide API key`)}
        <SettingsSwitchRow
          icon="brain"
          label={gt`Google AI Ultra / Paid Tier`}
          subtitle={privacy}
          disabled={providerDisabled}
          value={values.dekidePaidTier}
          onValueChange={(dekidePaidTier) => patch({ dekidePaidTier })}
        />
      </SettingsSection>
      <SettingsSection title={gt`Local LLM (OpenAI compatible)`}>
        {field("localEndpointUrl", gt`Endpoint URL`)}
        {field("localModel", gt`Local model`)}
        {field("localApiKey", gt`Local API key (optional)`)}
        <SettingsSwitchRow
          icon="brain"
          label={gt`Use logprobs`}
          disabled={providerDisabled}
          value={values.localUseLogprobs}
          onValueChange={(localUseLogprobs) => patch({ localUseLogprobs })}
        />
      </SettingsSection>
      <SettingsSection title={gt`Routing thresholds and safety`}>
        {Object.entries(routingLimits).map(([field, [min, max, scale]]) => {
          const key = field as keyof typeof routingLimits;
          const value = numberDraft[key] ?? String(Math.round(values[key] * scale));
          return (
            <View key={key} className="flex-row items-center gap-3 px-4 py-2">
              <View className="flex-1">
                <Text className="text-foreground">{numbers[key]}</Text>
                <Text
                  className={
                    routingNumberPatch(key, value) ? "text-foreground-muted" : "text-danger"
                  }
                >{gt`${{ min }} to ${{ max }}`}</Text>
              </View>
              <AppTextInput
                accessibilityLabel={numbers[key]}
                editable={!disabled && canWrite}
                keyboardType="number-pad"
                className="min-h-10 w-24 rounded-xl bg-subtle px-3 text-base text-foreground"
                value={value}
                onChangeText={(text) => {
                  setNumberDraft((prev) => ({ ...prev, [key]: text }));
                  patch(routingNumberPatch(key, text) ?? {});
                }}
              />
            </View>
          );
        })}
      </SettingsSection>
      {dirty && <Text className="text-foreground-muted">{gt`Save changes before testing.`}</Text>}
      <View className="flex-row flex-wrap gap-2">
        <Button label={gt`Cancel`} disabled={disabled || !dirty} onPress={reset} />
        <Button
          label={gt`Save changes`}
          tone="primary"
          disabled={disabled || !dirty || invalid}
          onPress={() => void save()}
        />
      </View>
    </ScreenScrollView>
  );
}

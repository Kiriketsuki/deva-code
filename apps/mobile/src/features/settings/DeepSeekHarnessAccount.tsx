import { PROVIDER_DISPLAY_NAMES, isManagedSettingPath, type ServerProvider } from "@deva/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View, TextInput } from "react-native";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import type { SettingsTarget } from "./settings-environment-filter";
import { useProviderInstanceMutation } from "./use-provider-instance-mutation";

interface Props {
  readonly environment: SettingsTarget;
  readonly provider: ServerProvider;
}

export function DeepSeekHarnessAccount({ environment, provider }: Props) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const { run, error, pending, setError } = useProviderInstanceMutation(
    environment,
    "DeepSeek Harness",
  );
  const { instanceId, driver, enabled } = provider;
  const instance = environment.serverConfig.settings.providerInstances[instanceId] ?? { driver };
  const managed = isManagedSettingPath(
    environment.serverConfig.managedPolicy,
    `providerInstances.${instanceId}`,
  );
  const config =
    instance.config !== null && typeof instance.config === "object"
      ? (instance.config as Record<string, unknown>)
      : {};
  const [binaryPath, setBinaryPath] = useState("");
  const [launchArgs, setLaunchArgs] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  function toggleEdit() {
    setError(null);
    setBinaryPath(typeof config.binaryPath === "string" ? config.binaryPath : "dsh");
    setLaunchArgs(typeof config.launchArgs === "string" ? config.launchArgs : "");
    setApiKey("");
    setClearKey(false);
    setEditing(!editing);
  }
  async function save() {
    const next = editing
      ? {
          ...instance,
          config: {
            ...config,
            binaryPath: binaryPath.trim() || "dsh",
            launchArgs,
            ...(clearKey || apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          },
        }
      : { ...instance, enabled: !enabled };
    if (await run({ operation: "upsert", instanceId, instance: next })) {
      setEditing(false);
      setApiKey("");
    }
  }
  const status = !enabled
    ? gt`Turned off`
    : !provider.installed
      ? gt`Not installed`
      : provider.auth.status === "unauthenticated"
        ? gt`Not signed in`
        : provider.status === "ready"
          ? gt`Ready`
          : provider.message;
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      <View className="flex-row items-center gap-3">
        <ProviderIcon provider={driver} size={22} />
        <View className="min-w-0 shrink grow">
          <Text textRole="body" className="text-foreground">
            {provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver]}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {status}
          </Text>
        </View>
        {!managed ? (
          <ControlPill
            variant="pill"
            label={editing ? gt`Cancel` : gt`Edit`}
            disabled={pending}
            onPress={toggleEdit}
          />
        ) : null}
      </View>
      {editing && !managed ? (
        <View className="gap-2">
          <TextInput
            className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={gt`DeepSeek Harness binary path`}
            placeholder="dsh"
            value={binaryPath}
            onChangeText={setBinaryPath}
          />
          <TextInput
            className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={gt`Launch arguments`}
            placeholder={gt`Launch arguments`}
            value={launchArgs}
            onChangeText={setLaunchArgs}
          />
          <TextInput
            className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            accessibilityLabel={gt`DeepSeek API key`}
            placeholder={gt`New API key (optional)`}
            value={apiKey}
            onChangeText={(value) => {
              setClearKey(false);
              setApiKey(value);
            }}
          />
          {config.apiKey ? (
            <ControlPill
              variant="pill"
              label={clearKey ? gt`Keep saved key` : gt`Remove saved key`}
              onPress={() => {
                setClearKey(!clearKey);
                setApiKey("");
              }}
            />
          ) : null}
        </View>
      ) : null}
      {!managed ? (
        <ControlPill
          variant="primary"
          disabled={pending}
          label={editing ? gt`Save` : enabled ? gt`Turn off` : gt`Turn on`}
          onPress={() => void save()}
        />
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className="text-danger-foreground">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

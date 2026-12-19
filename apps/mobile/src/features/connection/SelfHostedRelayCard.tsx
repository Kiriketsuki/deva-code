import { useAtomValue } from "@effect/atom-react";
import { ManagedRelay, managedRelaySessionAtom } from "@deva/client-runtime/relay";
import { normalizeSecureRelayUrl } from "@deva/shared/relayUrl";
import * as Effect from "effect/Effect";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { runtime } from "../../lib/runtime";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  activateCloudRelayAccount,
  deactivateCloudRelayAccount,
} from "../cloud/cloudAccountService";
import {
  clearSelfHostedRelayConfig,
  deriveSelfHostedAccountId,
  getSelfHostedRelayConfigSync,
  saveSelfHostedRelayConfig,
} from "../cloud/selfHostedRelay";
import { SettingsSection } from "../settings/components/SettingsSection";

export function SelfHostedRelayCard() {
  const gt = useGT();
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const refreshRelayDiscovery = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });

  const savedConfig = getSelfHostedRelayConfigSync();
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  const relayUrlValue = urlDraft ?? savedConfig?.relayUrl ?? "";
  const isConnected = savedConfig !== null && relaySession !== null;

  const handleConnect = async () => {
    const normalizedUrl = normalizeSecureRelayUrl(relayUrlValue);
    const trimmedToken = tokenInput.trim() || savedConfig?.token || "";
    if (!normalizedUrl) {
      setErrorMessage(gt`Relay URL must use HTTPS (or HTTP on localhost).`);
      return;
    }
    if (!trimmedToken) {
      setErrorMessage(gt`Enter a bearer token minted by your self-hosted relay.`);
      return;
    }

    setErrorMessage(null);
    setIsUpdating(true);
    try {
      const saved = await saveSelfHostedRelayConfig({
        relayUrl: normalizedUrl,
        token: trimmedToken,
      });
      if (!saved) {
        setIsUpdating(false);
        return;
      }
      await runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      );
      activateCloudRelayAccount(
        deriveSelfHostedAccountId(saved.token),
        async () => getSelfHostedRelayConfigSync()?.token ?? null,
      );
      setUrlDraft(null);
      setTokenInput("");
      void refreshRelayDiscovery(undefined);
    } catch (error) {
      setIsUpdating(false);
      throw error;
    }
    setIsUpdating(false);
  };

  const handleDisconnect = async () => {
    setErrorMessage(null);
    setIsUpdating(true);
    try {
      deactivateCloudRelayAccount();
      await clearSelfHostedRelayConfig();
      await runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      );
      setUrlDraft(null);
      setTokenInput("");
    } catch (error) {
      setIsUpdating(false);
      throw error;
    }
    setIsUpdating(false);
  };

  return (
    <View collapsable={false} className="mt-5 gap-3">
      <SettingsSection title={gt`Self-hosted relay`}>
        <View className="gap-3 p-4">
          <Text className="text-xs text-foreground-muted">
            {isConnected
              ? gt`Connected to your Deva Connect VPS relay.`
              : gt`Connect to a self-hosted Deva Connect VPS relay using a minted bearer token.`}
          </Text>
          <View className="gap-1.5">
            <Text className="text-xs font-t3-bold text-foreground-muted">{gt`Relay URL`}</Text>
            <TextInput
              accessibilityLabel={gt`Relay URL`}
              className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
              placeholderTextColorClassName="accent-foreground-muted"
              placeholder="https://relay.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              value={relayUrlValue}
              onChangeText={setUrlDraft}
              editable={!isUpdating}
            />
          </View>
          <View className="gap-1.5">
            <Text className="text-xs font-t3-bold text-foreground-muted">{gt`Access token`}</Text>
            <TextInput
              accessibilityLabel={gt`Access token`}
              className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
              placeholderTextColorClassName="accent-foreground-muted"
              placeholder={
                savedConfig ? gt`Saved (enter a new token to replace)` : gt`Paste bearer JWT`
              }
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              value={tokenInput}
              onChangeText={setTokenInput}
              editable={!isUpdating}
            />
          </View>
          {errorMessage ? <Text className="text-xs text-danger">{errorMessage}</Text> : null}
          <View className="flex-row items-center justify-end gap-2 pt-1">
            {savedConfig ? (
              <Button
                label={gt`Disconnect`}
                tone="secondary"
                size="compact"
                disabled={isUpdating}
                onPress={() => void handleDisconnect()}
              />
            ) : null}
            <Button
              label={gt`Connect`}
              tone="primary"
              size="compact"
              loading={isUpdating}
              disabled={isUpdating || relayUrlValue.trim().length === 0}
              onPress={() => void handleConnect()}
            />
          </View>
        </View>
      </SettingsSection>
    </View>
  );
}

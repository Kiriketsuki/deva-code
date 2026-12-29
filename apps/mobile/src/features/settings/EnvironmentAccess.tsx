import { managedCapabilityDenial } from "@deva/client-runtime/contract-labels";
import { allowsPreviewTunnel, AuthAccessWriteScope } from "@deva/contracts";
import { satisfiesSemverRange } from "@deva/shared/semver";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { type Computer, useComputerSetting } from "./useComputerSetting";

type AccessKey = "requireConnectDeviceApproval" | "enablePreviewTunnel";
type Props = Computer & { readonly label: string };

export function EnvironmentAccess(props: Props) {
  const gt = useGT();
  return (
    <SettingsSection title={gt`Access`}>
      <AccessRow {...props} setting="requireConnectDeviceApproval" />
      <View className="border-t border-border-subtle">
        <AccessRow {...props} setting="enablePreviewTunnel" />
      </View>
    </SettingsSection>
  );
}

function AccessRow(props: Props & { readonly setting: AccessKey }) {
  const gt = useGT();
  const m = useMessages();
  const { setting, environmentId, config, label } = props;
  const canManage = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const tunnel = setting === "enablePreviewTunnel";
  const supported =
    config &&
    (tunnel
      ? config.environment.capabilities.previewTunnelSetting === true
      : satisfiesSemverRange(config.environment.serverVersion, ">=0.1.17"));
  const value =
    config && supported
      ? tunnel
        ? allowsPreviewTunnel(config)
        : config.settings.requireConnectDeviceApproval
      : undefined;
  const unavailable = !supported
    ? gt`Update this computer to manage access.`
    : !canManage
      ? gt`This connection cannot manage access.`
      : undefined;
  const capability = tunnel ? "previewTunnel" : "connect";
  const denial = managedCapabilityDenial(config?.managedPolicy, capability, m) ?? unavailable;
  const { disabled, status, submit } = useComputerSetting(props, [setting], value, denial);
  const title = tunnel
    ? gt`Allow the preview tunnel`
    : gt`Require approval for new Deva Connect devices`;
  const help = tunnel
    ? gt`Let other devices open local servers and forward ports. When off, this computer streams browser tabs.`
    : gt`Someone already connected must approve new devices that sign in to your Deva Connect account.`;
  const question = tunnel
    ? gt`Let other devices reach local servers on ${{ computer: label }} through the preview tunnel?`
    : gt`Stop requiring approval on ${{ computer: label }}? New and revoked devices can connect again with your Deva Connect account.`;
  if (confirmation !== null && (disabled || value === tunnel || confirmation !== question))
    setConfirmation(null);
  function change(next: boolean) {
    if (disabled || value === undefined || value === next) return;
    if (next === tunnel && confirmation !== question) {
      setConfirmation(question);
      return;
    }
    setConfirmation(null);
    void submit(
      next,
      tunnel ? { enablePreviewTunnel: next } : { requireConnectDeviceApproval: next },
    );
  }
  return (
    <>
      <SettingsSwitchRow
        label={title}
        value={value ?? false}
        disabled={disabled || confirmation !== null}
        subtitle={help}
        onValueChange={(next) => {
          if (confirmation === null) change(next);
        }}
      />
      {confirmation !== null ? (
        <View className="gap-3 px-4 pb-4">
          <Text className="text-sm text-foreground">{confirmation}</Text>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label={gt`Cancel`} onPress={() => setConfirmation(null)} />
            <Button
              label={tunnel ? gt`Allow tunnel` : gt`Stop requiring approval`}
              tone="danger"
              onPress={() => change(tunnel)}
            />
          </View>
        </View>
      ) : status ? (
        <Text accessibilityLiveRegion="polite" className="px-4 pb-3 text-sm text-foreground-muted">
          {status}
        </Text>
      ) : null}
    </>
  );
}

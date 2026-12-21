import { useRoute } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { use, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollViewBottomInset } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { hasCloudPublicConfig } from "../cloud/publicConfig";

export type PairingNetwork = "local" | "remote";

export function PairingGuide({
  network,
  onSelect,
}: {
  readonly network: PairingNetwork;
  readonly onSelect: (network: PairingNetwork) => void;
}) {
  const gt = useGT();
  const [olderVersion, setOlderVersion] = useState(false);
  const local = network === "local";

  return (
    <View className="gap-4">
      <SegmentedControl
        options={[
          { value: "local", label: gt`Same Wi-Fi` },
          { value: "remote", label: gt`Away from home` },
        ]}
        selected={network}
        onSelect={onSelect}
      />
      <Text accessibilityRole="header" className="text-xl font-t3-bold">
        {local ? gt`Start on your computer` : gt`Use a remote address`}
      </Text>
      {local ? (
        <>
          <GuideStep
            number={1}
            title={gt`Join the same trusted Wi-Fi`}
            detail={gt`Open Deva Code. Go to Settings → Sharing & access → Connect my phone.`}
          />
          <GuideStep
            number={2}
            title={gt`Check Network access`}
            detail={gt`If off, choose Turn on Network access, then Restart and enable. Devices on all connected networks can reach Deva Code. They still need to pair.`}
          />
          <GuideStep
            number={3}
            title={gt`Create a one-time link`}
            detail={gt`In Sharing & access, choose Review permissions, then Create link. Leave the QR code on screen.`}
          />
          <Button
            tone="text"
            icon="info.circle"
            label={
              olderVersion
                ? gt`Hide instructions for older versions`
                : gt`Can’t find Connect my phone?`
            }
            onPress={() => setOlderVersion(!olderVersion)}
          />
          {olderVersion ? (
            <Text
              accessibilityLiveRegion="polite"
              className="text-sm leading-5 text-foreground-muted"
            >
              {gt`In Sharing & access, go to Authorized clients and choose Create link. Check what your phone can do before you confirm.`}
            </Text>
          ) : null}
        </>
      ) : (
        <>
          <GuideStep
            number={1}
            title={gt`Check the computer’s address`}
            detail={gt`For Tailscale HTTPS, connect your phone to the same Tailscale network. For Cloudflare Tunnel, use the computer’s active HTTPS address.`}
          />
          <GuideStep
            number={2}
            title={gt`Create a link for that address`}
            detail={gt`On the computer, open Settings → Sharing & access → Authorized clients. Choose Create link and check the permissions and address.`}
          />
          {!hasCloudPublicConfig() ? (
            <Text className="text-sm leading-5 text-foreground-muted">
              {gt`Using your own relay? Open Settings → Environments → Self-hosted relay on this phone. Keep relay credentials out of this form.`}
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
}

export function PairingActions({
  fixed,
  onScan,
  onManual,
}: {
  readonly fixed: boolean;
  readonly onScan: () => void;
  readonly onManual: () => void;
}) {
  const gt = useGT();
  const route = useRoute();
  const tabInset = use(ScreenScrollViewBottomInset);
  const insets = useSafeAreaInsets();
  const tabs = Platform.OS === "ios" && route.name === "SettingsEnvironmentNew" ? tabInset : 0;
  return (
    <View
      className="w-full max-w-[600px] self-center gap-1 border-t border-border-subtle pt-3"
      style={
        fixed
          ? { paddingHorizontal: 20, paddingBottom: Math.max(12, insets.bottom, tabs) }
          : undefined
      }
    >
      <Button
        fullWidth
        tone="primary"
        icon="qrcode.viewfinder"
        label={gt`Scan QR code`}
        onPress={onScan}
      />
      <Button fullWidth tone="text" label={gt`Enter address and code`} onPress={onManual} />
    </View>
  );
}

function GuideStep({
  number,
  title,
  detail,
}: {
  readonly number: number;
  readonly title: string;
  readonly detail: string;
}) {
  return (
    <View className="flex-row items-start gap-3">
      <View className="min-h-7 min-w-7 items-center justify-center rounded-full bg-secondary px-1">
        <Text className="font-t3-bold text-primary-text">{number}</Text>
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text className="font-t3-medium text-base leading-6">{title}</Text>
        <Text className="text-sm leading-5 text-foreground-muted">{detail}</Text>
      </View>
    </View>
  );
}

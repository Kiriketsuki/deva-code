import { useIsFocused, useNavigation } from "@react-navigation/native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FrostedCutout } from "../../components/ui/FrostedCutout";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { isAppActive, useAppActive } from "../../lib/appState";
import { type PairingDraft, readPairingLink } from "./pairingReview";

type CameraState = "requesting" | "scanning" | "paused" | "denied" | "unavailable" | "invalid";

const FRAME_INSET = 24;
const FRAME_RADIUS = 16;

export function PairingScanner({
  onRead,
  onManual,
  onGuide,
}: {
  readonly onRead: (draft: PairingDraft) => void;
  readonly onManual: () => void;
  readonly onGuide: () => void;
}) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const [frameSize, setFrameSize] = useState(0);
  const navigation = useNavigation();
  const focused = useIsFocused();
  const active = useAppActive();
  const [permission, request, refresh] = useCameraPermissions({ get: false });
  const [state, setState] = useState<CameraState>(focused && active ? "requesting" : "paused");
  const scanning = useRef(false);
  const attempt = useRef(0);
  const pending = useRef<ReturnType<typeof request> | null>(null);

  const start = useCallback(() => {
    const id = ++attempt.current;
    if (!navigation.isFocused() || !isAppActive()) return;
    // A permission dialog can outlive a blur or a development effect replay.
    const response = pending.current ?? request();
    pending.current = response;
    void response
      .then(
        (access) => {
          if (id !== attempt.current || !navigation.isFocused()) return;
          scanning.current = access.granted;
          setState(access.granted ? "scanning" : "denied");
        },
        () => {
          if (id === attempt.current) setState("unavailable");
        },
      )
      .finally(() => {
        if (pending.current === response) pending.current = null;
      });
  }, [navigation, request]);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- tie the native permission request and camera lifetime to navigation focus and foreground state
  useEffect(() => {
    start();
    const pause = () => {
      attempt.current++;
      scanning.current = false;
      setState("paused");
    };
    const off = navigation.addListener("blur", pause);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") pause();
      if (next === "active" && !scanning.current && !pending.current) {
        const id = attempt.current;
        void refresh().catch(() => {
          if (id === attempt.current) setState("unavailable");
        });
      }
    });
    return () => {
      attempt.current++;
      scanning.current = false;
      off();
      subscription.remove();
    };
  }, [navigation, refresh, start]);

  const onScan = ({ data }: { readonly data: string }) => {
    if (!scanning.current || !navigation.isFocused() || !isAppActive()) return;
    scanning.current = false;
    const pair = readPairingLink(data);
    if (pair) {
      onRead(pair);
      return;
    }
    setState("invalid");
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  };
  const blocked = permission?.granted === false && !permission.canAskAgain;

  return (
    <View className="gap-5">
      <Text accessibilityLiveRegion="polite" className="text-base leading-6">
        {state === "scanning"
          ? gt`Point your phone at the one-time QR code in Sharing & access on your computer.`
          : state === "invalid"
            ? gt`That QR code cannot pair this phone. The download code is for installing the app. Scan the one-time code in Sharing & access.`
            : state === "denied" || blocked
              ? gt`Allow camera access to scan, or enter the address and code without the camera.`
              : state === "unavailable"
                ? gt`The camera is unavailable. Try again or enter the address and code.`
                : state === "paused"
                  ? gt`Scanning paused. Tap Scan again when you are ready.`
                  : gt`Checking camera access…`}
      </Text>
      {state === "scanning" && permission?.granted && focused && active ? (
        <View
          className="aspect-square w-full max-w-[320px] self-center overflow-hidden rounded-3xl bg-black"
          onLayout={({ nativeEvent }) => setFrameSize(nativeEvent.layout.width - 2 * FRAME_INSET)}
        >
          <CameraView
            active
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={onScan}
            onMountError={() => {
              if (!scanning.current || !navigation.isFocused() || !isAppActive()) return;
              scanning.current = false;
              setState("unavailable");
            }}
            style={StyleSheet.absoluteFill}
          />
          {frameSize > 0 ? (
            <FrostedCutout
              cutoutTop={FRAME_INSET}
              cutoutWidth={frameSize}
              cutoutHeight={frameSize}
              cutoutRadius={FRAME_RADIUS}
              appearance={colorScheme}
            />
          ) : null}
          <View
            pointerEvents="none"
            className="absolute border-2 border-primary"
            style={{ inset: FRAME_INSET, borderRadius: FRAME_RADIUS }}
          />
        </View>
      ) : state !== "requesting" ? (
        <Button
          fullWidth
          tone="primary"
          label={blocked ? gt`Open Settings` : gt`Scan again`}
          disabled={!focused || !active}
          onPress={() => {
            if (blocked) void Linking.openSettings().catch(() => setState("unavailable"));
            else {
              setState("requesting");
              start();
            }
          }}
        />
      ) : null}
      <Button fullWidth label={gt`Enter address and code`} onPress={onManual} />
      <Button fullWidth tone="text" label={gt`Find the QR code`} onPress={onGuide} />
    </View>
  );
}

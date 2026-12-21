import { useAuth } from "@clerk/expo";
import type { EnvironmentId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Keyboard, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { isAppActive } from "../../lib/appState";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { openAccount } from "../layout/account-presentation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { CloudEnvironmentRows } from "./CloudEnvironmentRows";
import { PairingActions, PairingGuide, type PairingNetwork } from "./PairingGuide";
import { PairingScanner } from "./PairingScanner";
import { SavedPairing } from "./SavedPairing";
import {
  autoConnectReport,
  devAutoConnectAttemptAtom,
  pairingLinksAllowed,
} from "./devAutoConnect";
import { splitEnvironmentSections } from "./environmentSections";
import { linkedEnvironmentPrefillAtom } from "./linkedEnvironmentPrefill";
import { parsePairingUrl } from "./pairing";
import { pairingFailure, pairingRecovery, type PairingFailure } from "./pairingOutcome";
import { changeAddress, reviewPairing, type PairingDraft } from "./pairingReview";

type ConnectionsNewRouteParams = {
  readonly mode?: string;
  readonly freshPairing?: string;
  readonly pairingUrl?: string;
  readonly autoConnect?: string;
  readonly routeFor?: EnvironmentId;
  readonly linked?: string;
  readonly entry?: "home" | "welcome";
};

export function ConnectionsNewRouteScreen({
  route,
}: StaticScreenProps<ConnectionsNewRouteParams | undefined>) {
  const params = route.params ?? {};
  const freshPairing = params.freshPairing === "1";
  const routePairingUrl =
    !freshPairing && pairingLinksAllowed() ? (params.pairingUrl?.trim() ?? "") : "";
  const known = useAtomValue(linkedEnvironmentPrefillAtom);
  const linked = known !== null && known.environmentId === params.linked ? known : null;
  const Form = hasCloudPublicConfig() && params.mode !== "direct" ? CloudPairingForm : PairingForm;
  const gt = useGT();
  const navigation = useNavigation();
  if (params.linked && !linked) {
    return (
      <SettingsScreen title={gt`Add environment`}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-5 p-5"
        >
          <Text>{gt`The linked computer is no longer available. Go back to the thread and choose the computer again.`}</Text>
          <Button fullWidth label={gt`Back`} onPress={() => navigation.goBack()} />
        </ScrollView>
      </SettingsScreen>
    );
  }
  return (
    <Form
      key={
        freshPairing
          ? "fresh"
          : `${routePairingUrl}:${linked?.environmentId ?? ""}:${params.routeFor ?? ""}:${params.entry ?? ""}`
      }
      routePairingUrl={routePairingUrl}
      routeFor={params.routeFor ?? linked?.environmentId}
      linked={linked}
      entry={params.entry}
    />
  );
}

type PairingFormProps = {
  readonly routePairingUrl: string;
  readonly routeFor: EnvironmentId | undefined;
  readonly linked: { readonly label: string; readonly host: string | null } | null;
  readonly entry: ConnectionsNewRouteParams["entry"];
};

function CloudPairingForm(props: PairingFormProps) {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  return (
    <PairingForm
      {...props}
      account={isSignedIn ? "signed-in" : isLoaded ? "signed-out" : "loading"}
    />
  );
}

type Page = "guide" | "scan" | "manual" | "review";

function PairingForm({
  routePairingUrl,
  routeFor,
  linked,
  entry,
  account,
}: PairingFormProps & { readonly account?: "loading" | "signed-in" | "signed-out" }) {
  const gt = useGT();
  const m = useMessages();
  const { onConnectPress } = useRemoteConnections();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const selectTab = useSelectWorkspaceTab();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [network, setNetwork] = useState<PairingNetwork>("local");
  const [page, setPage] = useState<Page>(routePairingUrl || linked?.host ? "manual" : "guide");
  const [draft, setDraft] = useState<PairingDraft>(() =>
    routePairingUrl ? parsePairingUrl(routePairingUrl) : { host: linked?.host ?? "", code: "" },
  );
  const [invalidLink, setInvalidLink] = useState(false);
  const [failure, setFailure] = useState<PairingFailure | null>(null);
  const [saved, setSaved] = useState<{
    readonly environmentId: EnvironmentId;
    readonly host: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [ownAttempt, setOwnAttempt] = useState(false);
  const mounted = useRef(true);
  const pending = useRef(false);
  const autoConnect = autoConnectReport(
    useAtomValue(devAutoConnectAttemptAtom),
    routePairingUrl,
    ownAttempt,
  );
  const connecting = submitting || autoConnect.connecting;
  const review = reviewPairing(draft);
  const recovery = failure && pairingRecovery(failure);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- a dismissed or replaced form no longer owns the pending connection
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const show = (next: Page) => {
    if (pending.current || autoConnect.connecting) return;
    Keyboard.dismiss();
    setOwnAttempt(true);
    setFailure(null);
    setInvalidLink(false);
    setPage(next);
  };

  const finish = () => {
    if (!navigation.canGoBack()) navigation.dispatch(StackActions.replace("Home"));
    else leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
  };

  const connect = async () => {
    if (
      pending.current ||
      connecting ||
      !review ||
      page !== "review" ||
      !navigation.isFocused() ||
      !isAppActive()
    )
      return;
    pending.current = true;
    setSubmitting(true);
    setOwnAttempt(true);
    setFailure(null);
    const outcome = await onConnectPress(review.pairingUrl, routeFor).catch(() =>
      pairingFailure(null, m),
    );
    if (!mounted.current) return;
    pending.current = false;
    setSubmitting(false);
    if (outcome.ok) {
      setDraft({ host: "", code: "" });
      setSaved({ environmentId: outcome.environmentId, host: review.host });
    } else {
      setFailure(outcome);
      if (pairingRecovery(outcome) === "new-code") {
        setDraft({ host: review.host, code: "" });
        setPage("manual");
      }
    }
    if (!navigation.isFocused() || !isAppActive()) return;
    if (!outcome.ok && outcome.reason === "unsupported") {
      Dialog.alert(gt`Client not supported`, outcome.error);
    }
    void Haptics.notificationAsync(
      outcome.ok
        ? Haptics.NotificationFeedbackType.Success
        : Haptics.NotificationFeedbackType.Error,
    );
  };

  const title =
    routeFor && !linked
      ? gt`Add route`
      : linked
        ? gt`Connect to ${{ environment: linked.label }}`
        : gt`Add environment`;
  const scanLabel = gt`Scan QR code`;
  const manualLabel = gt`Enter address and code`;
  const reviewLabel = gt`Review address`;
  const reviewDraft = () => {
    if (review && !invalidLink) show("review");
  };
  const message = invalidLink
    ? gt`Paste the full pairing link, or enter just the computer address and code.`
    : (failure?.error ?? autoConnect.error);
  const feedback = message ? (
    <View accessibilityLiveRegion="polite" className="gap-2">
      <Text className="text-sm leading-5 text-danger-foreground">{message}</Text>
      {recovery === "new-code" ? (
        <Text className="text-sm leading-5">{gt`Create a new link in Sharing & access and scan or paste it here.`}</Text>
      ) : recovery === "network" ? (
        <Text className="text-sm leading-5">{gt`Keep Deva Code open. Check that both devices share trusted Wi-Fi or that your remote address is reachable.`}</Text>
      ) : recovery === "approval" ? (
        <Text className="text-sm leading-5">{gt`Check the request on the computer before you try again.`}</Text>
      ) : null}
    </View>
  ) : null;

  if (!saved && page === "manual") {
    return (
      <SettingsScreen
        title={title}
        actions={[
          {
            accessibilityLabel: scanLabel,
            icon: "qrcode.viewfinder",
            disabled: connecting,
            onPress: () => show("scan"),
          },
        ]}
      >
        <KeyboardSheetBody
          toolbar={
            <Button
              fullWidth
              tone="primary"
              label={connecting ? gt`Connecting` : reviewLabel}
              disabled={!review || invalidLink}
              loading={connecting}
              onPress={reviewDraft}
            />
          }
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentInsetAdjustmentBehavior="never"
            contentContainerClassName="gap-4 py-3"
          >
            <Text accessibilityRole="header" className="text-xl font-t3-bold">
              {manualLabel}
            </Text>
            <Text className="text-base leading-6 text-foreground-muted">
              {gt`On your computer, choose Copy link or Show link. Paste the full link in Address, or fill in both fields. Keep the link private.`}
            </Text>
            <View className="gap-1.5">
              <Text className="font-t3-medium">{gt`Address`}</Text>
              <AppTextInput
                accessibilityLabel={gt`Address`}
                placeholder="192.0.2.8:3783"
                value={draft.host}
                editable={!connecting}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                onChangeText={(value) => {
                  const input = changeAddress(value, draft.code);
                  setOwnAttempt(true);
                  setFailure(null);
                  setInvalidLink(!input);
                  setDraft(input ?? { host: "", code: "" });
                }}
              />
            </View>
            <View className="gap-1.5">
              <Text className="font-t3-medium">{gt({ context: "pairing code field" })`Code`}</Text>
              <AppTextInput
                accessibilityLabel={gt({ context: "pairing code field" })`Code`}
                placeholder={gt`Pairing code`}
                value={draft.code}
                editable={!connecting}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                secureTextEntry
                returnKeyType="next"
                onChangeText={(code) => {
                  setOwnAttempt(true);
                  setFailure(null);
                  setDraft({ ...draft, code });
                }}
                onSubmitEditing={reviewDraft}
              />
            </View>
            {feedback}
            {!message && draft.host.trim() && draft.code.trim() && !review ? (
              <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                {gt`Check the address. Enter the computer name or IP address and its port.`}
              </Text>
            ) : null}
            <Button
              fullWidth
              tone="text"
              label={gt`Where do I find the link?`}
              disabled={connecting}
              onPress={() => show("guide")}
            />
          </ScrollView>
        </KeyboardSheetBody>
      </SettingsScreen>
    );
  }

  const fixed = height >= 500;
  const actions =
    !saved && page === "guide" ? (
      <PairingActions fixed={fixed} onScan={() => show("scan")} onManual={() => show("manual")} />
    ) : null;
  return (
    <SettingsScreen title={page === "scan" ? scanLabel : title}>
      <ScrollView
        key={saved ? "saved" : page}
        nestedScrollEnabled
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: 20,
          paddingTop: 18,
          paddingBottom: fixed && actions ? 12 : Math.max(insets.bottom, 18) + 12,
        }}
      >
        <View className="w-full max-w-[560px] grow self-center gap-6">
          {saved ? (
            <SavedPairing
              {...saved}
              firstConnection={!!entry}
              addingRoute={!!routeFor && !linked}
              onDone={finish}
              onOpenThreads={() => {
                selectTab("threads");
                finish();
              }}
            />
          ) : page === "scan" ? (
            <PairingScanner
              onRead={(input) => {
                setDraft(input);
                show("review");
              }}
              onManual={() => show("manual")}
              onGuide={() => show("guide")}
            />
          ) : page === "review" && review ? (
            <>
              <View className="gap-4">
                <Text accessibilityRole="header" className="text-2xl font-t3-bold">
                  {gt`Connect to this computer?`}
                </Text>
                <Text className="text-base leading-6">{gt`Check that this address matches the one on your computer.`}</Text>
                <View className="gap-2 rounded-2xl bg-grouped-card p-4">
                  {linked ? <Text className="font-t3-medium">{linked.label}</Text> : null}
                  <Text selectable className="text-base leading-6">
                    {review.host}
                  </Text>
                </View>
                <Text className="text-sm leading-5 text-foreground-muted">
                  {gt`Check the permissions on your computer. When you tap Connect, your phone sends the one-time code to this address.`}
                </Text>
                {feedback}
              </View>
              <View className="mt-auto gap-1">
                <Button
                  fullWidth
                  tone="primary"
                  icon="checkmark"
                  label={connecting ? gt`Connecting` : gt`Connect`}
                  loading={connecting}
                  disabled={!focused}
                  onPress={() => void connect()}
                />
                <View className="flex-row flex-wrap justify-center">
                  <Button
                    tone="text"
                    label={gt`Edit`}
                    disabled={connecting}
                    onPress={() => show("manual")}
                  />
                  <Button
                    tone="text"
                    label={gt`Scan again`}
                    disabled={connecting}
                    onPress={() => show("scan")}
                  />
                </View>
              </View>
            </>
          ) : (
            <>
              <PairingGuide network={network} onSelect={setNetwork} />
              {account === "signed-in" ? (
                <CloudConnections />
              ) : account ? (
                <Button
                  fullWidth
                  label={gt`Sign in to ${{ product: "Deva Connect" }}`}
                  disabled={account === "loading"}
                  onPress={openAccount}
                />
              ) : null}
              {!fixed ? actions : null}
            </>
          )}
        </View>
      </ScrollView>
      {fixed ? actions : null}
    </SettingsScreen>
  );
}

function CloudConnections() {
  const { connectedEnvironments, onSetEnvironmentEnabled, onRemoveEnvironmentPress } =
    useRemoteConnections();
  const { connectedCloudEnvironments } = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });
  return (
    <View collapsable={false} className="gap-2">
      <Text className="px-4 text-sm font-t3-medium text-foreground-muted">
        <T>Or use the managed relay</T>
      </Text>
      <CloudEnvironmentRows
        connectedCloudEnvironments={connectedCloudEnvironments}
        onSetEnvironmentEnabled={onSetEnvironmentEnabled}
        onRemoveEnvironment={onRemoveEnvironmentPress}
        showHeader={false}
      />
    </View>
  );
}

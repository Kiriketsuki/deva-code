import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import { Linking, Platform } from "react-native";
import type {
  AndroidBackgroundStop,
  AndroidBatterySettingsState,
} from "../../connection/background-loss-history";

interface AndroidAgentNotifications {
  startBackgroundAlerts?(channel: string, title: string): Promise<boolean>;
  stopBackgroundAlerts?(): Promise<void>;
  forgetBackgroundAlerts?(): Promise<void>;
  confirmBackgroundAlerts?(): Promise<boolean>;
  syncBackgroundReconnectAlarm?(alertsActive: boolean, missingIds: ReadonlyArray<string>): boolean;
  finishBackgroundReconnectAttempt?(): void;
  readBackgroundStop?(allowFinalize: boolean): AndroidBackgroundStop | null;
  clearBackgroundStop?(startedAt: number): void;
  getBatterySettingsState?(): AndroidBatterySettingsState | null;
  openBatterySettings?(preferAppInfo: boolean): boolean;
  addListener?(
    eventName: "onBackgroundReconnectAlarm",
    listener: (event?: { readonly rescheduled?: boolean }) => void,
  ): { remove(): void };
  configure(deviceId: string, userId: string, scheme: string, ongoingEnabled: boolean): void;
  clear(): void;
  setThreadOnScreen?(path: string | null): void;
  claimAwayAlert?(key: string): boolean;
  openLiveUpdateSettings?(): boolean;
  showShowcaseActivity?(scheme: string, data: Record<string, string>): void;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<AndroidAgentNotifications>("T3AgentNotifications")
    : null;

function stopBackgroundAlerts(forget = false) {
  if (forget && native?.forgetBackgroundAlerts) return native.forgetBackgroundAlerts();
  return native?.stopBackgroundAlerts?.();
}

export function androidBackgroundAlerts(channel: string, title: string) {
  return {
    confirm: async () => (await native?.confirmBackgroundAlerts?.()) ?? false,
    start: async () => (await native?.startBackgroundAlerts?.(channel, title)) ?? false,
    stop: stopBackgroundAlerts,
  };
}

export function syncAndroidBackgroundReconnectAlarm(
  alertsActive: boolean,
  missingIds: ReadonlyArray<string>,
): boolean {
  return native?.syncBackgroundReconnectAlarm?.(alertsActive, missingIds) ?? true;
}

export function finishAndroidBackgroundReconnectAttempt(): void {
  native?.finishBackgroundReconnectAttempt?.();
}

export function readAndroidBackgroundStop(allowFinalize = true): AndroidBackgroundStop | null {
  return native?.readBackgroundStop?.(allowFinalize) ?? null;
}

export function clearAndroidBackgroundStop(startedAt: number): void {
  native?.clearBackgroundStop?.(startedAt);
}

export function getAndroidBatterySettingsState(): AndroidBatterySettingsState | null {
  return native?.getBatterySettingsState?.() ?? null;
}

export function openAndroidBatterySettings(preferAppInfo: boolean): boolean {
  return native?.openBatterySettings?.(preferAppInfo) ?? false;
}

export function subscribeAndroidBackgroundReconnectAlarm(
  listener: (event?: { readonly rescheduled?: boolean }) => void,
): () => void {
  const subscription = native?.addListener?.("onBackgroundReconnectAlarm", listener);
  return () => subscription?.remove();
}

export function supportsAndroidAgentNotifications(): boolean {
  return typeof native?.configure === "function" && typeof native?.clear === "function";
}

function appScheme(): string {
  const scheme = Constants.expoConfig?.scheme;
  return (Array.isArray(scheme) ? scheme[0] : scheme) ?? "t3code";
}

export function configureAndroidAgentNotifications(
  deviceId: string,
  userId: string,
  ongoingEnabled: boolean,
): void {
  native?.configure?.(deviceId, userId, appScheme(), ongoingEnabled);
}

export function showAndroidShowcaseAgentActivity(data: Record<string, string>): boolean {
  if (!native?.showShowcaseActivity) return false;
  native.showShowcaseActivity(appScheme(), data);
  return true;
}

export function clearAndroidAgentNotifications(): void {
  native?.clear?.();
}

export function setAndroidThreadOnScreen(path: string | null): void {
  native?.setThreadOnScreen?.(path);
}

export function claimAndroidAwayAlert(key: string) {
  return native?.claimAwayAlert?.(key) ?? true;
}

export function supportsAndroidLiveUpdateSettings(): boolean {
  return Platform.OS === "android" && Number(Platform.Version) >= 36;
}

export async function openAndroidLiveUpdateSettings(): Promise<void> {
  if (!native?.openLiveUpdateSettings?.()) {
    await Linking.openSettings();
  }
}

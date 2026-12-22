import { reportAtomCommandResult, settlePromise } from "@deva/client-runtime/state/runtime";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";

type NotificationStatus = "checking" | "enabled" | "disabled" | "unsupported";

export const notificationStatusAtom = makePermissionStatusAtom<NotificationStatus>({
  label: "mobile:notification-permission",
  initial: "checking",
  read: async () => {
    if (Platform.OS !== "ios" && Platform.OS !== "android") return "unsupported";
    const result = await settlePromise(() => Notifications.getPermissionsAsync());
    if (result._tag === "Failure") {
      reportAtomCommandResult(result, { label: "notification permission refresh" });
      return "disabled";
    }
    return result.value.granted ? "enabled" : "disabled";
  },
});

export const agentAlertChannelAtom = makePermissionStatusAtom<
  "checking" | "enabled" | "blocked" | null
>({
  label: "mobile:agent-alert-channel",
  initial: "checking",
  read: async () => {
    if (Platform.OS !== "android" || Number(Platform.Version) < 26) return "enabled";
    const result = await settlePromise(() =>
      Notifications.getNotificationChannelAsync("agent-alerts"),
    );
    if (result._tag === "Failure") {
      reportAtomCommandResult(result, { label: "agent alert channel refresh" });
      return "blocked";
    }
    if (!result.value) return null;
    return result.value.importance === Notifications.AndroidImportance.NONE ? "blocked" : "enabled";
  },
});

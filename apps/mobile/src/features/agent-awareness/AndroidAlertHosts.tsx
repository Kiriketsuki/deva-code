import { Platform } from "react-native";
import { AwayAlertSubscriptions } from "./AwayNotificationsHost";
import { BackgroundAlertsHost } from "./BackgroundAlertsHost";

/**
 * Mount this outside `SafeAreaProvider`, which waits for a drawn view. If the person leaves early,
 * Android draws none until the next open, and the alerts must still run.
 */
export function AndroidAlertHosts() {
  if (Platform.OS !== "android") return null;
  return (
    <>
      <BackgroundAlertsHost />
      <AwayAlertSubscriptions />
    </>
  );
}

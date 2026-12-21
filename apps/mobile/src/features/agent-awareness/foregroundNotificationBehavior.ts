import type { Notification, NotificationBehavior } from "expo-notifications";

import { extractAgentNotificationDeepLink } from "./notificationPayload";
import { createAlertGate, relayAlertKind } from "./awayAlerts";

export const acceptAlert = createAlertGate();

const SHOW: NotificationBehavior = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
};

const SUPPRESS: NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

export function foregroundNotificationBehavior(
  notification: Notification,
  deepLinkOnScreen: string | null,
): NotificationBehavior {
  const target = extractAgentNotificationDeepLink({ notification });
  if (target !== null && target === deepLinkOnScreen) {
    return SUPPRESS;
  }
  const kind = relayAlertKind(notification.request.content.body);
  if (
    target &&
    kind &&
    notification.request.content.data?.awayAlert !== true &&
    !acceptAlert(target, kind, "relay", Date.now())
  )
    return SUPPRESS;
  return SHOW;
}

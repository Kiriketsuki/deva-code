import * as Notifications from "expo-notifications";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Platform } from "react-native";
import { getMessages, msg } from "gt-react-native";

import { markedTextEnglish, type MarkedText } from "@deva/client-runtime/errors";
import { isAppActive } from "../../lib/appState";
import type { MessageResolver } from "../../i18n/messages";

export function ensureAgentAlertChannel(m: MessageResolver) {
  return Notifications.setNotificationChannelAsync("agent-alerts", {
    name: m(msg("Agent alerts")),
    importance: Notifications.AndroidImportance.HIGH,
  });
}

export type NotificationPermissionResult =
  | { readonly type: "unsupported" }
  | { readonly type: "granted" }
  | { readonly type: "denied"; readonly canAskAgain: boolean };

export class NotificationPermissionReadError extends Schema.TaggedError<NotificationPermissionReadError>()(
  "NotificationPermissionReadError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Failed to read notification permissions.")];
  }
}

export class NotificationPermissionRequestError extends Schema.TaggedError<NotificationPermissionRequestError>()(
  "NotificationPermissionRequestError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Failed to request notification permissions.")];
  }
}

const requestPermission = Effect.fn("NotificationPermissions.request")(function* (
  firstConnection: boolean,
): Effect.fn.Return<
  NotificationPermissionResult,
  NotificationPermissionReadError | NotificationPermissionRequestError
> {
  const m = yield* Effect.promise(() => getMessages());
  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return { type: "unsupported" };
  }

  if (Platform.OS === "android") {
    // Expo reports "denied" even before the first Android prompt. Both Settings and the
    // automatic offer create this persistent channel before asking, even if the person declines.
    if (firstConnection) {
      const channel = yield* Effect.tryPromise({
        try: () => Notifications.getNotificationChannelAsync("agent-alerts"),
        catch: (cause) => new NotificationPermissionReadError({ cause }),
      });
      if (channel || !isAppActive()) return { type: "unsupported" };
    }
    yield* Effect.tryPromise({
      try: () => ensureAgentAlertChannel(m),
      catch: (cause) => new NotificationPermissionRequestError({ cause }),
    });
  }

  const existing = yield* Effect.tryPromise({
    try: () => Notifications.getPermissionsAsync(),
    catch: (cause) => new NotificationPermissionReadError({ cause }),
  });
  if (existing.granted) {
    return { type: "granted" };
  }

  if (!existing.canAskAgain || (firstConnection && !isAppActive())) {
    return { type: "denied", canAskAgain: false };
  }

  const requested = yield* Effect.tryPromise({
    try: () =>
      Notifications.requestPermissionsAsync({
        ios: {
          allowAlert: true,
          allowBadge: true,
          allowSound: true,
        },
      }),
    catch: (cause) => new NotificationPermissionRequestError({ cause }),
  });
  return requested.granted
    ? { type: "granted" }
    : { type: "denied", canAskAgain: requested.canAskAgain };
});

export const requestAgentNotificationPermission = requestPermission(false);
export const offerAgentNotificationPermission = requestPermission(true);

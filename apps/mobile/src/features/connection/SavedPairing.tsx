import {
  connectionErrorText,
  connectionRouteId,
  connectionRoutes,
  routeHttpBaseUrl,
} from "@deva/client-runtime/connection";
import type { EnvironmentId } from "@deva/contracts";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironmentPresentation } from "../../state/presentation";
import { usePreparedConnection } from "../../state/session";
import { savedPairingStatus } from "./pairingOutcome";
import { useRetryEnvironment } from "./useRetryEnvironment";

export function SavedPairing({
  environmentId,
  host,
  addingRoute,
  firstConnection,
  onDone,
  onOpenThreads,
}: {
  readonly environmentId: EnvironmentId;
  readonly host: string;
  readonly addingRoute: boolean;
  readonly firstConnection: boolean;
  readonly onDone: () => void;
  readonly onOpenThreads: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { isReady, presentation } = useEnvironmentPresentation(environmentId);
  const prepared = usePreparedConnection(environmentId);
  const retry = useRetryEnvironment();
  const [retrying, setRetrying] = useState(false);
  const entry = presentation?.entry;
  const connection = presentation?.connection;
  const status = isReady && !entry ? "missing" : savedPairingStatus(entry?.enabled, connection);
  const route =
    addingRoute && entry
      ? connectionRoutes(entry).find((item) => routeHttpBaseUrl(item) === host + "/")
      : undefined;
  const active =
    route &&
    Option.isSome(prepared) &&
    connectionRouteId(prepared.value.target) === connectionRouteId(route.target);
  const openThreads = firstConnection && !addingRoute && status === "connected";
  const canRetry =
    status === "offline" ||
    status === "error" ||
    status === "available" ||
    status === "reconnecting";
  const detail = connection && status !== "disabled" ? connectionErrorText(connection, m) : null;

  const statusText = {
    missing: gt`This computer is not in the list. Open Settings → Environments to check your saved computers.`,
    pending: gt`Checking the saved connection…`,
    disabled: gt`This computer is off on this phone. Enable it to connect.`,
    approval: gt`Check the request on your computer to approve this phone.`,
    connected: addingRoute
      ? active
        ? gt`This route is active.`
        : gt`The computer is connected. Check Routes to see which address it is using.`
      : gt`Your phone is connected to this computer.`,
    connecting: gt`Connecting to the computer…`,
    reconnecting: gt`Trying to reconnect…`,
    unsupported: gt`Check for updates on this phone and the computer.`,
    offline: gt`The computer is offline. Check its network and keep Deva Code open.`,
    available: gt`The computer is ready to connect.`,
    error: gt`The connection stopped. You can retry without a new link.`,
  }[status];

  return (
    <View className="gap-5">
      <View className="gap-2" accessibilityLiveRegion="polite">
        <Text accessibilityRole="header" className="text-2xl font-t3-bold">
          {status === "missing"
            ? gt`Check Environments`
            : addingRoute
              ? gt`Route saved`
              : status === "connected"
                ? gt`Connected`
                : gt`Computer saved`}
        </Text>
        <Text className="text-base leading-6">{statusText}</Text>
        {detail ? <Text className="text-sm leading-5 text-foreground-muted">{detail}</Text> : null}
      </View>
      <View className="gap-1 rounded-2xl bg-grouped-card p-4">
        {entry ? <Text className="font-t3-medium text-base">{entry.target.label}</Text> : null}
        <Text selectable className="text-sm leading-5 text-foreground-muted">
          {host}
        </Text>
      </View>
      {canRetry || status === "disabled" ? (
        <Button
          fullWidth
          loading={retrying}
          label={status === "disabled" ? gt`Enable` : gt`Retry`}
          onPress={() => {
            setRetrying(true);
            void retry(environmentId).finally(() => setRetrying(false));
          }}
        />
      ) : null}
      <Button
        fullWidth
        tone="primary"
        label={openThreads ? gt`Open threads` : gt`Done`}
        onPress={openThreads ? onOpenThreads : onDone}
      />
    </View>
  );
}

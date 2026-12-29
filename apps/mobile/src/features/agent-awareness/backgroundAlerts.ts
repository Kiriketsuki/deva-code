import { useEffect, useRef } from "react";

interface Conditions {
  readonly android: boolean;
  readonly enabled: boolean | undefined;
  readonly granted: boolean;
  readonly channel: "enabled" | "blocked" | null;
  readonly hasMachine: boolean;
  readonly active: boolean;
}

/** Only an installation that began without a saved machine can make the automatic offer. */
export function useFirstAlertOffer(
  input: Conditions & {
    readonly catalogReady: boolean;
    readonly ready: boolean;
    readonly connected: boolean;
  },
  offer: () => void,
) {
  const { android, catalogReady, ready, hasMachine, active, connected, enabled, granted, channel } =
    input;
  const eligible = useRef<boolean | null>(null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- The first successful connection can open the Android permission dialog.
  useEffect(() => {
    if (!android || !catalogReady) return;
    if (eligible.current === null) eligible.current = !hasMachine;
    if (!eligible.current || !ready || !hasMachine || !active || !connected) return;
    eligible.current = false;
    if (enabled !== false && !granted && channel === null) offer();
  }, [
    android,
    catalogReady,
    ready,
    hasMachine,
    active,
    connected,
    enabled,
    granted,
    channel,
    offer,
  ]);
}

export type BackgroundAlertsStatus =
  | "off"
  | "permission"
  | "channel"
  | "machine"
  | "starting"
  | "running"
  | "refused";

export function backgroundAlertsPlan(input: Conditions): {
  readonly action: "start" | "confirm" | "stop" | "none";
  readonly status: BackgroundAlertsStatus;
} {
  if (!input.android) return { action: "none", status: "off" };
  // A stop also cancels an in-flight start that Android has not acknowledged.
  const action = "stop";
  if (input.enabled === false) return { action, status: "off" };
  if (!input.granted) return { action, status: "permission" };
  if (input.channel === "blocked") return { action, status: "channel" };
  if (!input.hasMachine) return { action, status: "machine" };
  // A previous stop may still be queued. Start on that same queue even if the service looks live.
  if (input.active) return { action: "start", status: "starting" };
  // Android ends an early service that nobody confirms. A start is not possible from here.
  return { action: "confirm", status: "starting" };
}

interface BackgroundAlertsService {
  /** Keeps an early service. It resolves to false if none runs. */
  confirm(): Promise<boolean>;
  start(): Promise<boolean>;
  /** `forget` also stops the early start at the next open. An unmount does not forget. */
  stop(forget?: boolean): Promise<void> | undefined;
}

export async function syncBackgroundAlerts(
  input: Conditions,
  service: BackgroundAlertsService,
): Promise<BackgroundAlertsStatus> {
  const plan = backgroundAlertsPlan(input);
  if (plan.action === "stop") await service.stop(true);
  if (plan.action === "start") return (await service.start()) ? "running" : "refused";
  if (plan.action === "confirm") return (await service.confirm()) ? "running" : "refused";
  return plan.status;
}

export function useBackgroundAlerts(
  input: Conditions & { readonly ready: boolean },
  service: BackgroundAlertsService,
  setStatus: (status: BackgroundAlertsStatus) => void,
) {
  const { active, android, channel, enabled, granted, hasMachine, ready } = input;
  const stop = service.stop;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- The activity owns the subscription that delivers alerts.
  useEffect(
    () => () => {
      if (android) void stop()?.catch(() => setStatus("refused"));
    },
    [android, stop, setStatus],
  );

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Keep the service in sync with Android permission, saved machines and visibility.
  useEffect(() => {
    // "Off" needs no list of servers, which can fail to load.
    if (!ready && enabled !== false) return;
    let current = true;
    void syncBackgroundAlerts(
      { active, android, channel, enabled, granted, hasMachine },
      service,
    ).then(
      (status) => {
        if (current) setStatus(status);
      },
      () => {
        if (current) setStatus("refused");
      },
    );
    return () => {
      current = false;
    };
  }, [active, android, channel, enabled, granted, hasMachine, ready, service, setStatus]);
}

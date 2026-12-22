import { useEffect } from "react";

interface Conditions {
  readonly android: boolean;
  readonly enabled: boolean | undefined;
  readonly granted: boolean;
  readonly channel: "enabled" | "blocked" | null;
  readonly hasMachine: boolean;
  readonly active: boolean;
}

export type BackgroundAlertsStatus =
  | "off"
  | "permission"
  | "channel"
  | "machine"
  | "starting"
  | "running"
  | "refused";

export function backgroundAlertsPlan(input: Conditions & { readonly running: boolean }): {
  readonly action: "start" | "stop" | "none";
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
  return { action: "none", status: input.running ? "running" : "refused" };
}

interface BackgroundAlertsService {
  running(): boolean;
  start(): Promise<boolean>;
  stop(): Promise<void> | undefined;
}

export async function syncBackgroundAlerts(
  input: Conditions,
  service: BackgroundAlertsService,
): Promise<BackgroundAlertsStatus> {
  const plan = backgroundAlertsPlan({
    ...input,
    running: input.android && !input.active && service.running(),
  });
  if (plan.action === "stop") await service.stop();
  if (plan.action === "start") return (await service.start()) ? "running" : "refused";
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
    if (!ready) return;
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

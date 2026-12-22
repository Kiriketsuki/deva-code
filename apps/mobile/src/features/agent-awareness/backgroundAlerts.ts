interface Conditions {
  readonly android: boolean;
  readonly enabled: boolean | undefined;
  readonly granted: boolean;
  readonly hasMachine: boolean;
  readonly active: boolean;
}

export type BackgroundAlertsStatus =
  | "off"
  | "permission"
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
  if (!input.hasMachine) return { action, status: "machine" };
  if (input.running) return { action: "none", status: "running" };
  return input.active
    ? { action: "start", status: "starting" }
    : { action: "none", status: "refused" };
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
  const plan = backgroundAlertsPlan({ ...input, running: input.android && service.running() });
  if (plan.action === "stop") await service.stop();
  if (plan.action === "start") return (await service.start()) ? "running" : "refused";
  return plan.status;
}

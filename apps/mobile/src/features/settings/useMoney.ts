import { AuthDiagnosticsReadScope, type EnvironmentId, type MoneyMutation } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";

/** True or false says how the save ended. Null means that an earlier command still runs. */
export type SaveMoney = (change: MoneyMutation) => Promise<boolean | null>;

export function useMoneyAllowed(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  return allowed && config?.environment.capabilities.moneyManager === true;
}

/**
 * The machine behind a Money Manager screen, or null when the screen may show no spend for it.
 * A lost connection keeps the machine, so an open draft survives it.
 */
export function useMoneyMachine(environmentId: EnvironmentId) {
  const machine = useWorkspaceEnvironments().find((entry) => entry.environmentId === environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthDiagnosticsReadScope);
  const unsupported = config != null && config.environment.capabilities.moneyManager !== true;
  if (machine === undefined || denied || unsupported) return null;
  return {
    label: machine.environmentLabel,
    connected: machine.connectionState === "connected",
  };
}

export function useMoneySummary(environmentId: EnvironmentId, threadId?: string) {
  return useAtomValue(
    serverEnvironment.moneySummary({ environmentId, input: threadId ? { threadId } : {} }),
  );
}

export function useMoneyUpdate(environmentId: EnvironmentId) {
  const writable = useAtomValue(serverEnvironment.moneyUpdate.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.moneyUpdate);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<MoneyMutation["type"] | null>(null);
  const inFlight = useRef(false);
  const save: SaveMoney = async (input) => {
    // Overlapping commands to one machine share a single request, so a second one would be lost.
    if (inFlight.current) return null;
    inFlight.current = true;
    setPending(true);
    const result = await update({ environmentId, input });
    inFlight.current = false;
    const saved = result._tag === "Success";
    setFailed(saved ? null : input.type);
    setPending(false);
    return saved;
  };
  return { writable, pending, failed, save };
}

import {
  AuthDiagnosticsReadScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type MoneyMutation,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { useExclusiveCommand } from "../../state/queueItemsInFlight";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";

/** True or false says how the save ended. Null means that another command still runs. */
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

/** The money commands of one machine. They share one guard on every screen, also after a remount. */
export function useMoneyUpdate(environmentId: EnvironmentId) {
  const writable = useAtomValue(serverEnvironment.moneyUpdate.permissionAtom(environmentId));
  const writeDenied = useEnvironmentScopeDenied(environmentId, AuthSettingsWriteScope);
  const update = useAtomCommand(serverEnvironment.moneyUpdate);
  const { pending, exclusive } = useExclusiveCommand(JSON.stringify([environmentId, "money"]));
  const [failed, setFailed] = useState<MoneyMutation["type"] | null>(null);
  const save: SaveMoney = async (input) => {
    // A command that overlaps another joins its request, and the server never gets it.
    const result = await exclusive(() => update({ environmentId, input }));
    if (result === null) return null;
    const saved = result._tag === "Success";
    setFailed(saved ? null : input.type);
    return saved;
  };
  return { writable, writeDenied, pending, failed, save };
}

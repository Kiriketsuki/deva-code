import { AuthDiagnosticsReadScope, type EnvironmentId, type MoneyMutation } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export type SaveMoney = (change: MoneyMutation) => Promise<boolean>;

export function useMoneyAllowed(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  return allowed && config?.environment.capabilities.moneyManager === true;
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
  const save: SaveMoney = async (input) => {
    setPending(true);
    const result = await update({ environmentId, input });
    const saved = result._tag === "Success";
    setFailed(saved ? null : input.type);
    setPending(false);
    return saved;
  };
  return { writable, pending, failed, save };
}

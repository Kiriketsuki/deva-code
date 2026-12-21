import { AuthDiagnosticsReadScope, type EnvironmentId, type MoneyMutation } from "@deva/contracts";
import { MoneyPanel } from "./MoneyPanel";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useGT } from "gt-react";
type Props = { environmentId: EnvironmentId; threadId?: string; label?: string };
export function MoneyManager(props: Props) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const allowed = useEnvironmentScope(props.environmentId, AuthDiagnosticsReadScope);
  if (!allowed || !config?.environment.capabilities.moneyManager) return null;
  return <MoneyView {...props} />;
}

function MoneyView({ environmentId, threadId, label }: Props) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const query = useAtomValue(
    serverEnvironment.moneySummary({ environmentId, input: threadId ? { threadId } : {} }),
  );
  const writable = useAtomValue(serverEnvironment.moneyUpdate.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.moneyUpdate);
  const save = async (input: MoneyMutation) => {
    setPending(true);
    const result = await update({ environmentId, input });
    setFailed(result._tag !== "Success");
    setPending(false);
  };
  if (query._tag !== "Success")
    return threadId ? null : (
      <span>{query._tag === "Failure" ? gt`Spend unavailable` : gt`Loading spend…`}</span>
    );
  return (
    <MoneyPanel
      {...(threadId ? { threadId } : {})}
      {...(label ? { label } : {})}
      writable={writable}
      pending={pending}
      failed={failed}
      save={save}
      data={query.value}
    />
  );
}

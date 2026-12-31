import { BotDecisionId, type EnvironmentId } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { use } from "react";
import { Button } from "../../components/ui/Button";
import { botHomeAtom, openBots } from "./botState";

export default function BotRequest({
  environmentId,
  id,
}: {
  environmentId: EnvironmentId;
  id: string;
}) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const home = useAtomValue(botHomeAtom(environmentId));
  return home?.capabilities?.nativeDecisions ? (
    <Button
      label={gt`Review Bot request`}
      onPress={() =>
        openBots(registry, home, { kind: "inbox", decisionId: BotDecisionId.make(id) })
      }
    />
  ) : null;
}

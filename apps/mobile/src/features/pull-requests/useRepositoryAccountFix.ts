import { useAtomValue } from "@effect/atom-react";
import type { RepositoryAccountFix } from "@deva/client-runtime/repository-read-errors";
import { createAccountFixCapableAtom } from "@deva/client-runtime/state/source-control";
import type { EnvironmentId } from "@deva/contracts";

import { environmentPresentations } from "../../state/presentation";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";

const capableAtom = createAccountFixCapableAtom({
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
  permissionAtom: sourceControlEnvironment.findAccount.permissionAtom,
});

export function useRepositoryAccountFix(
  environmentIds: ReadonlyArray<EnvironmentId>,
  onChanged?: (environmentId: EnvironmentId) => void,
): RepositoryAccountFix {
  const capable = useAtomValue(capableAtom([...new Set(environmentIds)].sort().join("\0")));
  const findAccount = useAtomCommand(sourceControlEnvironment.findAccount, {
    label: "find source control account",
    reportFailure: false,
  });
  const restoreAccountRule = useAtomCommand(sourceControlEnvironment.restoreAccountRule, {
    label: "undo source control account rule",
    reportFailure: false,
  });
  return {
    canFind: (environmentId) => capable.has(environmentId),
    findAccount: async (environmentId, input) => {
      const result = await findAccount({ environmentId, input });
      return result._tag === "Success" ? result.value : null;
    },
    restoreAccountRule: async (environmentId, input) => {
      const result = await restoreAccountRule({ environmentId, input });
      return result._tag === "Success" && result.value.restored;
    },
    ...(onChanged === undefined ? {} : { onChanged }),
  };
}

import type { EnvironmentId } from "@deva/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { threadGovernanceEnvironment } from "../state/threadGovernance";
import { useAtomCommand } from "../state/use-atom-command";

/**
 * The global kill switch. It pauses every automatic main merge on one environment and leaves each
 * Owner's grant as it is, so Resume restores the same policy.
 */
export function useGovernanceKillSwitch(
  environmentId: EnvironmentId | null,
  governanceEnvironment = threadGovernanceEnvironment,
) {
  const m = useMessages();
  const canSet = useAtomValue(governanceEnvironment.setKillSwitch.permissionAtom(environmentId));
  const setKillSwitch = useAtomCommand(governanceEnvironment.setKillSwitch, {
    reportFailure: false,
  });

  const setPaused = async (paused: boolean): Promise<boolean> => {
    if (environmentId === null) return false;
    const result = await setKillSwitch({ environmentId, input: { paused } });
    if (isAtomCommandInterrupted(result)) return false;
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: m(paused ? msg("Main auto-merges paused") : msg("Main auto-merges resumed")),
        description: m(msg("Owner grants stay as they are.")),
      });
      return true;
    }
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: m(msg("Could not change the kill switch")),
      description: error instanceof Error ? error.message : m(msg("Try again.")),
    });
    return false;
  };

  return { canSet: environmentId !== null && canSet, setPaused };
}

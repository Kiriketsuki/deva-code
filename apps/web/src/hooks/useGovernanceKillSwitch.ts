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
 * Pause automatic main merges. It pauses every automatic main merge on one environment and leaves
 * each Owner's saved Main merges preset as it is, so Resume restores the same preset.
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
        title: m(
          paused ? msg("Automatic main merges paused") : msg("Automatic main merges resumed"),
        ),
        description: m(msg("Each Owner keeps their saved preset.")),
      });
      return true;
    }
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: m(
        paused
          ? msg("Could not pause automatic main merges")
          : msg("Could not resume automatic main merges"),
      ),
      description: error instanceof Error ? error.message : m(msg("Try again.")),
    });
    return false;
  };

  return { canSet: environmentId !== null && canSet, setPaused };
}

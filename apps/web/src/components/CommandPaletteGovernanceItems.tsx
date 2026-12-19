import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";

import { useGovernanceKillSwitch } from "../hooks/useGovernanceKillSwitch";
import { usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerSettingsAtom } from "../state/server";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";

/**
 * The global kill switch as a palette row. It acts on the primary environment, the one whose
 * settings the palette reads, and it never changes an Owner's grant.
 */
export function useCommandPaletteKillSwitchItem(): CommandPaletteActionItem | null {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const paused = useAtomValue(primaryServerSettingsAtom).governanceMainAutoMergePaused;
  const killSwitch = useGovernanceKillSwitch(environmentId);
  if (!killSwitch.canSet) return null;
  return {
    kind: "action",
    value: "action:governance-kill-switch",
    title: paused ? gt`Resume main auto-merges` : gt`Pause all main auto-merges`,
    searchTerms: [
      "kill switch",
      "pause auto merge",
      "resume auto merge",
      "governance",
      gt`Pause all main auto-merges`,
      gt`Resume main auto-merges`,
    ],
    icon: paused ? (
      <PlayIcon className={ITEM_ICON_CLASS} />
    ) : (
      <PauseIcon className={ITEM_ICON_CLASS} />
    ),
    run: async () => {
      await killSwitch.setPaused(!paused);
    },
  };
}

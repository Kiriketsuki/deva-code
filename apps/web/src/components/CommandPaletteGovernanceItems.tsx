import { MERGE_RULES_COPY } from "@deva/client-runtime/state/merge-rules";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";

import { useGovernanceKillSwitch } from "../hooks/useGovernanceKillSwitch";
import { usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerSettingsAtom } from "../state/server";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";

/**
 * Pause main merges as a palette row. It acts on the primary environment, the one whose
 * settings the palette reads, and it never changes an Owner's saved rule.
 */
export function useCommandPaletteKillSwitchItem(): CommandPaletteActionItem | null {
  const gt = useGT();
  const m = useMessages();
  const environmentId = usePrimaryEnvironmentId();
  const paused = useAtomValue(primaryServerSettingsAtom).governanceMainAutoMergePaused;
  const killSwitch = useGovernanceKillSwitch(environmentId);
  if (!killSwitch.canSet) return null;
  return {
    kind: "action",
    value: "action:governance-kill-switch",
    title: paused ? m(MERGE_RULES_COPY.resumeMainMerges) : m(MERGE_RULES_COPY.pauseMainMerges),
    searchTerms: [
      "kill switch",
      "global kill switch",
      "pause auto merge",
      "resume auto merge",
      "governance",
      "policy",
      "merge policy",
      "grant",
      "Roles & governance",
      "rules",
      "merge rules",
      "main merges",
      "Pause all main auto-merges",
      "Resume main auto-merges",
      "Pause automatic main merges",
      "Resume automatic main merges",
      m(MERGE_RULES_COPY.pauseMainMerges),
      m(MERGE_RULES_COPY.resumeMainMerges),
      gt`Merge rules`,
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

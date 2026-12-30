import { MERGE_RULES_COPY } from "@deva/client-runtime/state/merge-rules";
import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";

import { usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerSettingsAtom } from "../state/server";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";

/**
 * Opens Pause main merges in Settings without changing the switch from the palette.
 */
export function useCommandPaletteKillSwitchItem(): CommandPaletteActionItem | null {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const environmentId = usePrimaryEnvironmentId();
  const paused = useAtomValue(primaryServerSettingsAtom).governanceMainAutoMergePaused;
  if (environmentId === null) return null;
  return {
    kind: "action",
    value: "action:governance-kill-switch",
    title: paused ? m(MERGE_RULES_COPY.resumeMainMerges) : m(MERGE_RULES_COPY.pauseMainMerges),
    description: m(MERGE_RULES_COPY.mergeRulesTitle),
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
      await navigate({
        to: "/settings/threads",
        hash: "governance-kill-switch",
        search: { machine: environmentId },
        replace: pathname === "/settings/threads",
        hashScrollIntoView: false,
        state: { settingsTargetHighlight: true },
      });
    },
  };
}

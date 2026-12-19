import type { EnvironmentId } from "@deva/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { useEffect } from "react";

import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { threadGovernanceEnvironment } from "~/state/threadGovernance";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  ONE_CLICK_REVERT_REASON,
  showGovernanceMergedToast,
  showGovernanceRevertResultToast,
} from "./governanceMergeToast";

export interface GovernanceMainMergeToastsProps {
  readonly environmentId: EnvironmentId;
  readonly governanceEnvironment?: typeof threadGovernanceEnvironment | undefined;
  readonly constitutionEnvironment?: typeof threadConstitutionEnvironment | undefined;
}

/**
 * Merge events this page already announced. The event atom keeps its last value, so a remount
 * would show the same merge again without this page-wide record.
 */
const announcedMerges = new Set<string>();

/**
 * Follows the environment's governance events and announces each merge into the default branch
 * with a one-click Revert. Integration merges stay quiet here.
 */
export function GovernanceMainMergeToasts({
  environmentId,
  governanceEnvironment = threadGovernanceEnvironment,
  constitutionEnvironment = threadConstitutionEnvironment,
}: GovernanceMainMergeToastsProps) {
  const gt = useGT();
  const m = useMessages();
  const latest = useAtomValue(governanceEnvironment.mainMergeEvents(environmentId));
  const canRevert = useAtomValue(governanceEnvironment.revertMerge.permissionAtom(environmentId));
  const revertMerge = useAtomCommand(governanceEnvironment.revertMerge, { reportFailure: false });
  // The revert resets the Owner grant on the server. This read refreshes an open drawer.
  const reloadConstitution = useAtomCommand(constitutionEnvironment.get, { reportFailure: false });
  const event = AsyncResult.isSuccess(latest) ? latest.value : null;
  const revertFailed = gt`The revert failed.`;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- shows a toast, an external system, once per live merge event
  useEffect(() => {
    if (event === null) return;
    const key = `${environmentId}:${event.occurredAt}:${event.prUrl}`;
    if (announcedMerges.has(key)) return;
    announcedMerges.add(key);
    const revert = async () => {
      const result = await revertMerge({
        environmentId,
        input: { threadId: event.threadId, prUrl: event.prUrl, reason: ONE_CLICK_REVERT_REASON },
      });
      if (isAtomCommandInterrupted(result)) return;
      if (result._tag === "Success") {
        showGovernanceRevertResultToast({ m, revertPrUrl: result.value.revertPrUrl });
        void reloadConstitution({ environmentId, input: { threadId: event.threadId } });
        return;
      }
      const error = squashAtomCommandFailure(result);
      showGovernanceRevertResultToast({
        m,
        revertPrUrl: null,
        error: error instanceof Error ? error.message : revertFailed,
      });
    };
    showGovernanceMergedToast({
      m,
      prUrl: event.prUrl,
      baseBranchClass: "main",
      onRevert: canRevert ? () => void revert() : undefined,
    });
  }, [event, environmentId, canRevert, revertMerge, reloadConstitution, m, revertFailed]);

  return null;
}

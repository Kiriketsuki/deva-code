import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { toastManager } from "../ui/toast";

/** Recorded on the revert event. Server-side records stay English. */
export const ONE_CLICK_REVERT_REASON = "Reverted from the main merge toast.";

/**
 * Announces a governed merge. Only a merge into the default branch offers a one-click Revert,
 * and that Revert also resets the Owner's grant to `human_only` on the server.
 */
export function showGovernanceMergedToast(
  input:
    | {
        readonly m: MessageResolver;
        readonly prUrl: string;
        readonly baseBranchClass: "main";
        /** Unset when the caller may not revert, so the toast shows no action. */
        readonly onRevert?: (() => void) | undefined;
      }
    | {
        readonly m: MessageResolver;
        readonly prUrl: string;
        readonly baseBranchClass: "integration";
        readonly baseRef: string;
      },
): void {
  if (input.baseBranchClass === "integration") {
    toastManager.add({
      type: "success",
      title: input.m(msg`Merged into ${{ branch: input.baseRef }}`),
      description: input.prUrl,
    });
    return;
  }
  toastManager.add({
    type: "success",
    title: input.m(msg("Merged into the default branch")),
    description: input.prUrl,
    ...(input.onRevert === undefined
      ? {}
      : {
          actionProps: {
            children: input.m(msg({ context: "verb, reverts a merge" })`Revert`),
            onClick: input.onRevert,
          },
        }),
  });
}

export function showGovernanceRevertResultToast(input: {
  readonly m: MessageResolver;
  readonly revertPrUrl: string | null;
  readonly error?: string | undefined;
}): void {
  if (input.error !== undefined) {
    toastManager.add({
      type: "error",
      title: input.m(msg("Could not revert the merge")),
      description: input.error,
    });
    return;
  }
  toastManager.add({
    type: "success",
    title: input.m(msg("Merge reverted")),
    description: input.m(
      input.revertPrUrl === null
        ? msg("The Owner's main merge grant is back to human only.")
        : msg`Revert PR: ${{ url: input.revertPrUrl }}. The Owner's main merge grant is back to human only.`,
    ),
  });
}

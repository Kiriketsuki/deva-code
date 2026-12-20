import {
  countSelectedChecklistItems,
  estimatePostReseedSavings,
  handheldCompactionClosesComposer,
} from "@deva/client-runtime/state/handheld-compaction";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import type { EnvironmentId, HandheldCompactionSession, ThreadId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { mSource, msg, useGT } from "gt-react";
import { ListChecksIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { MessageResolver } from "~/i18n/messages";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import {
  canRunHandheldCompactionAtom,
  handheldCompactionEnvironment,
} from "~/state/handheldCompaction";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { closeHandheldCompactionSheet, openHandheldCompactionSheet } from "./ChatOverlayHosts";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Why the composer is closed during handheld pre-compaction, or null when open. */
export function handheldCompactionSendBlockReason(
  session: HandheldCompactionSession | null | undefined,
  resolve: MessageResolver = mSource,
): string | null {
  if (!handheldCompactionClosesComposer(session)) return null;
  return session?.status === "reseeding"
    ? resolve(msg("Reseeding fresh context…"))
    : resolve(msg("Paused for pre-compaction review"));
}

/** Composer banner for an active handheld pre-compaction session on this thread. */
export function useHandheldCompactionBannerItem(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly threadKey: string | null;
  readonly session: HandheldCompactionSession | null;
}): ComposerBannerStackItem | null {
  const { environmentId, threadId, threadKey, session } = input;
  const gt = useGT();
  const locale = useFormattingLocale();
  const canOperate = useAtomValue(canRunHandheldCompactionAtom(environmentId));
  const cancel = useAtomCommand(handheldCompactionEnvironment.cancel, { reportFailure: false });
  const retryExtract = useAtomCommand(handheldCompactionEnvironment.retryExtract, {
    reportFailure: false,
  });
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);

  if (session === null || threadId === null || threadKey === null) return null;

  const handleCancel = () => {
    setCancelling(true);
    void cancel({
      environmentId,
      input: { threadId, pauseId: session.id, resumeQueuedRuns: true },
    }).then((result) => {
      setCancelling(false);
      if (result._tag === "Success") {
        closeHandheldCompactionSheet(threadKey);
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not resume thread`,
          ...(error instanceof Error ? { description: error.message } : {}),
        }),
      );
    });
  };

  const handleRetry = () => {
    setRetrying(true);
    void retryExtract({
      environmentId,
      input: { threadId, pauseId: session.id },
    }).then((result) => {
      setRetrying(false);
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not retry extraction`,
          ...(error instanceof Error ? { description: error.message } : {}),
        }),
      );
    });
  };

  const id = `handheld-compaction:${session.id}:${session.status}`;

  switch (session.status) {
    case "extracting":
      return {
        id,
        variant: "info",
        icon: <Spinner size="xs" />,
        title: gt`Preparing pre-compaction checklist…`,
        description: gt`Extracting key context before clearing history.`,
        actions: (
          <>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => openHandheldCompactionSheet(threadKey)}
            >
              {gt`View`}
            </Button>
            {canOperate ? (
              <Button size="xs" variant="ghost" disabled={cancelling} onClick={handleCancel}>
                {gt`Cancel`}
              </Button>
            ) : null}
          </>
        ),
      };
    case "paused_for_compaction": {
      const selected = countSelectedChecklistItems(session.items);
      const total = session.items.length;
      const savings = estimatePostReseedSavings(session);
      return {
        id,
        variant: "warning",
        icon: <ListChecksIcon />,
        title: session.awayModePaused
          ? gt`Paused while away for pre-compaction review`
          : gt`Paused for pre-compaction review`,
        description: gt`${{ selected }}/${{ total }} items · ~${{ tokens: formatContextWindowTokens(savings.estimatedReseedTokens, locale) }} (${{ percent: savings.savedPercent }}% saved)`,
        actions: (
          <>
            <Button
              size="xs"
              variant="default"
              onClick={() => openHandheldCompactionSheet(threadKey)}
            >
              {gt`Review & Reseed`}
            </Button>
            {canOperate ? (
              <Button size="xs" variant="ghost" disabled={cancelling} onClick={handleCancel}>
                {gt`Resume`}
              </Button>
            ) : null}
          </>
        ),
      };
    }
    case "reseeding":
      return {
        id,
        variant: "info",
        icon: <Spinner size="xs" />,
        title: gt`Reseeding fresh context…`,
        description: gt`Starting a clean context window with your curated handoff.`,
      };
    case "failed":
      return {
        id,
        variant: "error",
        icon: <TriangleAlertIcon />,
        title: gt`Pre-compaction failed`,
        description:
          session.reseedError ?? session.extractionError ?? gt`Retry or resume the thread.`,
        actions: (
          <>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => openHandheldCompactionSheet(threadKey)}
            >
              {gt`Review & Reseed`}
            </Button>
            {canOperate ? (
              <>
                <Button size="xs" variant="ghost" disabled={retrying} onClick={handleRetry}>
                  <RefreshCwIcon aria-hidden />
                  {gt`Retry`}
                </Button>
                <Button size="xs" variant="ghost" disabled={cancelling} onClick={handleCancel}>
                  {gt`Resume`}
                </Button>
              </>
            ) : null}
          </>
        ),
      };
  }
}

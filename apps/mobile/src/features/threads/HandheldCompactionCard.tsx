import { handheldCompactionStatusLabel } from "@deva/client-runtime/contract-labels";
import {
  countSelectedChecklistItems,
  estimatePostReseedSavings,
} from "@deva/client-runtime/state/handheld-compaction";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import type { HandheldCompactionSession } from "@deva/contracts";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { formatTokens } from "@deva/shared/usageFormat";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import {
  handheldCompactionEnvironment,
  useCanRunHandheldCompaction,
} from "../../state/handheldCompaction";
import { useAtomCommand } from "../../state/use-atom-command";
import { HandheldCompactionSheet } from "./HandheldCompactionSheet";

export function HandheldCompactionCard(props: {
  readonly thread: EnvironmentThreadShell;
  readonly session: HandheldCompactionSession | null;
}) {
  const { thread, session } = props;
  const gt = useGT();
  const m = useMessages();
  const canOperate = useCanRunHandheldCompaction(thread.environmentId);
  const cancel = useAtomCommand(handheldCompactionEnvironment.cancel, { reportFailure: false });
  const retryExtract = useAtomCommand(handheldCompactionEnvironment.retryExtract, {
    reportFailure: false,
  });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);

  if (session === null) return null;

  const selected = countSelectedChecklistItems(session.items);
  const total = session.items.length;
  const savings = estimatePostReseedSavings(session);

  const handleResume = async () => {
    setCancelling(true);
    const result = await cancel({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, pauseId: session.id, resumeQueuedRuns: true },
    });
    setCancelling(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not resume thread`,
      failure instanceof Error ? failure.message : gt`Try again.`,
    );
  };

  const handleRetry = async () => {
    setRetrying(true);
    const result = await retryExtract({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, pauseId: session.id },
    });
    setRetrying(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not retry extraction`,
      failure instanceof Error ? failure.message : gt`Try again.`,
    );
  };

  const detail =
    session.status === "paused_for_compaction"
      ? gt`${{ selected }}/${{ total }} items · ~${{ tokens: formatTokens(savings.estimatedReseedTokens) }} (${{ percent: savings.savedPercent }}% saved)`
      : session.status === "extracting"
        ? gt`Extracting key context before clearing history.`
        : session.status === "reseeding"
          ? gt`Starting a fresh context window with your curated handoff.`
          : (session.reseedError ?? session.extractionError ?? gt`Retry or resume the thread.`);

  return (
    <>
      <View className="mx-3 mb-2 gap-2 rounded-xl border border-border-subtle bg-screen p-3">
        <Text
          className={cn(
            "text-sm font-t3-bold",
            session.status === "failed" ? "text-danger-foreground" : "text-foreground",
          )}
        >
          {handheldCompactionStatusLabel(session.status, m)}
        </Text>
        <Text className="text-sm text-foreground-secondary">{detail}</Text>
        {session.status !== "reseeding" ? (
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Review & Reseed`}
              size="compact"
              tone={session.status === "paused_for_compaction" ? "primary" : "secondary"}
              onPress={() => setSheetOpen(true)}
            />
            {session.status === "failed" && canOperate ? (
              <Button
                label={gt`Retry`}
                size="compact"
                tone="secondary"
                loading={retrying}
                onPress={() => void handleRetry()}
              />
            ) : null}
            {canOperate ? (
              <Button
                label={gt`Resume`}
                size="compact"
                tone="text"
                loading={cancelling}
                onPress={() => void handleResume()}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      {sheetOpen ? (
        <HandheldCompactionSheet
          environmentId={thread.environmentId}
          threadId={thread.id}
          session={session}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}
    </>
  );
}

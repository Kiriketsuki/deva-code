import {
  compactionThresholdLabels,
  type CompactionProximity,
} from "@deva/client-runtime/state/compaction-proximity";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@deva/contracts";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  handheldCompactionEnvironment,
  useCanRunHandheldCompaction,
} from "../../state/handheldCompaction";
import { useAtomCommand } from "../../state/use-atom-command";

export function CompactionMeter({
  proximity,
  environmentId,
  threadId,
  canStart,
}: {
  proximity: CompactionProximity;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  canStart: boolean;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const permitted = useCanRunHandheldCompaction(environmentId);
  const start = useAtomCommand(handheldCompactionEnvironment.start, { reportFailure: false });
  const compact = async () => {
    setPending(true);
    const result = await start({ environmentId, input: { threadId, triggerReason: "manual" } });
    setPending(false);
    setOpen(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      m(msg("Could not start compaction")),
      failure instanceof Error ? failure.message : m(msg("Try again.")),
    );
  };
  const percent = proximity.status === "ok" ? proximity.percentOfThreshold : null;
  const label =
    percent === null
      ? m(msg("Context usage not reported by this provider"))
      : m(msg`Context usage at ${{ percent }}% of threshold`);
  const level = proximity.status === "ok" ? proximity.level : "neutral";
  const color =
    level === "warning"
      ? "text-warning-foreground"
      : level === "urgent"
        ? "text-danger-foreground"
        : "text-foreground-muted";
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => setOpen(true)}
        className="h-10 min-w-10 items-center justify-center active:opacity-70"
      >
        <Text
          className={`rounded-full bg-separator/30 px-1.5 py-1 font-t3-medium text-xs tabular-nums ${color}`}
        >
          {percent === null ? "?" : `${percent}%`}
        </Text>
      </Pressable>
      {open ? (
        <Sheet title={m(msg("Context usage"))} onClose={() => setOpen(false)}>
          <SheetScrollView className="flex-1" contentContainerClassName="gap-4 px-4 pt-4">
            <Text className="font-t3-medium text-sm text-foreground">{label}</Text>
            {proximity.status === "ok" ? (
              <>
                {[
                  [m(msg("Tokens used")), proximity.usedTokens.toLocaleString(locale)],
                  [
                    m(msg("Model window")),
                    proximity.maxTokens?.toLocaleString(locale) ?? m(msg("Unavailable")),
                  ],
                  [m(msg("Threshold")), proximity.thresholdTokens.toLocaleString(locale)],
                  [m(msg("Source")), m(compactionThresholdLabels[proximity.thresholdSource])],
                ].map(([name, value]) => (
                  <View key={name} className="flex-row justify-between gap-2">
                    <Text className="text-sm text-foreground-muted">{name}</Text>
                    <Text className="shrink text-right text-sm text-foreground">{value}</Text>
                  </View>
                ))}
                {canStart && permitted ? (
                  <Button
                    label={m(msg("Compact now"))}
                    disabled={pending}
                    onPress={() => void compact()}
                  />
                ) : null}
              </>
            ) : null}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

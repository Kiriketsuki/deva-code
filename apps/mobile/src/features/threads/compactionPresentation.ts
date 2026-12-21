import type { CompactionProximity } from "@deva/client-runtime/state/compaction-proximity";
import { contextCompactionTokenCounts } from "@deva/client-runtime/work-log/presentation";
import type { OrchestrationV2TurnItem } from "@deva/contracts";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export function compactionMeterPresentation(
  input: { proximity: CompactionProximity; canStart: boolean; permitted: boolean },
  resolve: MessageResolver = mSource,
) {
  const { proximity, canStart, permitted } = input;
  if (proximity.status === "unavailable") {
    return {
      value: "?",
      label: resolve(msg("Context usage not reported by this provider")),
      color: "text-foreground-muted",
      actionLabel: null,
    };
  }
  const percent = proximity.percentOfThreshold;
  return {
    value: `${percent}%`,
    label: resolve(msg`Context usage at ${{ percent }}% of threshold`),
    color:
      proximity.level === "warning"
        ? "text-warning-foreground"
        : proximity.level === "urgent"
          ? "text-danger-foreground"
          : "text-foreground-muted",
    actionLabel: canStart && permitted ? resolve(msg("Compact now")) : null,
  };
}

export function compactionPresentation(
  input: {
    item: Pick<
      Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
      "status" | "summary" | "beforeTokenCount" | "afterTokenCount"
    >;
    label: string;
    title?: string | undefined;
    compacting?: string | undefined;
    active: boolean;
    locale: string;
  },
  resolve: MessageResolver = mSource,
) {
  const { item } = input;
  const failed = item.status === "failed";
  const completed = item.status === "completed";
  const summary = item.summary?.trim();
  const tokens = completed ? contextCompactionTokenCounts(item, input.locale) : null;
  const label = input.active
    ? (input.compacting ?? resolve(msg("Compacting context...")))
    : completed
      ? (input.title ?? resolve(msg("Context compacted")))
      : failed && summary
        ? `${input.label} · ${summary}`
        : input.label;
  return {
    label,
    failed,
    tokens,
    summary: completed ? summary : undefined,
    expandable: completed && Boolean(tokens || summary),
  };
}

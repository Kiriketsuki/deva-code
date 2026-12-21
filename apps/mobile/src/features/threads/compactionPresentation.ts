import { contextCompactionTokenCounts } from "@deva/client-runtime/work-log/presentation";
import type { OrchestrationV2TurnItem } from "@deva/contracts";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export function compactionPresentation(
  input: {
    item: Pick<
      Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
      "status" | "summary" | "beforeTokenCount" | "afterTokenCount"
    >;
    label: string;
    title?: string | undefined;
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
    ? resolve(msg("Compacting context..."))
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

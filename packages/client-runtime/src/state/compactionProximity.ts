import {
  computeHandheldTriggerThreshold,
  DEFAULT_HANDHELD_COMPACTION_THRESHOLD_RATIO,
  resolveEffectiveAutoCompactThreshold,
  type HandheldCompactionUsageSnapshot,
  type ProviderTurnId,
  type RunId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";
import { keptProviderTurns } from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";

export const COMPACTION_WARNING_RATIO = 0.75;
export const COMPACTION_URGENT_RATIO = 0.9;

interface Policy {
  readonly driverKind?: string | undefined;
  readonly enabled?: boolean;
  readonly thresholdRatio?: number;
}

interface Usage {
  readonly usedTokens: number;
  readonly maxTokens?: number | null | undefined;
  readonly autoCompactThreshold?: number | null | undefined;
}

function positive(value: number | null | undefined) {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

export function deriveCompactionProximity(
  snapshot: Usage | null,
  policy: Policy = {},
  sessionUsage?: HandheldCompactionUsageSnapshot,
) {
  const maxTokens = positive(snapshot?.maxTokens);
  const reported = positive(snapshot?.autoCompactThreshold);
  if (
    !snapshot ||
    !Number.isFinite(snapshot.usedTokens) ||
    snapshot.usedTokens < 0 ||
    (maxTokens === null && reported === null)
  )
    return { status: "unavailable" } as const;

  const auto = resolveEffectiveAutoCompactThreshold({
    driverKind: policy.driverKind ?? "",
    maxTokens,
    reportedAutoCompactThreshold: reported,
  });
  const handheld = policy.enabled
    ? (positive(sessionUsage?.triggerThresholdTokens) ??
      computeHandheldTriggerThreshold(
        { maxTokens, autoCompactThreshold: auto },
        policy.thresholdRatio ?? DEFAULT_HANDHELD_COMPACTION_THRESHOLD_RATIO,
      ))
    : null;
  const thresholdTokens = handheld ?? auto ?? maxTokens;
  if (thresholdTokens === null) return { status: "unavailable" } as const;
  const ratio = snapshot.usedTokens / thresholdTokens;
  return {
    status: "ok",
    level:
      ratio >= COMPACTION_URGENT_RATIO
        ? "urgent"
        : ratio >= COMPACTION_WARNING_RATIO
          ? "warning"
          : "neutral",
    percentOfThreshold: Math.floor((snapshot.usedTokens * 100) / thresholdTokens),
    usedTokens: snapshot.usedTokens,
    maxTokens,
    thresholdTokens,
    thresholdSource:
      handheld !== null
        ? "handheld"
        : auto !== null && (reported !== null || auto !== maxTokens)
          ? "auto"
          : "window",
  } as const;
}

export type CompactionProximity = ReturnType<typeof deriveCompactionProximity>;

export const compactionThresholdLabels = {
  handheld: msg("Handheld compaction"),
  auto: msg("Automatic compaction"),
  window: msg("Model window"),
};

export interface CompactionApproachMarker {
  readonly turnId: ProviderTurnId;
  readonly ordinal: number;
  readonly createdAt: string;
}

// Usage can arrive out of order. A report tied with completion describes the new context.
export function deriveCompactionApproachMarkers(
  projection: Pick<
    ThreadStructure,
    "providerTurns" | "runs" | "attempts" | "visibleTurnItems" | "providerThreads"
  >,
  policy: Policy = {},
): CompactionApproachMarker[] {
  const turns = keptProviderTurns(projection);
  const drivers = new Map(projection.providerThreads.map((thread) => [thread.id, thread.driver]));
  const runs = new Map(projection.attempts.map((attempt) => [attempt.id, attempt.runId]));
  const byTurn = new Map<ProviderTurnId, number>();
  const byRun = new Map<RunId, number>();
  const completions: number[] = [];
  for (const { item } of projection.visibleTurnItems) {
    if (item.type === "compaction" && item.status === "completed") {
      completions.push(DateTime.toEpochMillis(item.completedAt ?? item.updatedAt));
      continue;
    }
    if (item.providerTurnId) byTurn.set(item.providerTurnId, item.ordinal);
    if (item.runId) byRun.set(item.runId, item.ordinal);
  }
  completions.sort((a, b) => a - b);
  // A reseed or switch can start a new context without a compaction item. Use history
  // order for these boundaries, including intervening turns that report no usage.
  const anchored = turns
    .flatMap((turn) => {
      const runId = turn.runAttemptId && runs.get(turn.runAttemptId);
      const ordinal = byTurn.get(turn.id) ?? (runId ? byRun.get(runId) : undefined);
      return ordinal === undefined ? [] : [{ turn, ordinal }];
    })
    .sort((a, b) => a.ordinal - b.ordinal);
  let context = 0;
  const reports = anchored
    .flatMap(({ turn, ordinal }, index) => {
      if (turn.providerThreadId !== anchored[index - 1]?.turn.providerThreadId) context++;
      const usage = turn.tokenUsage;
      return usage ? [{ turn, ordinal, usage, context, at: Date.parse(usage.updatedAt) }] : [];
    })
    .sort((a, b) => a.at - b.at || a.ordinal - b.ordinal);
  const markers: CompactionApproachMarker[] = [];
  let cycle = 0;
  const marked = new Set<number>();
  for (const { turn, ordinal, usage, at, context } of reports) {
    while (cycle < completions.length && completions[cycle]! <= at) {
      cycle++;
      marked.clear();
    }
    if (marked.has(context)) continue;
    const pressure = deriveCompactionProximity(usage, {
      ...policy,
      driverKind: drivers.get(turn.providerThreadId) ?? policy.driverKind,
    });
    if (pressure.status !== "ok" || pressure.level === "neutral") continue;
    markers.push({ turnId: turn.id, ordinal, createdAt: usage.updatedAt });
    marked.add(context);
  }
  return markers.sort((a, b) => a.ordinal - b.ordinal);
}

// Collapsed work can represent several ordinals in one row.
export function compactionMarkersByRow<Row>(
  rows: readonly Row[],
  markers: readonly CompactionApproachMarker[] | undefined,
  endOrdinal: (row: Row) => number | undefined,
) {
  const anchors = new Map<number, CompactionApproachMarker>();
  if (!markers?.length) return anchors;
  let cursor = 0;
  for (const [index, row] of rows.entries()) {
    const ordinal = endOrdinal(row);
    if (ordinal === undefined) continue;
    while (cursor < markers.length && markers[cursor]!.ordinal <= ordinal) {
      anchors.set(index, markers[cursor++]!);
    }
    if (cursor === markers.length) break;
  }
  return anchors;
}

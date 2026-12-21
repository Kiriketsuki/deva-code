import { NodeId, ProviderThreadId, ProviderTurnId } from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  compactionMarkersByRow,
  deriveCompactionApproachMarkers,
  deriveCompactionProximity,
} from "./compactionProximity.ts";
import { v2MessageRow, v2Projection } from "./orchestrationV2TestFixtures.ts";

describe("deriveCompactionProximity", () => {
  it.each([
    [74, "neutral"],
    [75, "warning"],
    [89, "warning"],
    [90, "urgent"],
    [100, "urgent"],
  ] as const)("classifies %i percent as %s", (usedTokens, level) => {
    expect(
      deriveCompactionProximity({ usedTokens, maxTokens: 200, autoCompactThreshold: 100 }),
    ).toMatchObject({
      status: "ok",
      level,
      thresholdSource: "auto",
      percentOfThreshold: usedTokens,
    });
  });

  it("applies handheld policy to the effective threshold and honors a session trigger", () => {
    const usage = { usedTokens: 720, maxTokens: 1000 };
    const policy = { driverKind: "codex", enabled: true, thresholdRatio: 0.8 };
    expect(deriveCompactionProximity(usage, policy)).toMatchObject({
      thresholdSource: "handheld",
      thresholdTokens: 720,
      percentOfThreshold: 100,
    });
    expect(
      deriveCompactionProximity({ ...usage, autoCompactThreshold: 800 }, policy),
    ).toMatchObject({ thresholdTokens: 640 });
    expect(deriveCompactionProximity(usage, { ...policy, enabled: false })).toMatchObject({
      thresholdSource: "auto",
      thresholdTokens: 900,
    });
    expect(
      deriveCompactionProximity(usage, policy, {
        ...usage,
        source: "provider_turn",
        triggerThresholdTokens: 750,
        autoCompactThreshold: 900,
      }),
    ).toMatchObject({ thresholdTokens: 750 });
  });

  it("uses a reported window or a threshold alone, and never infers missing telemetry", () => {
    expect(deriveCompactionProximity({ usedTokens: 80, maxTokens: 100 })).toMatchObject({
      thresholdSource: "window",
      percentOfThreshold: 80,
    });
    expect(deriveCompactionProximity({ usedTokens: 80, autoCompactThreshold: 100 })).toMatchObject({
      thresholdSource: "auto",
      maxTokens: null,
      percentOfThreshold: 80,
    });
    for (const usage of [null, { usedTokens: 42 }, { usedTokens: 42, maxTokens: 0 }]) {
      expect(
        deriveCompactionProximity(usage, { driverKind: "antigravity", enabled: true }),
      ).toEqual({ status: "unavailable" });
    }
  });
});

const at = (n: number) => DateTime.formatIso(DateTime.makeUnsafe(1000 * n));

function usageHistory(threads: readonly string[]) {
  const providerTurns = threads.map((thread, index) => {
    const n = index + 1;
    return {
      id: ProviderTurnId.make(String(n)),
      ordinal: n,
      providerThreadId: ProviderThreadId.make(thread),
      nodeId: NodeId.make(String(n)),
      runAttemptId: null,
      nativeTurnRef: null,
      status: "completed" as const,
      startedAt: null,
      completedAt: null,
      tokenUsage: { usedTokens: n === 1 ? 74 : 90, maxTokens: 100, updatedAt: at(n) },
    };
  });
  const rows = providerTurns.map((turn) => {
    const row = v2MessageRow(turn.id, turn.ordinal);
    return { ...row, item: { ...row.item, providerTurnId: turn.id } };
  });
  return { ...v2Projection, providerTurns: providerTurns.reverse(), visibleTurnItems: rows };
}

it.each([
  ["fresh context", ["codex", "codex", "codex-reseed", "codex-reseed"], ["2", "3"]],
  ["provider switch", ["codex", "codex", "claude", "codex"], ["2", "3", "4"]],
  ["same provider thread", ["codex", "codex", "codex", "codex"], ["2"]],
] as const)("marks each context once without a compaction item: %s", (_, threads, expected) => {
  const markers = deriveCompactionApproachMarkers(usageHistory(threads));
  expect(markers.map((marker) => marker.turnId)).toEqual(expected);
});

it("starts another cycle after a provider switch with no usage report", () => {
  const history = usageHistory(["codex", "codex", "claude", "codex"]);
  const providerTurns = history.providerTurns.map(({ tokenUsage, ...turn }) =>
    turn.providerThreadId === "claude" ? turn : { ...turn, tokenUsage },
  );
  const markers = deriveCompactionApproachMarkers({ ...history, providerTurns });
  expect(markers.map((marker) => marker.turnId)).toEqual(["2", "4"]);
});

it("anchors the first warning in each cycle, even with out-of-order reports and failed compaction", () => {
  const history = usageHistory(["thread", "thread", "thread", "thread", "thread", "thread"]);
  const rows = history.visibleTurnItems;
  const row = v2MessageRow("compact", 4);
  if (row.item.type !== "user_message") throw new Error("Expected message fixture");
  const compaction = {
    ...row,
    item: {
      ...row.item,
      type: "compaction" as const,
      driver: null,
      status: "completed" as const,
      completedAt: DateTime.makeUnsafe(at(5)),
    },
  };
  const projection = {
    ...history,
    visibleTurnItems: [...rows.slice(0, 3), compaction, ...rows.slice(4)],
  };
  const markers = deriveCompactionApproachMarkers(projection);
  expect(markers.map((marker) => marker.turnId)).toEqual(["2", "5"]);
  expect([...compactionMarkersByRow([1, 3, 4, 5, 6], markers, (n) => n).keys()]).toEqual([1, 3]);
  expect(
    deriveCompactionApproachMarkers({
      ...projection,
      visibleTurnItems: [
        ...rows,
        { ...compaction, item: { ...compaction.item, status: "failed" } },
      ],
    }),
  ).toEqual(markers.slice(0, 1));
});

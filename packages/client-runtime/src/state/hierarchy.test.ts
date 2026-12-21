import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";
import { broadcastPreviewMessage, broadcastPreviewState, broadcastTotals } from "./hierarchy.ts";

it("only allows a nonblank message for a current preview with recipients", () => {
  expect(mSource(broadcastPreviewMessage(2, 3))).toBe(
    "Will deliver to 2 active threads; 3 skipped",
  );
  const preview = {
    recipientCount: 2,
    skippedTotal: 3,
    skippedCounts: { idle: 3 },
    recipients: [],
    skipped: [],
  };
  expect(broadcastPreviewState("  ", preview, false).canSend).toBe(false);
  expect(broadcastPreviewState("go", null, false).canSend).toBe(false);
  expect(broadcastPreviewState("go", { ...preview, recipientCount: 0 }, false).canSend).toBe(false);
  expect(broadcastPreviewState("go", preview, true).canSend).toBe(false);
  expect(broadcastPreviewState("go", preview, false)).toEqual({
    count: 2,
    skipped: 3,
    canSend: true,
  });
});

it("counts all successful deliveries separately from skipped and failed recipients on replay", () => {
  expect(
    broadcastTotals({
      broadcastId: "retry",
      replayed: true,
      skippedTotal: 4,
      skippedCounts: { idle: 4 },
      outcomes: [],
      counts: { queued: 2, started: 3, steered: 1, skipped: 4, failed: 1 },
    }),
  ).toEqual({ delivered: 6, skipped: 4, failed: 1 });
});

it("allows a frozen send to retry after the refreshed preview becomes empty", () => {
  const empty = {
    recipientCount: 0,
    skippedTotal: 400,
    skippedCounts: { archived: 400 },
    recipients: [],
    skipped: [],
  };
  expect(broadcastPreviewState("go", empty, false, true)).toEqual({
    count: 0,
    skipped: 400,
    canSend: true,
  });
  expect(broadcastPreviewState("go", empty, false).canSend).toBe(false);
  expect(broadcastPreviewState("go", empty, true, true).canSend).toBe(false);
  expect(broadcastPreviewState("go", null, false, true).canSend).toBe(true);
});

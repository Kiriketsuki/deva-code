import { ThreadId, type AwayAlertItem, type AwayDigest } from "@deva/contracts";
import { expect, it } from "vite-plus/test";
import {
  awayAlertText,
  awayDigestCount,
  isAwayDigestEmpty,
  mostUrgentAwayAlert,
} from "./awayNotifications.ts";

const threadId = ThreadId.make("build");
const createdAt = "2026-12-18T10:00:00.000Z";

it("leads with the first urgent alert and uses client titles with server content", () => {
  const failure: AwayAlertItem = {
    kind: "failure",
    threadId,
    title: "Run failed",
    body: "Build",
    urgency: "high",
    deepLink: { threadId },
    createdAt,
  };
  const escalation: AwayAlertItem = {
    ...failure,
    kind: "sirke-escalation",
    urgency: "urgent",
    body: "Review the plan",
  };
  const first = mostUrgentAwayAlert([failure, escalation, { ...failure, urgency: "urgent" }]);
  expect(first).toBe(escalation);
  expect(
    awayAlertText(first!, {
      "needs-you": "Question",
      "sirke-escalation": "Escalation",
      failure: "Failure",
    }),
  ).toEqual({ title: "Escalation", body: "Review the plan" });
  expect(mostUrgentAwayAlert([])).toBeUndefined();
});

it("counts omitted items once across groups and skips empty digests", () => {
  const empty: AwayDigest = {
    digestId: "digest",
    windowStart: createdAt,
    windowEnd: createdAt,
    groups: [],
    truncated: { needsYou: 0, decisions: 0, blockedOrFailed: 0, readyForReview: 0 },
  };
  expect(isAwayDigestEmpty(null)).toBe(true);
  expect(isAwayDigestEmpty(empty)).toBe(true);
  const digest: AwayDigest = {
    ...empty,
    groups: ["a", "b"].map((key) => ({
      key,
      name: key,
      needsYou: [],
      decisions: [],
      readyForReview: [],
      blockedOrFailed: [{ threadId, title: "Build", reason: "failed", updatedAt: createdAt }],
    })),
    truncated: { ...empty.truncated, needsYou: 2, decisions: 1 },
  };
  expect(isAwayDigestEmpty(digest)).toBe(false);
  expect(awayDigestCount(digest)).toBe(5);
});

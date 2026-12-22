import { EnvironmentId, ThreadId, type CoordinatorWaitItem } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  disconnectedQueueLabels,
  emptyQueueState,
  openThreadWaitCount,
  settleDraft,
  type DecisionDrafts,
  type QueueEnvironment,
} from "./queuesScreen.logic";

const A = EnvironmentId.make("env-a");
const B = EnvironmentId.make("env-b");
const NONE = new Set<EnvironmentId>();

const environment = (
  environmentId: EnvironmentId,
  connectionState: QueueEnvironment["connectionState"],
  isEnabled = true,
): QueueEnvironment => ({
  environmentId,
  environmentLabel: `Label ${environmentId}`,
  connectionState,
  isEnabled,
});

describe("emptyQueueState", () => {
  it("loads until every responding environment has answered", () => {
    const environments = [environment(A, "connected"), environment(B, "connecting")];
    expect(emptyQueueState(environments, NONE, NONE)).toBe("loading");
    expect(emptyQueueState(environments, new Set([A]), NONE)).toBe("loading");
    expect(emptyQueueState(environments, new Set([A, B]), NONE)).toBe("clear");
  });

  it("is offline only when no environment has items to show", () => {
    const environments = [environment(A, "offline"), environment(B, "error")];
    expect(emptyQueueState(environments, NONE, NONE)).toBe("offline");
    expect(emptyQueueState(environments, new Set([A]), NONE)).toBe("clear");
    expect(emptyQueueState([], NONE, NONE)).toBe("offline");
  });

  it("does not load without end for an environment that keeps reconnecting", () => {
    const unreachable = environment(B, "reconnecting");
    expect(emptyQueueState([unreachable], NONE, NONE)).toBe("offline");
    const environments = [environment(A, "connected"), unreachable];
    expect(emptyQueueState(environments, NONE, NONE)).toBe("loading");
    expect(emptyQueueState(environments, new Set([A]), NONE)).toBe("clear");
    expect(disconnectedQueueLabels(environments)).toEqual(["Label env-b"]);
  });

  it("reports a failed read instead of an endless load", () => {
    expect(emptyQueueState([environment(A, "connected")], NONE, new Set([A]))).toBe("failed");
    // A host that then disconnects is offline. Its old failure says nothing.
    expect(emptyQueueState([environment(A, "reconnecting")], NONE, new Set([A]))).toBe("offline");
  });

  it("ignores a disabled environment", () => {
    const environments = [environment(A, "connected"), environment(B, "connected", false)];
    expect(emptyQueueState(environments, new Set([A]), NONE)).toBe("clear");
    expect(disconnectedQueueLabels([environment(B, "offline", false)])).toEqual([]);
  });
});

it("settles only the draft that the override sent", () => {
  const sent = { id: 1, choice: "Postgres", note: "", version: 3 };
  const drafts = (id: number): DecisionDrafts =>
    new Map([["key", { environmentId: A, draft: { ...sent, id, applying: true } }]]);
  expect(settleDraft(drafts(1), "key", sent, true).size).toBe(0);
  expect(settleDraft(drafts(1), "key", sent, false).get("key")?.draft).toEqual(sent);
  // The same text in a fresh draft is still another draft.
  const fresh = drafts(2);
  expect(settleDraft(fresh, "key", sent, true)).toBe(fresh);
  expect(settleDraft(fresh, "key", sent, false)).toBe(fresh);
  expect(settleDraft(new Map(), "key", sent, false).size).toBe(0);
});

it("names each enabled environment that is not connected", () => {
  expect(disconnectedQueueLabels([environment(A, "connected"), environment(B, "offline")])).toEqual(
    ["Label env-b"],
  );
});

it("counts only the open waits of the thread", () => {
  const thread = ThreadId.make("thread");
  const wait = (threadId: ThreadId, status: CoordinatorWaitItem["status"]) =>
    ({ threadId, status }) as CoordinatorWaitItem;
  const waits = [
    wait(thread, "open"),
    wait(thread, "resolved"),
    wait(ThreadId.make("other"), "open"),
  ];
  expect(openThreadWaitCount({ waits }, thread)).toBe(1);
  expect(openThreadWaitCount(null, thread)).toBe(0);
});

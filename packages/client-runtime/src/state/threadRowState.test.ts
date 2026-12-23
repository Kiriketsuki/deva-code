import { describe, expect, it } from "vite-plus/test";

import {
  resolveThreadRowActivity,
  resolveThreadRowState,
  type ThreadRowState,
  type ThreadRowStateInput,
} from "./threadRowState.ts";

const quiet: ThreadRowStateInput = {
  status: "ready",
  openQuestionCount: 0,
  pendingSync: false,
  snoozed: false,
  unread: false,
  woke: false,
};

describe("resolveThreadRowState", () => {
  it.each<[string, Partial<ThreadRowStateInput>, ThreadRowState | null]>([
    ["an approval", { status: "approval" }, { kind: "needs-you", reason: "approval" }],
    ["a question", { status: "input" }, { kind: "needs-you", reason: "input" }],
    ["an action", { status: "action" }, { kind: "needs-you", reason: "action" }],
    ["an open queue question", { openQuestionCount: 2 }, { kind: "needs-you", reason: "queue" }],
    ["a message that waits to send", { pendingSync: true }, { kind: "pending" }],
    ["a failure", { status: "failed" }, { kind: "failed" }],
    ["a usage limit", { status: "limited" }, { kind: "limited" }],
    ["a lost machine", { status: "offline" }, { kind: "connection", status: "offline" }],
    ["a first connection", { status: "connecting" }, { kind: "connection", status: "connecting" }],
    ["a retry", { status: "reconnecting" }, { kind: "connection", status: "reconnecting" }],
    ["its own work", { status: "working" }, { kind: "working", status: "working" }],
    ["workspace setup", { status: "preparing" }, { kind: "working", status: "preparing" }],
    ["a snooze", { snoozed: true }, { kind: "snoozed" }],
    ["a new result", { unread: true }, { kind: "done" }],
    ["the end of a snooze", { woke: true }, { kind: "woke" }],
    ["a wait", { status: "waiting" }, null],
    ["nothing", {}, null],
  ])("shows one status for %s", (_, input, expected) => {
    expect(resolveThreadRowState({ ...quiet, ...input })).toEqual(expected);
  });

  it("takes the first status that applies when all of them do", () => {
    // Each step removes the winner, so the list below is the full order.
    const steps: ReadonlyArray<Partial<ThreadRowStateInput>> = [
      { status: "approval" },
      { status: "working" },
      { openQuestionCount: 0 },
      { pendingSync: false },
      { status: "ready" },
      { snoozed: false },
      { unread: false },
      { woke: false },
    ];
    let input: ThreadRowStateInput = {
      status: "approval",
      openQuestionCount: 1,
      pendingSync: true,
      snoozed: true,
      unread: true,
      woke: true,
    };
    const order = steps.map((step) => {
      input = { ...input, ...step };
      const state = resolveThreadRowState(input);
      return state?.kind === "needs-you" ? state.reason : (state?.kind ?? null);
    });
    expect(order).toEqual([
      "approval",
      "queue",
      "pending",
      "working",
      "snoozed",
      "done",
      "woke",
      null,
    ]);
  });

  it("does not call a failed or limited thread done", () => {
    for (const status of ["failed", "limited"] as const) {
      expect(resolveThreadRowState({ ...quiet, status, unread: true, woke: true })).toEqual({
        kind: status,
      });
    }
  });
});

describe("resolveThreadRowActivity", () => {
  const children = { attentionChildCount: 0, runningChildCount: 0 };

  it("keeps the children of a parent on line two, with or without its own work", () => {
    const coordination = {
      ...children,
      status: "waiting_on_children" as const,
      runningChildCount: 3,
    };
    expect(resolveThreadRowActivity(coordination, "waiting")).toEqual({
      kind: "children-at-work",
      count: 3,
    });
    expect(resolveThreadRowActivity({ ...coordination, status: "working" }, "working")).toEqual({
      kind: "children-at-work",
      count: 3,
    });
  });

  it("puts a child that needs the user before the children at work", () => {
    expect(
      resolveThreadRowActivity(
        { status: "child_needs_attention", attentionChildCount: 1, runningChildCount: 4 },
        "ready",
      ),
    ).toEqual({ kind: "children-need-you", count: 1 });
  });

  it("names a wait that no child explains", () => {
    expect(resolveThreadRowActivity({ ...children, status: "waiting_on_pr" }, "ready")).toEqual({
      kind: "waiting-on-pr",
    });
    expect(
      resolveThreadRowActivity({ ...children, status: "waiting_on_children" }, "waiting"),
    ).toEqual({ kind: "waiting" });
    expect(resolveThreadRowActivity(undefined, "waiting")).toEqual({ kind: "waiting" });
  });

  it("says nothing for a quiet or settled thread", () => {
    expect(resolveThreadRowActivity(undefined, "ready")).toBeNull();
    expect(resolveThreadRowActivity({ ...children, status: "idle" }, "ready")).toBeNull();
    expect(resolveThreadRowActivity({ ...children, status: "settled" }, "ready")).toBeNull();
  });
});

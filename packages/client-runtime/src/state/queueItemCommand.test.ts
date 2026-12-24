import { describe, expect, it } from "@effect/vitest";
import {
  CoordinatorNeedsYouId,
  type CoordinatorNeedsYouItem,
  type CoordinatorQueueSnapshot,
} from "@deva/contracts";

import {
  queueCommandSlowDelay,
  queueItemCommandView,
  queueItemOutcome,
  queueItemOutcomeLine,
  type QueueItemAttempt,
  type QueueItemCommand,
} from "./queueItemCommand.ts";

const A = CoordinatorNeedsYouId.make("a");
const B = CoordinatorNeedsYouId.make("b");
const answer = (option: string) => [{ questionId: "q", optionIds: [option] }];
const send = (option: string, ...ids: CoordinatorNeedsYouId[]): QueueItemAttempt => ({
  action: "send",
  items: ids.map((id) => ({ id, expectedRevision: 1, answers: answer(option) })),
});
const item = (id: CoordinatorNeedsYouId, patch: Partial<CoordinatorNeedsYouItem> = {}) =>
  ({ id, status: "open", steerStatus: "none", ...patch }) as CoordinatorNeedsYouItem;
const answered = (id: CoordinatorNeedsYouId, option: string) =>
  item(id, { status: "resolved", steerStatus: "sent", answers: answer(option) });
const items = (...needsYou: CoordinatorNeedsYouItem[]) =>
  ({ needsYou, decisions: [], waits: [] }) as Pick<
    CoordinatorQueueSnapshot,
    "needsYou" | "decisions" | "waits"
  >;
const command = (
  phase: QueueItemCommand["phase"],
  attempt: QueueItemAttempt = send("red", A),
): QueueItemCommand => ({ phase, startedAt: 0, attempts: [attempt] });

describe("queueItemCommandView", () => {
  it("explains a running command only after the slow delay", () => {
    expect(queueItemCommandView(command("running"), { connected: true, slow: false })).toEqual({
      action: "send",
      busy: true,
      locked: true,
      line: null,
    });
    const slow = queueItemCommandView(command("running"), { connected: true, slow: true });
    expect(slow.line).toContain("not lost");
  });

  it("never claims a result while the reply is unknown", () => {
    for (const phase of ["running", "checking", "unconfirmed"] as const) {
      for (const connected of [true, false]) {
        const { line } = queueItemCommandView(command(phase), { connected, slow: true });
        expect(line).not.toMatch(/^(Answers )?saved/i);
      }
    }
  });

  it("gives the controls back only when a new tap is safe", () => {
    const view = (phase: QueueItemCommand["phase"], connected = true) =>
      queueItemCommandView(command(phase), { connected, slow: false });
    expect(view("checking")).toMatchObject({ busy: true, locked: true });
    expect(view("checking", false)).toMatchObject({ busy: false, locked: true });
    expect(view("checking", false).line).toContain("Connection lost");
    expect(view("unconfirmed")).toMatchObject({ busy: false, locked: false });
    expect(view("unconfirmed").line).toContain("Not saved yet");
  });
});

it("counts the slow delay from the tap, also after a clock change", () => {
  expect(queueCommandSlowDelay(1_000, 1_000)).toBe(5_000);
  expect(queueCommandSlowDelay(1_000, 4_000)).toBe(2_000);
  expect(queueCommandSlowDelay(1_000, 45_000)).toBe(0);
  expect(queueCommandSlowDelay(9_000, 1_000)).toBe(5_000);
});

describe("queueItemOutcome", () => {
  it("takes an open item as no proof", () => {
    expect(queueItemOutcome([send("red", A)], items(item(A)))).toEqual({ kind: "open" });
  });

  it("says saved only for the answers that were sent", () => {
    const saved = answered(A, "red");
    expect(queueItemOutcome([send("red", A)], items(saved))).toEqual({
      kind: "saved",
      status: "sent",
      item: saved,
    });
    expect(queueItemOutcome([send("red", A)], items(answered(A, "blue")))).toEqual({
      kind: "replaced",
    });
    expect(queueItemOutcome([send("red", A)], items(item(A, { status: "dismissed" })))).toEqual({
      kind: "replaced",
    });
    expect(queueItemOutcome([send("red", A)], items())).toEqual({ kind: "replaced" });
  });

  it("compares choices without their order and text without its edges", () => {
    const attempt: QueueItemAttempt = {
      action: "send",
      items: [
        {
          id: A,
          expectedRevision: 1,
          answers: [{ questionId: "q", optionIds: ["x", "y"], customText: " note " }],
        },
      ],
    };
    const saved = item(A, {
      status: "resolved",
      answers: [{ questionId: "q", optionIds: ["y", "x"], customText: "note" }],
    });
    expect(queueItemOutcome([attempt], items(saved)).kind).toBe("saved");
  });

  it("reads a batch as one", () => {
    const batch = send("red", A, B);
    expect(queueItemOutcome([batch], items(answered(A, "red"), answered(B, "red"))).kind).toBe(
      "saved",
    );
    expect(queueItemOutcome([batch], items(item(A), item(B))).kind).toBe("open");
    expect(queueItemOutcome([batch], items(answered(A, "blue"), item(B))).kind).toBe("replaced");
    expect(queueItemOutcome([send("red", A), batch], items(answered(A, "red"), item(B))).kind).toBe(
      "partial",
    );
  });

  it("names the earlier tap when that one won", () => {
    const attempts = [send("red", A), send("blue", A)] as const;
    expect(queueItemOutcome(attempts, items(answered(A, "red"))).kind).toBe("earlier");
    expect(queueItemOutcome(attempts, items(answered(A, "blue"))).kind).toBe("saved");
    expect(queueItemOutcome(attempts, items(answered(A, "green"))).kind).toBe("replaced");
    expect(queueItemOutcomeLine("earlier", "send")).toContain("before");
  });

  it("reads a dismiss and a delivery retry", () => {
    const dismiss: QueueItemAttempt = { action: "dismiss", id: A };
    expect(queueItemOutcome([dismiss], items(item(A))).kind).toBe("open");
    expect(queueItemOutcome([dismiss], items(item(A, { status: "dismissed" }))).kind).toBe("saved");
    expect(queueItemOutcome([dismiss], items(answered(A, "red"))).kind).toBe("replaced");
    const retry: QueueItemAttempt = {
      action: "retry",
      target: { targetKind: "needs_you", id: A },
    };
    const delivery = (steerStatus: CoordinatorNeedsYouItem["steerStatus"]) =>
      queueItemOutcome([retry], items({ ...answered(A, "red"), steerStatus }));
    expect(delivery("failed").kind).toBe("open");
    expect(delivery("sent")).toMatchObject({ kind: "saved", status: "sent" });
    expect(delivery("pending")).toMatchObject({ kind: "saved", status: "pending" });
  });
});

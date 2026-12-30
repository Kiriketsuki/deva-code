import { describe, expect, it } from "vite-plus/test";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@deva/contracts";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import {
  appendAcceptedThreadMessages,
  appendPendingThreadMessages,
  compactionApproachRowIds,
  createThreadFeedGrouping,
  selectPendingAcknowledgedMessages,
} from "./pending-thread-feed";

const pending = (id: string): QueuedThreadMessage => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make(id),
  commandId: CommandId.make(id),
  text: id,
  attachments: [],
  createdAt: "2026-09-06T10:00:00.000Z",
});

it("places one approach divider after the first matching feed row of each cycle", () => {
  const createdAt = "2026-09-06T10:00:00.000Z";
  const fold = (ordinal: number) => ({
    type: "run-fold" as const,
    id: `fold-${ordinal}`,
    runId: RunId.make(String(ordinal)),
    createdAt,
    historyEndOrdinal: ordinal,
    label: "Work",
    expanded: false,
  });
  const rows = createThreadFeedGrouping()(
    [
      fold(1),
      { type: "pending-fold", id: "pending", messageId: "pending", createdAt },
      fold(4),
      fold(5),
      fold(8),
      fold(9),
    ],
    {},
  );
  const markers = [2, 8].map((ordinal) => ({
    turnId: ProviderTurnId.make(String(ordinal)),
    ordinal,
    createdAt,
  }));
  expect([...compactionApproachRowIds(rows, markers)]).toEqual(["fold-4", "fold-8"]);
  expect(compactionApproachRowIds(rows, []).size).toBe(0);
});

describe("pending timeline messages", () => {
  it("keeps unchanged row identities while text streams and updates adjacent grouping", () => {
    const group = createThreadFeedGrouping();
    const [first, second, third] = appendPendingThreadMessages(
      [],
      [],
      [pending("first"), pending("second"), pending("third")],
    );
    if (first?.type !== "message" || second?.type !== "message" || third?.type !== "message") {
      throw new Error("Expected message rows");
    }
    const reply = {
      ...third,
      id: "reply",
      message: { ...third.message, role: "assistant" as const, text: "start" },
    };
    const initial = group([first, second, reply], {});
    const streamed = group(
      [first, second, { ...reply, message: { ...reply.message, text: "streamed" } }],
      {},
    );
    expect(streamed[0]).toBe(initial[0]);
    expect(streamed[1]).toBe(initial[1]);
    expect(streamed[2]).not.toBe(initial[2]);
    const appended = group([first, second, third, reply], {});
    expect(appended[0]).toBe(initial[0]);
    expect(appended[1]).not.toBe(initial[1]);
    expect(appended[1]?.userMessageGrouping.groupedWithNext).toBe(true);
    expect(appended[2]?.userMessageGrouping.groupedWithPrevious).toBe(true);
    const removed = group([first, second, reply], {});
    expect(removed[1]?.userMessageGrouping.groupedWithNext).toBe(false);
    const steer = {
      ...second,
      message: { ...second.message, inputIntent: "promoted_queued_to_steer" as const },
    };
    const singleSteer = group([first, steer], {});
    const steers = group(
      [{ ...first, message: { ...first.message, inputIntent: "steer" } }, steer],
      {},
    );
    expect(steers[1]?.userMessageGrouping.continuesSteer).toBe(true);
    expect(singleSteer[1]?.userMessageGrouping.continuesSteer).toBe(false);
    expect(steers[1]).not.toBe(singleSteer[1]);
  });

  it("marks the synthetic creation prompt pending without duplicating it", () => {
    const queued = {
      ...pending("creation"),
      creation: {
        projectId: ProjectId.make("project"),
        workspaceMode: "local" as const,
        branch: "main",
        worktreePath: null,
      },
    };
    const prompt = appendPendingThreadMessages([], [], [queued])[0]!;
    const synthetic = { ...prompt, pendingMessage: undefined };
    const result = appendPendingThreadMessages([synthetic], [synthetic], [queued]);
    expect(result).toHaveLength(1);
    expect(result[0]?.pendingMessage).toEqual(queued);
    expect(result[0]?.acknowledged).toBe(false);

    // An audio-only prompt has no text to anchor before the server lists its recording.
    const accepted = appendAcceptedThreadMessages([], [queued], queued);
    expect(accepted.map((entry) => entry.id)).toEqual([queued.messageId]);
    expect(accepted[0]?.pendingMessage).toBe(queued);
    expect(accepted[0]?.acknowledged).toBe(true);
  });

  it("shows one photo while the server copy and the creation prompt overlap", () => {
    const photo = {
      type: "image" as const,
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 3,
    };
    const uri = "data:image/png;base64,YWJj";
    const queued = {
      ...pending("photo"),
      attachments: [{ ...photo, id: "draft", dataUrl: uri, previewUri: uri }],
      creation: {
        projectId: ProjectId.make("project"),
        workspaceMode: "local" as const,
        branch: "main",
        worktreePath: null,
      },
    };
    const first = appendAcceptedThreadMessages([], [], queued)[0];
    if (first?.type !== "message") throw new Error("Expected a photo");
    expect(first.pendingMessage?.attachments).toHaveLength(1);
    const delivered = { ...photo, id: "uploaded" };
    const [row] = appendAcceptedThreadMessages(
      [{ ...first, message: { ...first.message, attachments: [delivered] } }],
      [],
      queued,
    );
    if (row?.type !== "message") throw new Error("Expected a photo");
    expect(row.message.attachments).toEqual([delivered]);
    expect(row.pendingMessage?.attachments).toHaveLength(0);
    expect(queued.attachments).toHaveLength(1);
  });

  it("keeps pending messages after newer agent activity in queue order", () => {
    const activity = {
      type: "thinking",
      runId: null,
      id: "thinking",
      createdAt: "2026-09-06T11:00:00.000Z",
    } as const;
    const entries = appendPendingThreadMessages(
      [activity],
      [],
      [pending("first"), pending("second")],
    );
    expect(entries.map((entry) => entry.id)).toEqual(["thinking", "first", "second"]);
    expect(entries[1]?.pendingMessage?.text).toBe("first");
  });

  it("reuses the message id and suppresses the pending copy when delivery appears", () => {
    const queued = pending("sent");
    const optimistic = appendPendingThreadMessages([], [], [queued])[0]!;
    const delivered = { ...optimistic, pendingMessage: undefined };
    expect(appendPendingThreadMessages([delivered], [delivered], [queued])).toEqual([delivered]);
    expect(appendPendingThreadMessages([], [delivered], [queued])).toEqual([]);
  });

  it("stops showing an acknowledged message once the thread catches up, even when the feed hides it", () => {
    // A rolled-back or cancelled queued run keeps its message in projection.messages
    // while its user_message item leaves the visible feed.
    const echoed = pending("rolled-back");
    // A bounded projection pages an applied message out; it must not come back as pending.
    const pagedOut = { ...pending("paged-out"), sequence: 40 };
    const waiting = { ...pending("waiting"), sequence: 50 };
    const shown = selectPendingAcknowledgedMessages([echoed, pagedOut, waiting], {
      threadKey: "env:thread",
      queuedMessages: [],
      sequence: 45,
      projectedMessages: [{ id: echoed.messageId }],
    });
    expect(shown).toEqual([waiting]);
    expect(appendPendingThreadMessages([], [], shown).map((entry) => entry.id)).toEqual([
      "waiting",
    ]);
  });
});

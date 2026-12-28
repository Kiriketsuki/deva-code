import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationV2TurnItem as Item,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@deva/contracts";
import { DateTime } from "effect";
import { expect, it } from "vite-plus/test";
import {
  partitionThreadCommsTurnItems as partition,
  commsReplyText,
  threadCommsReadState,
  summarizeCommsText,
} from "./threadComms.ts";

const threadId = ThreadId.make("owner");
const child = ThreadId.make("mcp:launch:abc");
const time = DateTime.makeUnsafe("2026-12-20T01:00:00Z");
function base(id: string, run = "one") {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId: RunId.make(run),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed" as const,
    title: null,
    startedAt: time,
    completedAt: time,
    updatedAt: time,
  };
}
function rows(...items: Item[]) {
  return items.map((item, position) => ({
    item,
    position,
    sourceThreadId: threadId,
    sourceItemId: item.id,
    visibility: "local" as const,
  }));
}
function message(id: string, run = "one") {
  return {
    ...base(id, run),
    messageId: MessageId.make(id),
    type: "user_message" as const,
    text: id,
    attachments: [],
    createdBy: "agent" as const,
    creationSource: "mcp" as const,
    inputIntent: "turn_start" as const,
  };
}
const human = {
  ...message("human"),
  createdBy: "user" as const,
  creationSource: "mobile" as const,
};
const wake = { ...message("wake"), creationSource: "server" as const };
const reply = {
  ...base("reply"),
  type: "assistant_message" as const,
  messageId: MessageId.make("answer"),
  text: " Done ",
  streaming: false,
  completedAt: DateTime.add(time, { seconds: 3 }),
};
const work = { ...base("work"), type: "reasoning" as const, text: "checking", streaming: false };

it("tracks pending work and reports a failed internal turn without a silent reply", () => {
  const pending = partition(rows(wake, { ...work, status: "pending" }));
  expect(pending.counts).toMatchObject({ running: 1, silent: 0 });
  const failed = partition(
    rows(wake, work, {
      ...base("error"),
      type: "error",
      status: "failed",
      failure: { class: "provider_error", message: "Check failed", code: null, retryable: false },
    }),
  );
  expect(failed.conversationItems).toEqual([]);
  expect(failed.commsEntries[0]).toMatchObject({
    workCount: 2,
    errorText: "Check failed",
    isRunning: false,
  });
  expect(failed.counts).toMatchObject({ silent: 0, errors: 1 });
  expect(failed.commsEntries[0]?.workSteps).toMatchObject([
    { kind: "reasoning", label: "checking", detail: "checking" },
    {
      kind: "error",
      label: "Check failed",
      detail: expect.stringContaining("Check failed"),
      status: "failed",
    },
  ]);
});

it("preserves work output and delegate links in a comms run", () => {
  const items = rows(
    wake,
    { ...base("cmd"), type: "command_execution", input: "vp test", output: "passed", exitCode: 0 },
    { ...base("edit"), type: "file_change", fileName: "a.ts", diffStr: "-old\n+new" },
    {
      ...base("tool"),
      type: "dynamic_tool",
      toolName: "lookup",
      input: { id: 1 },
      output: { ok: true },
    },
    { ...work, text: "Review\n" + "a".repeat(6000) },
    { ...base("search"), type: "file_search", pattern: "token", results: [{ fileName: "a.ts" }] },
    {
      ...base("child"),
      type: "subagent",
      subagentId: NodeId.make("agent"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: child,
      title: "Verify",
      prompt: "Check tests",
      result: null,
      status: "running",
    },
  );
  const opts = { currentThreadId: threadId };
  const result = partition(items, opts);
  expect(partition(items, { ...opts })).toBe(result);
  expect(
    partition(items, { ...opts, workflowOpeningMessageId: wake.messageId }).commsEntries,
  ).toEqual([]);
  const steps = result.commsEntries[0]?.workSteps;
  expect(steps).toMatchObject([
    { kind: "command", label: "vp test", detail: "exitCode: 0\npassed", status: "completed" },
    { kind: "file", label: "a.ts", detail: "-old\n+new" },
    { kind: "tool", label: "lookup", detail: '{"id":1}\n{"ok":true}' },
    { kind: "reasoning", label: "Review", detail: expect.stringMatching(/^Review\n.*…$/) },
    { kind: "search", label: "token", detail: expect.stringContaining("a.ts") },
    { kind: "subagent", label: "Verify", childThreadId: child, status: "running" },
  ]);
  expect(steps?.[3]?.detail).toHaveLength(4000);
});

it("only treats the first loaded peer run as a brief when history is complete", () => {
  const peer = {
    ...message("peer"),
    envelope: { origin: "inter_thread", relation: "peer", senderThreadId: child } as const,
  };
  const items = rows(peer, work, reply);
  const paged = partition(items, { hasMoreHistory: true });
  expect(paged.conversationItems).toEqual([]);
  expect(paged.commsEntries).toMatchObject([
    { messageId: peer.messageId, workSteps: [{ id: work.id }], internalReplyText: "Done" },
  ]);
  expect(partition(items, { hasMoreHistory: false })).toMatchObject({
    conversationItems: items,
    commsEntries: [],
  });
  expect(partition(items, { hasMoreHistory: true })).toBe(paged);
});

it("keeps automation in conversation and routes subsequent peer turns to comms", () => {
  const peer = {
    ...message("peer", "two"),
    envelope: { origin: "inter_thread", relation: "peer", senderThreadId: child } as const,
  };
  for (const automation of [
    { ...wake, scheduledTaskId: ScheduledTaskId.make("task") },
    { ...message("legacy"), text: "[Triggered by schedule task: daily]\n\nGo" },
  ]) {
    const items = rows(automation, reply, peer);
    expect(partition(items)).toMatchObject({
      conversationItems: items.slice(0, 2),
      commsEntries: [{ messageId: peer.messageId }],
    });
  }
});

it("keeps the parent brief after lifecycle markers without treating follow-ups as assignments", () => {
  const linkedSender = {
    environmentId: EnvironmentId.make("remote"),
    threadId: child,
    title: "Build docs",
  };
  const parent = { origin: "inter_thread", relation: "parent", senderThreadId: child } as const;
  const workflow = message("opening");
  const items = rows(
    { ...message("compact"), text: "/compact" },
    { ...message("thread:import:ab:continue"), linkedSender },
    workflow,
    { ...message("brief"), envelope: parent },
    reply,
    { ...message("again"), envelope: parent },
    {
      ...message("linked"),
      envelope: { ...parent, relation: "peer", linkedSender, senderTitle: "MCP%3Aabc" },
    },
  );
  const result = partition(items, { workflowOpeningMessageId: workflow.messageId });
  expect(result.conversationItems).toEqual(items.slice(0, 5));
  expect(result.commsEntries).toMatchObject([
    { senderThreadId: child },
    { linkedSender, senderTitle: "Build docs" },
  ]);
  expect(partition(rows(message("legacy assignment"), reply)).commsEntries).toEqual([]);
  const peer = { ...message("peer"), envelope: { ...parent, relation: "peer" } as const };
  const founded = rows(peer, reply);
  expect(partition(founded)).toMatchObject({ conversationItems: founded, commsEntries: [] });
  const next = { ...peer, ...message("next", "two") };
  expect(partition(rows(peer, reply, next))).toMatchObject({
    conversationItems: founded,
    commsEntries: [{ messageId: next.messageId }],
  });
  for (const relation of ["parent", "peer", "child"] as const) {
    expect(
      partition(rows(human, { ...peer, envelope: { ...parent, relation } }, reply)),
    ).toMatchObject({
      conversationItems: rows(human),
      commsEntries: [{ messageId: peer.messageId, internalReplyText: "Done" }],
    });
  }
});

it("isolates concurrent silent work and internal replies, retaining actions and human-facing tools", () => {
  const items = rows(
    human,
    { ...wake, runId: RunId.make("two") },
    { ...work, runId: RunId.make("two") },
    reply,
    { ...reply, runId: RunId.make("two"), text: " " },
    message("peer"),
    work,
    {
      ...base("ask"),
      type: "approval_request",
      requestKind: "command",
      requestId: RuntimeRequestId.make("ask"),
    },
    {
      ...base("send"),
      type: "dynamic_tool",
      toolName: "send_to_user",
      input: {},
      output: { sentMessage: "Please check" },
    },
    { ...reply, text: "", status: "cancelled" },
    {
      ...reply,
      id: TurnItemId.make("commentary"),
      messageId: MessageId.make("commentary"),
      text: " Checking ",
    },
    reply,
  );
  const result = partition(items);
  expect(result.conversationItems.map((row) => row.position)).toEqual([0, 3, 7, 8]);
  expect(result.counts).toEqual({
    total: 2,
    peer: 1,
    system: 1,
    internalReplies: 1,
    silent: 1,
    running: 0,
    errors: 0,
  });
  expect(result.commsEntries).toMatchObject([
    { workCount: 1, internalReplyText: null },
    {
      workCount: 1,
      durationMs: 3000,
      internalReplyText: "Checking\n\nDone",
      internalReplyItemId: reply.id,
      internalReplyStreaming: false,
    },
  ]);
});

it("keeps the current human run for peer steers and switches lanes at a human steer", () => {
  const items = rows(
    human,
    { ...message("steer"), inputIntent: "steer" },
    { ...wake, inputIntent: "promoted_queued_to_steer" },
    reply,
    message("new turn"),
    work,
    { ...human, inputIntent: "steer" },
    reply,
  );
  const result = partition(items);
  expect(result.conversationItems.map((row) => row.position)).toEqual([0, 3, 6, 7]);
  expect(result.commsEntries.map((entry) => entry.isSteer)).toEqual([true, true, false]);
});

it("shows the card answer of an automated client without its ID", () => {
  const text =
    "Answer submitted by an automated client.\nAnswers to open questions:\n[needs-you:1 r1] Color\n- Answer: Blue";
  const answer = {
    ...message("coord:needs-you:needs-you:1"),
    createdBy: "system" as const,
    creationSource: "server" as const,
    text,
  };
  const [entry] = partition(rows(answer)).commsEntries;
  expect(entry!.text).toBe(text.replace("[needs-you:1 r1] ", ""));
});

it("links batch sources once and excludes the owner, PR URLs and run statuses", () => {
  const text =
    "3 orchestration bus events arrived:\n- Build settled (mcp:launch:abc) at 2026-12-20T10:00:00.000Z. [thread.settled]\n- Thread other run r ended (completed).\n- Thread other opened pull request #3 (https://example.com).";
  const result = partition(
    rows(
      {
        ...wake,
        text,
        envelope: { origin: "system_event", eventType: "event_bus.batch", sourceId: threadId },
      },
      { ...reply, streaming: true, text: "", status: "running" },
    ),
    { currentThreadId: threadId },
  );
  expect(result.commsEntries[0]).toMatchObject({
    senderThreadId: child,
    mentionedThreadIds: ["other"],
    internalReplyStreaming: true,
    internalReplyItemId: reply.id,
    isRunning: true,
  });
  expect(result.counts.running).toBe(1);
  expect(
    summarizeCommsText(
      "Build settled (mcp:launch:abc) at 2026-12-20T10:00:00.000Z. [thread.settled]",
    ),
  ).toBe("Build settled");
});

it("keeps completed commentary when live text replaces the streaming snapshot", () => {
  const result = partition(
    rows(wake, reply, {
      ...reply,
      id: TurnItemId.make("final"),
      messageId: MessageId.make("final"),
      streaming: true,
      status: "running",
      text: "Fin",
    }),
  );
  const [entry] = result.commsEntries;
  if (!entry) throw new Error("Missing comms entry");
  expect(entry.internalReplyPrefixText).toBe("Done");
  expect(commsReplyText(entry, undefined)).toBe("Done\n\nFin");
  expect(commsReplyText(entry, "Final")).toBe("Done\n\nFinal");
});

it("seeds seen messages only at hydration and remembers read cursors across switches", () => {
  const first = MessageId.make("first");
  const latest = MessageId.make("latest");
  const loading = threadCommsReadState("a:thread", false, null);
  const stop = loading.subscribe(() => {});
  expect(loading.getSnapshot()).toBeUndefined();
  stop();
  const history = threadCommsReadState("a:thread", true, first);
  history.subscribe(() => {})();
  expect(history.getSnapshot()).toBe(first);
  const empty = threadCommsReadState("b:thread", true, null);
  empty.subscribe(() => {})();
  const live = threadCommsReadState("b:thread", true, latest);
  let updates = 0;
  const unsubscribe = live.subscribe(() => {
    updates++;
  });
  expect(live.getSnapshot()).toBeNull();
  live.markSeen();
  unsubscribe();
  expect(updates).toBe(1);
  expect(threadCommsReadState("a:thread", true, latest).getSnapshot()).toBe(first);
  expect(threadCommsReadState("b:thread", true, latest).getSnapshot()).toBe(latest);
});

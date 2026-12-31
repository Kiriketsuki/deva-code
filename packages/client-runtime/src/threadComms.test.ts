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
import { formatThreadLink } from "@deva/shared/threadLinks";
import { DateTime } from "effect";
import { expect, it } from "vite-plus/test";
import {
  partitionThreadCommsTurnItems as partition,
  commsReplyText,
  parseCommsBodySections,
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

it("formats a single child-result link without raw URLs or duplicate buttons", () => {
  const title = "[PR #42] Fix · a_b";
  const link = formatThreadLink(
    { environmentId: EnvironmentId.make("env-1"), threadId: child },
    title,
  );
  const text = `${link} completed.\n\nFixed thread safety in the parser.\n- **Done** with \`vp test\``;
  const [entry] = partition(
    rows({
      ...wake,
      text,
      envelope: {
        origin: "system_event",
        eventType: "thread.run_completed",
        sourceId: child,
        summary: `${title} completed.`,
      },
    }),
    { currentThreadId: threadId },
  ).commsEntries;
  expect(entry).toMatchObject({
    summary: "[PR #42] Fix · a_b completed.",
    summaryNeedsTitle: false,
    hasChildResults: true,
    isBatchEvent: false,
    senderThreadId: child,
    senderTitle: "[PR #42] Fix · a_b",
    senderLinkedInText: true,
    mentionedThreadIds: [],
  });
  expect(entry!.summary).not.toContain("deva-thread://");
  expect(summarizeCommsText(`<deva-thread://v2/env-1/${child}> is now idle.`)).toBe("is now idle.");
  const explicitAddressLabel = `[deva-thread://v2/env-1/${child}](deva-thread://v2/env-1/${child}) completed.`;
  const [unlabeled] = partition(
    rows({
      ...wake,
      text: explicitAddressLabel,
      envelope: {
        origin: "system_event",
        eventType: "thread.run_completed",
        sourceId: child,
      },
    }),
    { currentThreadId: threadId },
  ).commsEntries;
  expect(unlabeled).toMatchObject({
    summary: "completed.",
    summaryNeedsTitle: true,
    senderTitle: null,
    senderThreadId: child,
    senderLinkedInText: true,
  });
});

it("summarizes a ten-child result batch with no duplicate buttons or scraped prose IDs", () => {
  const env = EnvironmentId.make("env-1");
  const text = Array.from({ length: 10 }, (_, index) => {
    const id = ThreadId.make(`mcp:launch:child-${index + 1}`);
    const label = `[Build #${index + 1}] Worker · v${index + 1}`;
    const link = formatThreadLink({ environmentId: env, threadId: id }, label);
    return `${link} completed.\n\n> Thread pool check passed for item ${index + 1}.\n> - **All green**`;
  }).join("\n\n");
  const [entry] = partition(
    rows({
      ...wake,
      text,
      envelope: {
        origin: "system_event",
        eventType: "event_bus.batch",
        sourceId: threadId,
        summary: "10 coalesced orchestration events",
      },
    }),
    { currentThreadId: threadId },
  ).commsEntries;
  expect(entry).toMatchObject({
    hasChildResults: true,
    isBatchEvent: true,
    senderThreadId: null,
    senderTitle: null,
    senderLinkedInText: false,
    mentionedThreadIds: [],
  });
  expect(entry!.summary).toContain("[Build #1] Worker · v1 completed.");
  expect(entry!.summary).toContain("[Build #2] Worker · v2 completed.");
  expect(entry!.summary).not.toContain("deva-thread://");
  const sections = parseCommsBodySections(text, true);
  expect(sections).toHaveLength(10);
  expect(sections[0]).toMatchObject({
    kind: "child_result",
    title: "[Build #1] Worker · v1",
    status: "completed.",
  });
  expect(sections[9]).toMatchObject({
    kind: "child_result",
    title: "[Build #10] Worker · v10",
    status: "completed.",
  });
});

it("splits child heading from an oversized or pipe-heavy answer and keeps code fences intact", () => {
  const env = EnvironmentId.make("env-1");
  const heading = `${formatThreadLink({ environmentId: env, threadId: child }, "[PR #42] Fix · a_b")} completed.`;
  const pipes = `${heading}\n\n${"|".repeat(520)}`;
  const [pipeSection] = parseCommsBodySections(pipes, false);
  expect(pipeSection).toMatchObject({
    kind: "child_result",
    heading,
    reasons: null,
    answer: "|".repeat(520),
    title: "[PR #42] Fix · a_b",
  });

  const bigBatch = Array.from({ length: 10 }, (_, index) => {
    const id = ThreadId.make(`mcp:launch:big-${index + 1}`);
    const link = formatThreadLink({ environmentId: env, threadId: id }, `Worker ${index + 1}`);
    return `${link} completed.\n\n> ${"Line of **formatted** output with `code`.\n> ".repeat(35)}`;
  }).join("\n\n");
  expect(bigBatch.length).toBeGreaterThan(10_000);
  const sections = parseCommsBodySections(bigBatch, true);
  expect(sections).toHaveLength(10);
  for (const section of sections) {
    expect(section.kind).toBe("child_result");
    if (section.kind === "child_result") {
      expect(section.heading.length).toBeLessThan(120);
      expect((section.answer ?? "").length).toBeLessThan(2500);
    }
  }

  const fenced = [
    `${formatThreadLink({ environmentId: env, threadId: child }, "Build")} completed.`,
    "",
    "```md",
    "",
    "[Example](deva-thread://v2/env-1/other) completed.",
    "```",
  ].join("\n");
  const fencedSections = parseCommsBodySections(fenced, false);
  expect(fencedSections).toHaveLength(1);
  expect(fencedSections[0]).toMatchObject({
    kind: "child_result",
    answer: "```md\n\n[Example](deva-thread://v2/env-1/other) completed.\n```",
  });
});

it("keeps legacy events unchanged even when their text contains a thread link", () => {
  const env = EnvironmentId.make("env-1");
  const childA = ThreadId.make("mcp:launch:child-a");
  const childB = ThreadId.make("mcp:launch:child-b");
  const linkB = formatThreadLink({ environmentId: env, threadId: childB }, "Other child");
  const text = `Thread ${childA} run r1 failed: blocked by ${linkB}. [thread.failed]`;
  const [entry] = partition(
    rows({
      ...wake,
      text,
      envelope: { origin: "system_event", eventType: "thread.failed", sourceId: childA },
    }),
    { currentThreadId: threadId },
  ).commsEntries;
  expect(entry).toMatchObject({
    hasChildResults: false,
    senderThreadId: childA,
    senderLinkedInText: false,
    mentionedThreadIds: [],
  });
});

it("splits mixed batches symmetrically in either order and keeps legacy buttons only for unlinked threads", () => {
  const env = EnvironmentId.make("env-1");
  const linked = ThreadId.make("mcp:launch:linked");
  const legacy = ThreadId.make("mcp:launch:legacy");
  const legacyLine = `Build settled (${legacy}) at 2026-12-20T10:00:00.000Z. [thread.settled]`;
  const childBlock = `${formatThreadLink({ environmentId: env, threadId: linked }, "Test: Core")} completed.\n\n> All checks passed.`;

  const legacyFirst = `${legacyLine}\n\n${childBlock}`;
  const childFirst = `${childBlock}\n\n${legacyLine}`;
  for (const text of [legacyFirst, childFirst]) {
    const [entry] = partition(
      rows({
        ...wake,
        text,
        envelope: {
          origin: "system_event",
          eventType: "event_bus.batch",
          sourceId: threadId,
          summary: "2 coalesced orchestration events",
        },
      }),
      { currentThreadId: threadId },
    ).commsEntries;
    expect(entry).toMatchObject({
      hasChildResults: true,
      senderThreadId: null,
      senderLinkedInText: false,
      mentionedThreadIds: [legacy],
    });
  }
  expect(parseCommsBodySections(legacyFirst, true).map((section) => section.kind)).toEqual([
    "plain",
    "child_result",
  ]);
  expect(parseCommsBodySections(childFirst, true).map((section) => section.kind)).toEqual([
    "child_result",
    "plain",
  ]);
});

it("partitions 300 child-result entries with escaped brackets and underscores without Markdown parsing", () => {
  const env = EnvironmentId.make("env-1");
  const items = rows(
    ...Array.from({ length: 300 }, (_, index) => {
      const id = ThreadId.make(`mcp:launch:perf-${index}`);
      const title = `[PR #${index}] Fix · parser_core_${index}`;
      const link = formatThreadLink({ environmentId: env, threadId: id }, title);
      return {
        ...wake,
        id: TurnItemId.make(`ti-${index}`),
        messageId: MessageId.make(`msg-${index}`),
        runId: RunId.make(`run-${index}`),
        text: `${link} completed.\n\n- **Done** item ${index}`,
        envelope: {
          origin: "system_event" as const,
          eventType: "thread.run_completed",
          sourceId: id,
        },
      };
    }),
  );
  const result = partition(items, { currentThreadId: threadId });
  expect(result.commsEntries).toHaveLength(300);
  expect(result.commsEntries[0]?.summary).toBe("[PR #0] Fix · parser_core_0 completed.");
  expect(result.commsEntries[299]?.summary).toBe("[PR #299] Fix · parser_core_299 completed.");
  expect(result.commsEntries[299]?.hasChildResults).toBe(true);
});

it("preserves escaped numeric entity text without throwing RangeError", () => {
  const env = EnvironmentId.make("env-1");
  const childA = ThreadId.make("mcp:launch:entity-huge");
  const childB = ThreadId.make("mcp:launch:entity-bracket");
  const linkA = formatThreadLink({ environmentId: env, threadId: childA }, "Fix &#99999999; crash");
  const linkB = formatThreadLink({ environmentId: env, threadId: childB }, "Literal &#91; tag");
  const { commsEntries } = partition(
    rows(
      {
        ...wake,
        id: TurnItemId.make("ti-ent-1"),
        messageId: MessageId.make("msg-ent-1"),
        runId: RunId.make("run-ent-1"),
        text: `${linkA} completed.\n\nDone.`,
        envelope: {
          origin: "system_event",
          eventType: "thread.run_completed",
          sourceId: childA,
        },
      },
      {
        ...wake,
        id: TurnItemId.make("ti-ent-2"),
        messageId: MessageId.make("msg-ent-2"),
        runId: RunId.make("run-ent-2"),
        text: `${linkB} completed.\n\nDone.`,
        envelope: {
          origin: "system_event",
          eventType: "thread.run_completed",
          sourceId: childB,
        },
      },
    ),
    { currentThreadId: threadId },
  );
  expect(commsEntries[0]?.summary).toBe("Fix &#99999999; crash completed.");
  expect(commsEntries[0]?.senderTitle).toBe("Fix &#99999999; crash");
  expect(commsEntries[1]?.summary).toBe("Literal &#91; tag completed.");
  expect(commsEntries[1]?.senderTitle).toBe("Literal &#91; tag");
});

it("keeps legacy batch buttons when a multiline legacy block contains a heading-shaped line", () => {
  const env = EnvironmentId.make("env-1");
  const childA = ThreadId.make("mcp:launch:blocked-a");
  const childB = ThreadId.make("mcp:launch:other-b");
  const nestedLine = `${formatThreadLink({ environmentId: env, threadId: childB }, "Other")} completed.`;
  const text = `Thread ${childA} needs approval:\n${nestedLine}\nReference (${childB})`;
  const [entry] = partition(
    rows({
      ...wake,
      text,
      envelope: {
        origin: "system_event",
        eventType: "event_bus.batch",
        sourceId: threadId,
      },
    }),
    { currentThreadId: threadId },
  ).commsEntries;
  expect(entry).toMatchObject({
    hasChildResults: false,
    senderThreadId: childA,
    senderLinkedInText: false,
    mentionedThreadIds: [childB],
  });
});

it("does not rewrite peer message summaries that look like child-result headings", () => {
  const env = EnvironmentId.make("env-1");
  const peerId = ThreadId.make("mcp:launch:peer-1");
  const link = formatThreadLink({ environmentId: env, threadId: peerId }, "Peer Worker");
  const text = `${link} completed.`;
  const [entry] = partition(
    rows({
      ...wake,
      text,
      envelope: {
        origin: "inter_thread",
        relation: "peer",
        senderThreadId: peerId,
        senderTitle: "Peer Worker",
      },
    }),
    { currentThreadId: threadId, hasMoreHistory: true },
  ).commsEntries;
  expect(entry?.hasChildResults).toBe(false);
  expect(entry?.summary).toBe(text);
});

it("preserves legacy bus batch buttons when a blank line precedes a heading-shaped line", () => {
  const env = EnvironmentId.make("env-1");
  const childA = ThreadId.make("mcp:launch:legacy-a");
  const childB = ThreadId.make("mcp:launch:unrelated-b");
  const childC = ThreadId.make("mcp:launch:legacy-c");
  const headingLine = `${formatThreadLink({ environmentId: env, threadId: childB }, "Unrelated")} completed.`;
  const text = [
    "2 orchestration bus events arrived:",
    `- Thread ${childA} needs approval:`,
    "",
    headingLine,
    `- Build settled (${childC}) at 2026-12-20T10:00:00.000Z. [thread.settled]`,
  ].join("\n");
  const [entry] = partition(
    rows({
      ...wake,
      text,
      envelope: {
        origin: "system_event",
        eventType: "event_bus.batch",
        sourceId: threadId,
      },
    }),
    { currentThreadId: threadId },
  ).commsEntries;
  expect(entry).toMatchObject({
    hasChildResults: false,
    senderThreadId: childA,
    senderLinkedInText: false,
    mentionedThreadIds: [childC],
  });
});

it("keeps human titles starting with Run:, Thread:, or MCP: while filtering opaque IDs", () => {
  const env = EnvironmentId.make("env-1");
  const titles = ["Run: Integration tests", "Thread: Review [PR #42]", "MCP: Tools"];
  const items = rows(
    ...titles.map((title, index) => {
      const id = ThreadId.make(`mcp:launch:titled-${index}`);
      const link = formatThreadLink({ environmentId: env, threadId: id }, title);
      return {
        ...wake,
        id: TurnItemId.make(`ti-title-${index}`),
        messageId: MessageId.make(`msg-title-${index}`),
        runId: RunId.make(`run-title-${index}`),
        text: `${link} completed.\n\nDone.`,
        envelope: {
          origin: "system_event" as const,
          eventType: "thread.run_completed",
          sourceId: id,
        },
      };
    }),
  );
  const { commsEntries } = partition(items, { currentThreadId: threadId });
  expect(commsEntries.map((entry) => entry.senderTitle)).toEqual(titles);
  expect(commsEntries.map((entry) => entry.summary)).toEqual(
    titles.map((title) => `${title} completed.`),
  );
});

it("tracks trailing Comms activity that supersedes an older main-chat error and clears stale Comms error dots", () => {
  const scheduledRun = RunId.make("run-scheduled-failed");
  const commsFailedRun = RunId.make("run-comms-failed");
  const commsOkRun = RunId.make("run-comms-ok");
  const t1 = DateTime.makeUnsafe("2026-12-28T19:45:00Z");
  const t2 = DateTime.makeUnsafe("2026-12-29T10:00:00Z");
  const t3 = DateTime.makeUnsafe("2026-12-30T16:15:00Z");
  const scheduledPrompt = {
    ...message("Nightly status check", scheduledRun),
    id: TurnItemId.make("ti-sched"),
    messageId: MessageId.make("msg-sched"),
    scheduledTaskId: "task-nightly" as never,
    startedAt: t1,
    completedAt: t1,
    updatedAt: t1,
  };
  const scheduledError = {
    ...base("ti-sched-err", scheduledRun),
    type: "error" as const,
    status: "failed" as const,
    title: "Provider error",
    startedAt: t1,
    completedAt: t1,
    updatedAt: t1,
    failure: {
      class: "provider_error" as const,
      message: "The provider process exited with code 1073807364.",
      code: null,
      retryable: null,
    },
  };
  const failedCommsPrompt = {
    ...wake,
    id: TurnItemId.make("ti-comms-fail"),
    messageId: MessageId.make("msg-comms-fail"),
    runId: commsFailedRun,
    startedAt: t2,
    completedAt: t2,
    updatedAt: t2,
  };
  const failedCommsError = {
    ...base("ti-comms-fail-err", commsFailedRun),
    type: "error" as const,
    status: "failed" as const,
    title: "Provider error",
    startedAt: t2,
    completedAt: t2,
    updatedAt: t2,
    failure: {
      class: "provider_error" as const,
      message: "Transient failure",
      code: null,
      retryable: null,
    },
  };
  const okCommsPrompt = {
    ...wake,
    id: TurnItemId.make("ti-comms-ok"),
    messageId: MessageId.make("msg-comms-ok"),
    runId: commsOkRun,
    startedAt: t3,
    completedAt: t3,
    updatedAt: t3,
  };
  const okCommsReply = {
    ...reply,
    id: TurnItemId.make("ti-comms-ok-reply"),
    runId: commsOkRun,
    startedAt: t3,
    completedAt: t3,
    updatedAt: t3,
    text: "Handled update.",
  };

  // While the failed Comms turn is latest, hasLatestError is true.
  const whileLatestFailed = partition(
    rows(scheduledPrompt, scheduledError, failedCommsPrompt, failedCommsError),
  );
  expect(whileLatestFailed.hasLatestError).toBe(true);
  expect(whileLatestFailed.afterConversation).toMatchObject({
    count: 1,
    succeededCount: 0,
    latestStatus: "failed",
    supersedesConversationError: true,
  });

  // Once a newer Comms turn succeeds, the older error stays in history while current status is active.
  const afterRecovery = partition(
    rows(
      scheduledPrompt,
      scheduledError,
      failedCommsPrompt,
      failedCommsError,
      okCommsPrompt,
      okCommsReply,
    ),
  );
  expect(afterRecovery.conversationItems).toHaveLength(2);
  expect(afterRecovery.counts.errors).toBe(1);
  expect(afterRecovery.hasLatestError).toBe(false);
  expect(afterRecovery.afterConversation).toMatchObject({
    count: 2,
    succeededCount: 1,
    runningCount: 0,
    latestStatus: "completed",
    latestAt: "2026-12-30T16:15:00.000Z",
    supersedesConversationError: true,
  });

  // A subsequent human turn clears afterConversation.
  const humanReply = {
    ...message("Thanks", "run-human"),
    createdBy: "user" as const,
    envelope: { origin: "human" as const, channel: "mobile" as const },
  };
  const afterHuman = partition(
    rows(scheduledPrompt, scheduledError, okCommsPrompt, okCommsReply, humanReply),
  );
  expect(afterHuman.afterConversation).toBeNull();
});

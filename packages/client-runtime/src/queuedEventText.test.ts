import { OrchestrationBusEventType, type MessageEnvelope } from "@deva/contracts";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { queuedEventText, queuedEventThreadId } from "./queuedEventText.ts";

const id = "mcp:launch:0123abcd";
const event = (eventType: string, text: string, summary = text) => ({
  text,
  envelope: { origin: "system_event", eventType, sourceId: id, summary } as MessageEnvelope,
});
const ended = event(
  "thread.run_completed",
  `Thread ${id} run run:${id}:1 ended (completed). [thread.run_completed]`,
);

describe("queuedEventText", () => {
  it("names the thread of an event", () => {
    expect(queuedEventThreadId(ended)).toBe(id);
    expect(queuedEventText(ended, "Sample build", mSource)).toBe("Sample build ended its turn");
  });

  it.each([
    ["thread.run_completed", "A thread ended its turn"],
    ["thread.settled", "A thread settled"],
    ["thread.blocked", "A thread waits for an answer"],
    ["thread.failed", "A thread failed"],
    ["thread.pr_opened", "A thread opened a pull request"],
  ])("shows no ID for %s of an unknown thread", (type, expected) => {
    const text = `Child thread ${id} settled at 2026-12-28T04:00:00.000Z. [${type}]`;
    expect(queuedEventText(event(type, text), undefined, mSource)).toBe(expected);
    expect(queuedEventText(event(type, text), id, mSource)).toBe(expected);
  });

  it("takes the title of a settled thread from the event when the client lost the thread", () => {
    const text = `Sample build settled (${id}) at 2026-12-28T04:00:00.000Z. [thread.settled]`;
    expect(queuedEventText(event("thread.settled", text), null, mSource)).toBe(
      "Sample build settled",
    );
  });

  it("names the pull request and leaves out the commit", () => {
    const text = "Pull request #12 (https://example.com/12) checks passed on 0a1b2c3. [x]";
    expect(queuedEventThreadId(event("pr.checks_passed", text))).toBeNull();
    expect(queuedEventText(event("pr.checks_passed", text), null, mSource)).toBe(
      "Checks passed on pull request #12",
    );
  });

  it("counts the events of a batch", () => {
    const batch = event("event_bus.batch", `- Thread ${id} ended`, "3 coalesced events");
    expect(queuedEventThreadId(batch)).toBeNull();
    expect(queuedEventText(batch, "Own thread", mSource)).toBe("3 events arrived");
  });

  // Each `eventType` that the server puts on a message, besides the types of the event bus.
  const SERVER_EVENTS = [
    "event_bus.batch",
    "governance_merge_result",
    "needs_you_gate",
    "thread.launch_completed",
  ];

  it.each([...OrchestrationBusEventType.literals, ...SERVER_EVENTS, "new.type", "toString"])(
    "shows a clear text without an ID for %s",
    (type) => {
      const text = `The thread ${id} did something in run:${id}:1. Read it with threadId ${id}.`;
      for (const title of [null, id, "Sample build"]) {
        const shown = queuedEventText(event(type, text), title, mSource);
        expect(shown).toMatch(/^(A |An |Several |Sample build )/);
        expect(shown).not.toMatch(/mcp:|run:/);
      }
    },
  );

  it("knows every type of the event bus", () => {
    const unknown = queuedEventText(event("new.type", ""), null, mSource);
    for (const type of OrchestrationBusEventType.literals)
      expect(queuedEventText(event(type, ""), null, mSource)).not.toBe(unknown);
  });

  it("names the thread that a launch started", () => {
    const text = `The thread you launched, ${id}, ended: completed. Read it with threadId ${id}.`;
    const launched = event("thread.launch_completed", text);
    expect(queuedEventThreadId(launched)).toBe(id);
    expect(queuedEventText(launched, "Sample build", mSource)).toBe("Sample build ended its turn");
  });

  it("names the pull request of a merge result", () => {
    const text = `The merge of pull request #12 for approval ${id} is done.`;
    expect(queuedEventText(event("governance_merge_result", text), null, mSource)).toBe(
      "The merge of pull request #12 has a result",
    );
  });

  it("cuts a long title and keeps what happened", () => {
    const title = "Review: a very long name of a sample thread 😀 with more words";
    expect(queuedEventText(ended, title, mSource, 24)).toBe(
      "Review: a very long nam… ended its turn",
    );
    expect(queuedEventText(ended, title, mSource)).toBe(`${title} ended its turn`);
  });

  it.each([
    ["line breaks", "Sample\n\n  build\r\n\tof parts", 40, "Sample build of parts"],
    ["line breaks that take no part of the limit", "Sample\n\n\n\nbuild", 12, "Sample build"],
    ["an emoji of many parts", "Sample 👩‍👩‍👧 build", 10, "Sample…"],
    ["an emoji that fits", "Sample 👩‍👩‍👧 build", 15, "Sample 👩‍👩‍👧 b…"],
  ])("keeps a title with %s in one line", (_, title, limit, shown) => {
    expect(queuedEventText(ended, title, mSource, limit)).toBe(`${shown} ended its turn`);
  });

  it.each(["scheduled_task", "session_message", "workflow_step"])(
    "keeps the written text of %s",
    (type) => {
      expect(queuedEventText(event(type, "Check the build"), null, mSource)).toBeNull();
    },
  );

  it("leaves messages alone", () => {
    expect(queuedEventText({ text: "Hello" }, null, mSource)).toBeNull();
    const human = { text: "Hello", envelope: { origin: "human", channel: "web" } as const };
    expect(queuedEventText(human, null, mSource)).toBeNull();
    expect(queuedEventThreadId(human)).toBeNull();
  });
});

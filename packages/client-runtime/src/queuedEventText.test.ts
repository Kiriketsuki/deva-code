import type { MessageEnvelope } from "@deva/contracts";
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

  it("leaves messages and unknown events alone", () => {
    expect(queuedEventText({ text: "Hello" }, null, mSource)).toBeNull();
    expect(queuedEventText(event("toString", "Hello"), null, mSource)).toBeNull();
    const human = { text: "Hello", envelope: { origin: "human", channel: "web" } as const };
    expect(queuedEventText(human, null, mSource)).toBeNull();
    expect(queuedEventThreadId(human)).toBeNull();
  });
});

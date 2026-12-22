import { MessageId, ThreadId } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  NEEDS_YOU_GATE_TEXT,
  needsYouGateMessageId,
  needsYouGateVerdict,
  runTrigger,
  type NeedsYouGateInput,
  type NeedsYouGateMessage,
} from "./NeedsYouGate.ts";

const threadId = ThreadId.make("thread-owner");

const human: NeedsYouGateMessage = {
  id: MessageId.make("message-1"),
  role: "user",
  text: "Where are we on the release?",
  createdBy: "user",
  creationSource: "web",
};
const reply = (text: string): NeedsYouGateMessage => ({
  id: MessageId.make(`reply-${text.length}`),
  role: "assistant",
  text,
  createdBy: "agent",
  creationSource: "provider",
});

const base: NeedsYouGateInput = {
  enabled: true,
  threadRole: "owner",
  messages: [human, reply("PR #57 is green. Should I merge it?")],
  assistantItems: [],
  toolNames: [],
  needsYouTouched: false,
};

describe("needsYouGateVerdict", () => {
  it("steers an Owner or Orch run whose reply asks the user in plain text", () => {
    expect(needsYouGateVerdict(base)).toEqual({ steer: true, signal: "permission question" });
    expect(needsYouGateVerdict({ ...base, threadRole: "orch" }).steer).toBe(true);
  });

  it("does not steer when the run called deva_needs_you, by tool item or by the queue", () => {
    for (const toolName of [
      "mcp__deva-code__deva_needs_you",
      "deva-code-direct.deva_needs_you",
      "deva_needs_you",
    ]) {
      expect(needsYouGateVerdict({ ...base, toolNames: [toolName] })).toEqual({
        steer: false,
        reason: "needs you called",
      });
    }
    expect(needsYouGateVerdict({ ...base, needsYouTouched: true })).toEqual({
      steer: false,
      reason: "needs you called",
    });
    expect(needsYouGateVerdict({ ...base, toolNames: ["mcp__deva-code__deva_wait"] }).steer).toBe(
      true,
    );
  });

  it("does not steer when off, for other roles, or for a reply that asks nothing", () => {
    expect(needsYouGateVerdict({ ...base, enabled: false })).toEqual({
      steer: false,
      reason: "off",
    });
    for (const threadRole of ["none", "worker", "reviewer", "answerer", undefined] as const) {
      expect(needsYouGateVerdict({ ...base, threadRole })).toEqual({
        steer: false,
        reason: "role",
      });
    }
    expect(
      needsYouGateVerdict({ ...base, messages: [human, reply("Merged PR #57. CI is green.")] }),
    ).toEqual({ steer: false, reason: "no ask" });
    expect(needsYouGateVerdict({ ...base, messages: [human] })).toEqual({
      steer: false,
      reason: "no reply",
    });
  });

  it("never steers the run its own steer started, so it cannot loop", () => {
    const steer: NeedsYouGateMessage = {
      id: needsYouGateMessageId(threadId, "run-1" as never),
      role: "user",
      text: NEEDS_YOU_GATE_TEXT,
      createdBy: "agent",
      creationSource: "server",
    };
    expect(
      needsYouGateVerdict({ ...base, messages: [steer, reply("Should I merge it?")] }),
    ).toEqual({ steer: false, reason: "own steer" });
  });

  it("reads a reply to an agent or a server event without its bare second person", () => {
    const fromChild: NeedsYouGateMessage = {
      id: MessageId.make("message-child"),
      role: "user",
      text: "Build reports GO at 3f9c2ab.",
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: ThreadId.make("thread-child"),
    };
    const event: NeedsYouGateMessage = {
      id: MessageId.make("message-event"),
      role: "user",
      text: "[Coordinator Wait Resolved] CI on PR #57",
      createdBy: "system",
      creationSource: "server",
    };
    expect(runTrigger([fromChild])).toBe("agent");
    expect(runTrigger([event])).toBe("system");
    expect(runTrigger([human])).toBe("human");
    // A reply that answers the event and asks the user nothing.
    expect(
      needsYouGateVerdict({
        ...base,
        messages: [fromChild, reply("Can you rerun the flaky test? Sent to the child too.")],
      }),
    ).toEqual({ steer: false, reason: "no ask" });
    expect(
      needsYouGateVerdict({
        ...base,
        messages: [event, reply("CI is green. Moving on to the review.")],
      }),
    ).toEqual({ steer: false, reason: "no ask" });
    // The same turn still steers when its reply asks the user for leave.
    expect(
      needsYouGateVerdict({ ...base, messages: [fromChild, reply("Should I merge it?")] }).steer,
    ).toBe(true);
  });

  it("reads only the last reply of the run", () => {
    expect(
      needsYouGateVerdict({
        ...base,
        messages: [human, reply("Should I merge it?"), reply("Merged after CI went green.")],
      }),
    ).toEqual({ steer: false, reason: "no ask" });
  });

  it("asks for the card in a short server message", () => {
    expect(NEEDS_YOU_GATE_TEXT).toContain("deva_needs_you");
    expect(NEEDS_YOU_GATE_TEXT.length).toBeLessThan(500);
  });

  it("reads the final answer, not commentary, a partial answer or an async message", () => {
    const answer = reply("Merged PR #57. CI is green.");
    const commentary = {
      ...reply("Should I merge it? Checking CI first."),
      id: MessageId.make("c"),
    };
    // Commentary after the answer does not stand in for the answer.
    for (const item of [
      { messageId: commentary.id, phase: "commentary" as const },
      { messageId: commentary.id, phase: "partial_answer" as const },
      { messageId: commentary.id, delivery: "async" as const },
    ]) {
      expect(
        needsYouGateVerdict({
          ...base,
          messages: [human, answer, commentary],
          assistantItems: [item],
        }),
      ).toEqual({ steer: false, reason: "no ask" });
    }
    // A final answer, or a provider that names no phase, is read as the answer.
    expect(
      needsYouGateVerdict({
        ...base,
        messages: [human, answer, commentary],
        assistantItems: [{ messageId: commentary.id, phase: "final_answer" }],
      }).steer,
    ).toBe(true);
    expect(needsYouGateVerdict({ ...base, messages: [human, answer, commentary] }).steer).toBe(
      true,
    );
  });
});

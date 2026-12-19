import { describe, expect, it } from "vite-plus/test";

import {
  T3_MCP_TOOL_NAMES,
  resolveT3McpSummaryAction,
  resolveT3McpToolId,
  resolveT3McpToolPresentation,
} from "./t3McpToolPresentation.ts";

describe("resolveT3McpToolPresentation", () => {
  it("recognizes every Deva tool across provider prefixes and completion suffixes", () => {
    for (const tool of T3_MCP_TOOL_NAMES) {
      const presentation = resolveT3McpToolPresentation(tool);
      for (const prefix of [
        "mcp__deva-code__",
        "mcp__deva_code__",
        "mcp__devacode__",
        "Deva-code.",
        "devacode.",
        "deva-code-direct.",
        "mcp__deva_code_direct__",
        "deva_code/",
        "devacode:",
        "mcp_deva-code_",
        "Deva Code ",
        "deva-code · ",
        "mcp__t3-code__",
        "mcp__t3_code__",
        "t3-code-direct.",
      ]) {
        expect(resolveT3McpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveT3McpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("canonicalizes legacy t3_* tool names for imported T3 Code threads", () => {
    expect(resolveT3McpToolId("mcp__t3-code__t3_thread_read")).toBe("deva_thread_read");
    expect(resolveT3McpToolId("t3-code.t3_widget_set")).toBe("deva_widget_set");
    expect(resolveT3McpSummaryAction("mcp__t3-code__t3_queue", { action: "list" })).toBe(
      "queue-list",
    );
  });
});

describe("resolveT3McpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveT3McpSummaryAction("mcp__deva-code__deva_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveT3McpSummaryAction("deva_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveT3McpSummaryAction("deva_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveT3McpSummaryAction("deva_wait", { action: "list" })).toBe("queue-list");
    expect(resolveT3McpSummaryAction("deva_events", { action: "subscribe" })).toBe(
      "event-subscribe",
    );
    expect(resolveT3McpSummaryAction("deva_events", { action: "unsubscribe" })).toBe(
      "event-unsubscribe",
    );
    expect(resolveT3McpSummaryAction("deva_needs_you", { action: "list" })).toBe("question-list");
    expect(resolveT3McpToolPresentation("deva_decision", { action: "log" })?.displayName).toBe(
      "Log a coordinator decision",
    );
    expect(resolveT3McpSummaryAction("deva_thread_configure", {})).toBe("thread-configuration");
    expect(resolveT3McpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveT3McpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});

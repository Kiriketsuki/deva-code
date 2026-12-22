import type { DevaToolkitId } from "@deva/contracts";
import { HttpServerResponse } from "effect/http";
import { describe, expect, it } from "vite-plus/test";

import {
  ROLE_EAGER_TOOL_META,
  applyRoleEagerToolMeta,
  isRoleEagerTool,
  withRoleEagerToolMeta,
} from "./roleEagerToolListing.ts";

const queues: ReadonlySet<DevaToolkitId> = new Set(["coordinatorQueues"]);

const listReply = {
  jsonrpc: "2.0",
  id: 2,
  result: {
    tools: [
      { name: "delegate_task", inputSchema: { type: "object" } },
      { name: "deva_needs_you", inputSchema: { type: "object" } },
      { name: "deva_wait", inputSchema: { type: "object" }, _meta: { "x/keep": 1 } },
      { name: "deva_decision", inputSchema: { type: "object" } },
      { name: "send_to_user", _meta: { "anthropic/alwaysLoad": true } },
    ],
  },
};

describe("roleEagerToolListing", () => {
  it("matches only tools of the caller's role-eager toolkits", () => {
    expect(isRoleEagerTool("deva_needs_you", queues)).toBe(true);
    expect(isRoleEagerTool("deva_wait", queues)).toBe(true);
    expect(isRoleEagerTool("deva_decision", queues)).toBe(true);
    expect(isRoleEagerTool("delegate_task", queues)).toBe(false);
    expect(isRoleEagerTool("deva_needs_you", new Set())).toBe(false);
    expect(isRoleEagerTool("deva_needs_you", undefined)).toBe(false);
  });

  it("adds the always-load keys to the role-eager tools of a tools/list reply", () => {
    const rewritten = withRoleEagerToolMeta(listReply, queues) as typeof listReply;
    const metaOf = (name: string) =>
      (rewritten.result.tools.find((tool) => tool.name === name) as { _meta?: unknown })._meta;
    expect(metaOf("deva_needs_you")).toEqual(ROLE_EAGER_TOOL_META);
    expect(metaOf("deva_decision")).toEqual(ROLE_EAGER_TOOL_META);
    expect(metaOf("deva_wait")).toEqual({ "x/keep": 1, ...ROLE_EAGER_TOOL_META });
    expect(metaOf("delegate_task")).toBeUndefined();
    expect(metaOf("send_to_user")).toEqual({ "anthropic/alwaysLoad": true });
    // The input stays unchanged.
    expect(listReply.result.tools[1]).not.toHaveProperty("_meta");
  });

  it("leaves other replies unchanged", () => {
    expect(withRoleEagerToolMeta({ jsonrpc: "2.0", id: 2, result: { content: [] } }, queues)).toBe(
      undefined,
    );
    expect(
      withRoleEagerToolMeta(
        { jsonrpc: "2.0", id: 3, result: { structuredContent: { tools: [] } } },
        queues,
      ),
    ).toBe(undefined);
    expect(
      withRoleEagerToolMeta(
        { jsonrpc: "2.0", id: 4, result: { tools: [{ name: "delegate_task" }] } },
        queues,
      ),
    ).toBe(undefined);
    expect(withRoleEagerToolMeta("not json-rpc", queues)).toBe(undefined);
  });

  it("rewrites a buffered JSON reply and passes other bodies through", async () => {
    const json = HttpServerResponse.jsonUnsafe(listReply);
    const rewritten = applyRoleEagerToolMeta(json, queues);
    expect(rewritten).not.toBe(json);
    const body = rewritten.body as { readonly _tag: string; readonly body: Uint8Array };
    expect(body._tag).toBe("Uint8Array");
    const decoded = JSON.parse(new TextDecoder().decode(body.body)) as typeof listReply;
    expect(
      (decoded.result.tools.find((tool) => tool.name === "deva_needs_you") as { _meta?: unknown })
        ._meta,
    ).toEqual(ROLE_EAGER_TOOL_META);

    expect(applyRoleEagerToolMeta(json, undefined)).toBe(json);
    expect(applyRoleEagerToolMeta(json, new Set())).toBe(json);
    const text = HttpServerResponse.text("data: {}\n\n", { contentType: "text/event-stream" });
    expect(applyRoleEagerToolMeta(text, queues)).toBe(text);
  });
});

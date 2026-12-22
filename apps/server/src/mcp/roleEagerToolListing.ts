import type { DevaToolkitId } from "@deva/contracts";
import { toolkitForDevaTool } from "@deva/shared/environmentTemplates";
import * as Predicate from "effect/Predicate";
import { HttpBody, HttpServerResponse } from "effect/http";

/**
 * Claude Code loads a tool with `anthropic/alwaysLoad` up front instead of behind its ToolSearch.
 * `deva/roleEager` tells Deva's own Pi bridge the same thing. A descriptor's `_meta` is fixed at
 * registration, so the role-dependent keys are added to the encoded `tools/list` reply instead.
 */
export const ROLE_EAGER_TOOL_META: Readonly<Record<string, boolean>> = {
  "anthropic/alwaysLoad": true,
  "deva/roleEager": true,
};

/** True when the caller's stored role lists this Deva tool before any search. */
export const isRoleEagerTool = (
  toolName: string,
  roleEagerToolkits: ReadonlySet<DevaToolkitId> | undefined,
): boolean => {
  if (roleEagerToolkits === undefined || roleEagerToolkits.size === 0) return false;
  const toolkit = toolkitForDevaTool(toolName);
  return toolkit !== undefined && roleEagerToolkits.has(toolkit);
};

/**
 * Adds the role-eager `_meta` keys to the matching tools of one JSON-RPC `tools/list` reply.
 * Returns undefined when the message is not such a reply or names no matching tool.
 */
export const withRoleEagerToolMeta = (
  message: unknown,
  roleEagerToolkits: ReadonlySet<DevaToolkitId>,
): unknown => {
  if (!Predicate.isObject(message) || !Predicate.isObject(message.result)) return undefined;
  const tools = message.result.tools;
  if (!Array.isArray(tools)) return undefined;
  let changed = false;
  const listed = tools.map((tool: unknown) => {
    if (!Predicate.isObject(tool) || typeof tool.name !== "string") return tool;
    if (!isRoleEagerTool(tool.name, roleEagerToolkits)) return tool;
    changed = true;
    const meta = Predicate.isObject(tool._meta) ? tool._meta : {};
    return { ...tool, _meta: { ...meta, ...ROLE_EAGER_TOOL_META } };
  });
  return changed ? { ...message, result: { ...message.result, tools: listed } } : undefined;
};

const decoder = new TextDecoder();

/**
 * Rewrites a buffered JSON `tools/list` reply for a caller whose role lists toolkits eagerly.
 * Every other response, including a streamed one, passes through unchanged.
 */
export const applyRoleEagerToolMeta = (
  response: HttpServerResponse.HttpServerResponse,
  roleEagerToolkits: ReadonlySet<DevaToolkitId> | undefined,
): HttpServerResponse.HttpServerResponse => {
  if (roleEagerToolkits === undefined || roleEagerToolkits.size === 0) return response;
  const body = response.body;
  if (body._tag !== "Uint8Array" || !body.contentType.startsWith("application/json")) {
    return response;
  }
  let message: unknown;
  try {
    message = JSON.parse(decoder.decode(body.body));
  } catch {
    return response;
  }
  const rewritten = withRoleEagerToolMeta(message, roleEagerToolkits);
  return rewritten === undefined
    ? response
    : HttpServerResponse.setBody(
        response,
        HttpBody.uint8Array(Buffer.from(JSON.stringify(rewritten), "utf8"), body.contentType),
      );
};

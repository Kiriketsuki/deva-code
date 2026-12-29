import { CommandId, OrchestrationV2ThreadLaunchError, ProjectId } from "@deva/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { wasLaunchThreadIdTaken } from "./orchestration.ts";
import { readableErrorReason } from "./translatable.ts";

const launchError = (fields: { readonly threadIdTaken?: true } = {}) =>
  new OrchestrationV2ThreadLaunchError({
    commandId: CommandId.make("command-1"),
    projectId: ProjectId.make("project-1"),
    message: "Failed to launch thread",
    ...fields,
  });

describe("readableErrorReason", () => {
  it.each([
    ["Thread mcp:launch:0a1b2c is not active.", null],
    ["Thread 98f01154-b766-4f44-afe1-dba311ee7d12 is not active.", null],
    ["Thread thread-42 is not active.", null],
    ["Spend budget exhausted.", "Spend budget exhausted."],
  ])("shows no ID: %s", (message, reason) => {
    expect(readableErrorReason(new Error(message), "thread-42")).toBe(reason);
  });
});

describe("wasLaunchThreadIdTaken", () => {
  it("recognizes a launch refused because its thread id is taken, after a wire round trip", () => {
    const codec = Schema.toCodecJson(OrchestrationV2ThreadLaunchError);
    const decode = (error: OrchestrationV2ThreadLaunchError) =>
      Schema.decodeSync(codec)(Schema.encodeSync(codec)(error));

    expect(wasLaunchThreadIdTaken(decode(launchError({ threadIdTaken: true })))).toBe(true);
    expect(wasLaunchThreadIdTaken(decode(launchError()))).toBe(false);
    expect(wasLaunchThreadIdTaken(new Error("Failed to launch thread"))).toBe(false);
  });
});

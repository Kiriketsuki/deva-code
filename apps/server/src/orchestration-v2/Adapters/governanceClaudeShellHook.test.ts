import { ProviderInstanceId } from "@deva/contracts";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";

import { BUNDLED_CLAUDE_MODEL_CATALOG } from "../../provider/ClaudeModelCatalog.ts";
import { makeClaudeQueryOptions } from "./ClaudeAdapter.ts";
import {
  CLAUDE_SHELL_TOOL_MATCHER,
  claudeShellMergeGuardOutput,
} from "./governanceClaudeShellHook.ts";

const bash = (command: string, toolName = "Bash") =>
  ({
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: { command },
    tool_use_id: "tool-1",
    session_id: "session-1",
    transcript_path: "/tmp/transcript.jsonl",
    cwd: "/work",
  }) as unknown as HookInput;

const decision = (output: ReturnType<typeof claudeShellMergeGuardOutput>) =>
  "hookSpecificOutput" in output && output.hookSpecificOutput?.hookEventName === "PreToolUse"
    ? output.hookSpecificOutput.permissionDecision
    : undefined;

describe("F1 Claude shell merge guard", () => {
  it("denies a raw GitHub merge in every form", () => {
    for (const command of [
      "gh pr merge 7 --squash",
      "gh --repo acme/app pr merge 7",
      "gh api -X PUT repos/acme/app/pulls/7/merge",
      "npm test && gh pr merge 7",
    ]) {
      assert.strictEqual(decision(claudeShellMergeGuardOutput(bash(command), true)), "deny");
    }
  });

  it("guards the PowerShell tool too", () => {
    assert.strictEqual(
      decision(claudeShellMergeGuardOutput(bash("gh pr merge 7", "PowerShell"), true)),
      "deny",
    );
    assert.isUndefined(decision(claudeShellMergeGuardOutput(bash("gh pr merge 7", "Read"), true)));
    assert.match("PowerShell", new RegExp(CLAUDE_SHELL_TOOL_MATCHER));
    assert.notMatch("BashOutput", new RegExp(CLAUDE_SHELL_TOOL_MATCHER));
  });

  it("allows other commands and a disabled guard", () => {
    assert.isUndefined(decision(claudeShellMergeGuardOutput(bash("gh pr view 7"), true)));
    assert.isUndefined(decision(claudeShellMergeGuardOutput(bash("gh pr merge 7"), false)));
  });

  it("registers the hook on the Bash tool of every Claude query", () => {
    const hook: HookCallback = async () => ({});
    const options = makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude-default"),
        model: "claude-sonnet-4-6",
      },
      modelCatalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      nativeThreadId: "claude-session-1",
      resume: false,
      cwd: "/work",
      onPreToolUse: hook,
    });
    const matchers = options.hooks?.PreToolUse ?? [];
    assert.strictEqual(matchers[0]?.matcher, CLAUDE_SHELL_TOOL_MATCHER);
    assert.strictEqual(matchers[0]?.hooks[0], hook);
  });
});

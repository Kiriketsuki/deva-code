import { evaluateLocalShellMergeGuard } from "@deva/contracts";
import type { HookInput, HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";

/** Claude Code runs shell commands through these tools. Windows hosts also offer PowerShell. */
const CLAUDE_SHELL_TOOL_NAMES: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

/** The PreToolUse matcher. Claude Code reads it as a regular expression over the tool name. */
export const CLAUDE_SHELL_TOOL_MATCHER = "^(?:Bash|PowerShell)$";

const shellCommand = (toolInput: unknown): string | undefined => {
  if (typeof toolInput !== "object" || toolInput === null) return undefined;
  const command = (toolInput as { readonly command?: unknown }).command;
  return typeof command === "string" ? command : undefined;
};

/**
 * The PreToolUse answer for one Claude tool call. A PreToolUse hook runs in every permission
 * mode, `bypassPermissions` included, so the guard holds where `canUseTool` does not run.
 */
export function claudeShellMergeGuardOutput(input: HookInput, enabled: boolean): HookJSONOutput {
  if (input.hook_event_name !== "PreToolUse" || !CLAUDE_SHELL_TOOL_NAMES.has(input.tool_name)) {
    return {};
  }
  const command = shellCommand(input.tool_input);
  if (command === undefined) return {};
  const verdict = evaluateLocalShellMergeGuard({ command, enabled });
  if (!verdict.blocked) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: verdict.reason ?? "Deva Code blocks this merge.",
    },
  };
}

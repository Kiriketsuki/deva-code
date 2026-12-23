import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import { ProviderInstanceId, ThreadId, buildKiokuProviderMemoryPolicies } from "@deva/contracts";
import {
  KIOKU_NATIVE_MEMORY_DIRECTIVE,
  devaAcpPromptWithInstructions,
} from "@deva/provider-core/server/orchestrationInstructions";

import {
  CLAUDE_PROVIDER,
  makeClaudeQueryOptions,
} from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import {
  CODEX_DISABLE_NATIVE_MEMORY_CONFIG,
  codexThreadRuntimeParams,
} from "../orchestration-v2/Adapters/CodexAdapter.ts";
import {
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
  buildCodexAdditionalContext,
} from "./CodexDeveloperInstructions.ts";

const SAMPLE_KIOKU_INDEX =
  "[Kioku Memory Index]\n- fact/pref-1 (user): Prefer Effect services over inline handlers.\n- problem/p-1: Native provider memory drift.";

function claudeAppendText(options: ReturnType<typeof makeClaudeQueryOptions>): string {
  const { systemPrompt } = options;
  return typeof systemPrompt === "object" && "append" in systemPrompt ? systemPrompt.append : "";
}

function claudeSettingsEnv(
  options: ReturnType<typeof makeClaudeQueryOptions>,
): Record<string, string> | undefined {
  if (typeof options.settings !== "object" || options.settings === null) return undefined;
  return options.settings.env as Record<string, string> | undefined;
}

describe("Kioku provider native-memory kill switch and context injection", () => {
  describe("claudeAgent (makeClaudeQueryOptions)", () => {
    const baseInput = {
      modelSelection: {
        instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER),
        model: "claude-opus-5-5",
      },
      nativeThreadId: "kioku-claude-thread",
      resume: false,
      cwd: null,
      mcpServers: { "deva-code": { type: "http" as const, url: "http://127.0.0.1/mcp" } },
    };

    it("sets CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 in both env and settings.env when enabled", () => {
      const withoutBaseEnv = makeClaudeQueryOptions({
        ...baseInput,
        disableNativeProviderMemory: true,
      });
      NodeAssert.equal(withoutBaseEnv.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
      NodeAssert.equal(claudeSettingsEnv(withoutBaseEnv)?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");

      const withBaseEnv = makeClaudeQueryOptions({
        ...baseInput,
        environment: { EXISTING_VAR: "keep" },
        sdkSettings: { env: { OTHER_SETTING: "yes" } },
        disableNativeProviderMemory: true,
      });
      NodeAssert.equal(withBaseEnv.env?.EXISTING_VAR, "keep");
      NodeAssert.equal(withBaseEnv.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
      NodeAssert.equal(claudeSettingsEnv(withBaseEnv)?.OTHER_SETTING, "yes");
      NodeAssert.equal(claudeSettingsEnv(withBaseEnv)?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");

      // A string sdkSettings path stays intact when compactQuerySettings is a path, while process env still carries the kill switch.
      const withPathSettings = makeClaudeQueryOptions({
        ...baseInput,
        modelSelection: {
          instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER),
          model: "claude-sonnet-4-5",
        },
        sdkSettings: "/tmp/settings.json",
        disableNativeProviderMemory: true,
      });
      NodeAssert.equal(withPathSettings.settings, "/tmp/settings.json");
      NodeAssert.equal(withPathSettings.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
    });

    it("omits CLAUDE_CODE_DISABLE_AUTO_MEMORY when disableNativeProviderMemory is false or omitted", () => {
      const omitted = makeClaudeQueryOptions(baseInput);
      const disabled = makeClaudeQueryOptions({
        ...baseInput,
        environment: { EXISTING_VAR: "keep" },
        disableNativeProviderMemory: false,
      });

      NodeAssert.equal(omitted.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, undefined);
      NodeAssert.equal(claudeSettingsEnv(omitted)?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, undefined);
      NodeAssert.equal(disabled.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, undefined);
      NodeAssert.equal(claudeSettingsEnv(disabled)?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, undefined);
    });

    it("appends [Kioku Memory Index] to systemPrompt.append only when non-empty and preserves default bytes when omitted", () => {
      const baseline = claudeAppendText(makeClaudeQueryOptions(baseInput));
      const withEmpty = claudeAppendText(
        makeClaudeQueryOptions({ ...baseInput, kiokuMemoryContext: "   " }),
      );
      const withMemory = claudeAppendText(
        makeClaudeQueryOptions({ ...baseInput, kiokuMemoryContext: SAMPLE_KIOKU_INDEX }),
      );

      NodeAssert.equal(withEmpty, baseline);
      NodeAssert.equal(baseline.includes("[Kioku Memory Index]"), false);
      NodeAssert.ok(withMemory.includes(SAMPLE_KIOKU_INDEX));
      NodeAssert.ok(withMemory.startsWith(baseline));
    });
  });

  describe("codex (codexThreadRuntimeParams & buildCodexAdditionalContext)", () => {
    const baseRuntimeInput = {
      threadId: ThreadId.make("thread-kioku-codex"),
      mcpSession: undefined,
      asyncCompaction: "default" as const,
    };

    it("injects CODEX_DISABLE_NATIVE_MEMORY_CONFIG when disableNativeProviderMemory is true", () => {
      const params = codexThreadRuntimeParams({
        ...baseRuntimeInput,
        disableNativeProviderMemory: true,
      });

      NodeAssert.equal(params.config["features.memories"], false);
      NodeAssert.equal(params.config["memories.use_memories"], false);
      NodeAssert.equal(params.config["memories.generate_memories"], false);
      NodeAssert.deepEqual(CODEX_DISABLE_NATIVE_MEMORY_CONFIG, {
        "features.memories": false,
        "memories.use_memories": false,
        "memories.generate_memories": false,
      });
    });

    it("omits all three memory keys when disableNativeProviderMemory is false or omitted", () => {
      const omitted = codexThreadRuntimeParams(baseRuntimeInput);
      const disabled = codexThreadRuntimeParams({
        ...baseRuntimeInput,
        disableNativeProviderMemory: false,
      });

      for (const key of Object.keys(CODEX_DISABLE_NATIVE_MEMORY_CONFIG)) {
        NodeAssert.equal(Object.hasOwn(omitted.config, key), false);
        NodeAssert.equal(Object.hasOwn(disabled.config, key), false);
      }
    });

    it("adds bounded deva_code_kioku_memory entry when kiokuMemoryContext is provided and omits it otherwise", () => {
      const runtime = { model: "gpt-6.1-sol", modelName: "GPT-6.1 Sol", reasoningEffort: "high" };
      const baseline = buildCodexAdditionalContext(runtime);
      const withEmpty = buildCodexAdditionalContext(runtime, { kiokuMemoryContext: "  \n " });
      NodeAssert.deepEqual(withEmpty, baseline);
      NodeAssert.equal(Object.hasOwn(baseline, "deva_code_kioku_memory"), false);

      const withMemory = buildCodexAdditionalContext(runtime, {
        kiokuMemoryContext: SAMPLE_KIOKU_INDEX,
      });
      NodeAssert.deepEqual(withMemory.deva_code_kioku_memory, {
        kind: "application",
        value: SAMPLE_KIOKU_INDEX,
      });

      const oversized = `${SAMPLE_KIOKU_INDEX}\n${"🦊 memory-entry ".repeat(500)}`;
      const bounded = buildCodexAdditionalContext(runtime, {
        kiokuMemoryContext: oversized,
      });
      const value = bounded.deva_code_kioku_memory?.value ?? "";
      const bytes = Buffer.byteLength(value, "utf8");
      NodeAssert.ok(value.startsWith("[Kioku Memory Index]"));
      NodeAssert.ok(
        bytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
        `expected <= ${CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES} bytes, got ${bytes}`,
      );
      NodeAssert.ok(bytes <= 3_600, `expected <= 3600 bytes, got ${bytes}`);
      // Ensure UTF-8 truncation never emits unpaired surrogates.
      NodeAssert.equal(value.isWellFormed(), true);
    });
  });

  describe("ACP & shared directive (devaAcpPromptWithInstructions)", () => {
    it("exports the shared Kioku native-memory directive", () => {
      NodeAssert.equal(
        KIOKU_NATIVE_MEMORY_DIRECTIVE,
        "Use deva_fact_* / deva_sim_* / deva_sirke_* exclusively for memory and Sirke records; never write native provider memory files.",
      );
    });

    it("includes [Kioku Memory Index] when provided and leaves prompt unchanged when omitted", () => {
      const baseState = {
        interactionMode: "default" as const,
        hasDevaMcp: true,
      };
      const omitted = devaAcpPromptWithInstructions({
        prompt: "Check the build.",
        state: baseState,
      });
      const blank = devaAcpPromptWithInstructions({
        prompt: "Check the build.",
        state: { ...baseState, kiokuMemoryContext: "" },
      });
      NodeAssert.equal(blank, omitted);
      NodeAssert.equal(omitted.includes("[Kioku Memory Index]"), false);

      const withMemory = devaAcpPromptWithInstructions({
        prompt: "Check the build.",
        state: { ...baseState, kiokuMemoryContext: SAMPLE_KIOKU_INDEX },
      });
      NodeAssert.ok(withMemory.includes(SAMPLE_KIOKU_INDEX));
    });
  });

  describe("buildKiokuProviderMemoryPolicies", () => {
    it("covers every kept provider with expected modes and active states", () => {
      const expectedDrivers = [
        "claudeAgent",
        "codex",
        "antigravity",
        "opencode",
        "pi",
        "acpRegistry",
        "deepseekHarness",
      ];

      const full = buildKiokuProviderMemoryPolicies({
        kiokuMemoryEnabled: true,
        disableNativeProviderMemory: true,
      });
      NodeAssert.deepEqual(
        full.map((entry) => entry.driverKind).toSorted(),
        [...expectedDrivers].toSorted(),
      );
      const byDriver = new Map(full.map((entry) => [entry.driverKind, entry]));
      NodeAssert.equal(byDriver.get("claudeAgent")?.mode, "hard-enforced");
      NodeAssert.equal(byDriver.get("claudeAgent")?.active, true);
      NodeAssert.equal(byDriver.get("codex")?.mode, "hard-enforced");
      NodeAssert.equal(byDriver.get("codex")?.active, true);
      NodeAssert.equal(byDriver.get("opencode")?.mode, "mcp-controlled");
      NodeAssert.equal(byDriver.get("opencode")?.active, true);
      NodeAssert.equal(byDriver.get("pi")?.mode, "mcp-controlled");
      NodeAssert.equal(byDriver.get("pi")?.active, true);
      NodeAssert.equal(byDriver.get("acpRegistry")?.mode, "advisory");
      NodeAssert.equal(byDriver.get("acpRegistry")?.active, true);
      NodeAssert.equal(byDriver.get("antigravity")?.mode, "advisory");
      NodeAssert.equal(byDriver.get("antigravity")?.active, true);
      NodeAssert.equal(byDriver.get("deepseekHarness")?.mode, "advisory");

      const withoutSuppress = new Map(
        buildKiokuProviderMemoryPolicies({
          kiokuMemoryEnabled: true,
          disableNativeProviderMemory: false,
        }).map((entry) => [entry.driverKind, entry]),
      );
      NodeAssert.equal(withoutSuppress.get("claudeAgent")?.active, false);
      NodeAssert.equal(withoutSuppress.get("codex")?.active, false);
      NodeAssert.equal(withoutSuppress.get("antigravity")?.active, false);
      NodeAssert.equal(withoutSuppress.get("opencode")?.active, true);
      NodeAssert.equal(withoutSuppress.get("pi")?.active, true);
      NodeAssert.equal(withoutSuppress.get("acpRegistry")?.active, true);

      const allDisabled = buildKiokuProviderMemoryPolicies({
        kiokuMemoryEnabled: false,
        disableNativeProviderMemory: true,
      });
      NodeAssert.ok(allDisabled.every((entry) => entry.active === false));
    });
  });
});

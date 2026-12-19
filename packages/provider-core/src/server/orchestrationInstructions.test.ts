import { assert, describe, it } from "@effect/vitest";

import {
  buildDevaOrchestrationSections,
  DEVA_CODE_ORCHESTRATION_INSTRUCTIONS,
  DEVA_ORCHESTRATION_SECTION_MAX_BYTES,
  devaAcpPromptWithInstructions,
  devaCodeOrchestrationInstructions,
  devaCodeOrchestrationSections,
  devaOrchestrationSystemPrompt,
  startsWithDevaPromptInstructions,
  stripDevaPromptInstructions,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("Deva orchestration instructions", () => {
  it("keeps minimal factual delegation and visuals sections without bossy mandates", () => {
    const sys = devaOrchestrationSystemPrompt(true) ?? "";
    assert.include(sys, "delegate_task");
    assert.include(sys, "deva_thread_launch");
    assert.include(sys, "html_preview");
    assert.include(sys, "html_render");
    assert.notInclude(sys, "preview_snapshot");
    assert.notInclude(sys, "only when the user asks");
    assert.notInclude(sys, "never `deva_thread_send`");
    assert.notInclude(sys, "request_secret");
    assert.notInclude(sys, "deva_theme_set");
    assert.notInclude(sys, "deva_widget_set");
    assert.notInclude(sys, "not forge CLIs");
    assert.notInclude(sys, "`Agent`");
    assert.notInclude(sys, "`spawn_agent`");
    assert.notInclude(sys, "T3 Code");
    assert.isUndefined(devaOrchestrationSystemPrompt(false));
    assert.equal(devaOrchestrationSystemPrompt(true), DEVA_CODE_ORCHESTRATION_INSTRUCTIONS);
    assert.equal(
      devaOrchestrationSystemPrompt(true, { nativeSubagents: false }),
      devaCodeOrchestrationInstructions({ nativeSubagents: false }),
    );
  });

  it("builds self-contained modular sections well under the 4,000-byte Codex cap", () => {
    for (const nativeSubagents of [true, false]) {
      const sections = buildDevaOrchestrationSections({ nativeSubagents });
      assert.deepEqual(
        sections.map((section) => section.id),
        ["delegation", "visuals", "provenance"],
      );
      for (const section of sections) {
        assert.isTrue(section.content.startsWith("#"), `section ${section.id} must have a heading`);
        const bytes = Buffer.byteLength(section.content, "utf8");
        assert.isAtMost(bytes, DEVA_ORCHESTRATION_SECTION_MAX_BYTES);
      }
      assert.equal(
        sections.map((section) => section.content).join("\n\n"),
        devaCodeOrchestrationInstructions({ nativeSubagents }),
      );
    }
    const withNative = devaCodeOrchestrationSections({ nativeSubagents: true })[0]!;
    const withoutNative = devaCodeOrchestrationSections({ nativeSubagents: false })[0]!;
    assert.include(withNative, "provider-native subagents");
    assert.notInclude(withoutNative, "provider-native subagents");
  });

  it("injects full ACP instructions first and minimal deltas across all state transitions", () => {
    const base = {
      interactionMode: "default",
      hasDevaMcp: true,
      nativeSubagents: false,
    } as const;

    const first = devaAcpPromptWithInstructions({ prompt: "Hi.", state: base, isWindows: false });
    assert.include(first, "Deva Code interaction mode: Default");
    assert.include(first, "Deva Code orchestration");
    assert.include(first, "ELECTRON_RUN_AS_NODE=1");
    assert.include(first, "DEVA_ACP_MCP_NODE");
    assert.notInclude(first, "DEVA_ACP_MCP_CALL");
    assert.notInclude(first, "tool_search");
    assert.notInclude(first, "provider-native subagents");

    const firstWin = devaAcpPromptWithInstructions({
      prompt: "Hi.",
      state: base,
      isWindows: true,
    });
    assert.include(firstWin, "DEVA_ACP_MCP_CALL");
    assert.notInclude(firstWin, "DEVA_ACP_MCP_NODE");
    assert.notInclude(firstWin, "ELECTRON_RUN_AS_NODE=1");

    assert.equal(
      devaAcpPromptWithInstructions({ prompt: "Again.", state: base, previousState: base }),
      "Again.",
    );

    const toPlan = devaAcpPromptWithInstructions({
      prompt: "Plan it.",
      state: { ...base, interactionMode: "plan" },
      previousState: base,
    });
    assert.include(toPlan, "Deva Code interaction mode: Plan");
    assert.notInclude(toPlan, "Deva Code orchestration");
    assert.notInclude(toPlan, "DEVA_ACP_MCP_");

    const toDefault = devaAcpPromptWithInstructions({
      prompt: "Build it.",
      state: base,
      previousState: { ...base, interactionMode: "plan" },
    });
    assert.include(toDefault, "Deva Code interaction mode: Default");
    assert.notInclude(toDefault, "Deva Code orchestration");

    const noMcp = {
      interactionMode: "default",
      hasDevaMcp: false,
      toolExposure: "deferred-proxy",
    } as const;
    const withoutMcp = devaAcpPromptWithInstructions({ prompt: "No tools.", state: noMcp });
    assert.include(withoutMcp, "Deva Code interaction mode: Default");
    assert.notInclude(withoutMcp, "Deva Code orchestration");
    assert.notInclude(withoutMcp, "tool_search");
    assert.notInclude(withoutMcp, "DEVA_ACP_MCP_");

    const mcpReturned = devaAcpPromptWithInstructions({
      prompt: "Tools back.",
      state: { ...base, toolExposure: "deferred-proxy" },
      previousState: { interactionMode: "default", hasDevaMcp: false },
    });
    assert.notInclude(mcpReturned, "Deva Code interaction mode:");
    assert.include(mcpReturned, "Deva Code orchestration");
    assert.include(mcpReturned, "tool_search");
    assert.include(mcpReturned, "tool_call");

    const mcpDropped = devaAcpPromptWithInstructions({
      prompt: "Tools gone.",
      state: { ...base, hasDevaMcp: false },
      previousState: base,
    });
    assert.equal(mcpDropped, "Tools gone.");

    const subagentsFlip = devaAcpPromptWithInstructions({
      prompt: "Flip.",
      state: { ...base, nativeSubagents: true, toolExposure: "deferred-proxy" },
      previousState: { ...base, toolExposure: "deferred-proxy" },
    });
    assert.include(subagentsFlip, "provider-native subagents");
    assert.notInclude(subagentsFlip, "### Visuals");
    assert.notInclude(subagentsFlip, "tool_search");
    assert.notInclude(subagentsFlip, "DEVA_ACP_MCP_");

    const proxyAdded = devaAcpPromptWithInstructions({
      prompt: "Render.",
      state: { ...base, toolExposure: "deferred-proxy" },
      previousState: base,
    });
    assert.include(proxyAdded, "tool_search");
    assert.include(proxyAdded, "tool_call");
    assert.notInclude(proxyAdded, "Deva Code orchestration");

    const deferredAdded = devaAcpPromptWithInstructions({
      prompt: "Find.",
      state: { ...base, toolExposure: "deferred" },
      previousState: base,
    });
    assert.include(deferredAdded, "tool_search");
    assert.notInclude(deferredAdded, "tool_call");

    const exposureCleared = devaAcpPromptWithInstructions({
      prompt: "Cleared.",
      state: base,
      previousState: { ...base, toolExposure: "deferred-proxy" },
    });
    assert.equal(exposureCleared, "Cleared.");

    assert.equal(devaAcpPromptWithInstructions({ prompt: "  /plan", state: base }), "  /plan");
  });

  it("strips echoed Deva and legacy T3 prompt envelopes without mangling normal prose", () => {
    const wrappedAcp = devaAcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: { interactionMode: "default", hasDevaMcp: true },
    });
    assert.isTrue(startsWithDevaPromptInstructions(wrappedAcp));
    assert.equal(
      stripDevaPromptInstructions(wrappedAcp),
      "PR #123 checks failed.\nPlease fix them.",
    );

    const legacyWrapped =
      "<t3_code_instructions>\nOld rules\n</t3_code_instructions>\n\n<user_request>\nLegacy task.\n</user_request>";
    assert.isTrue(startsWithDevaPromptInstructions(legacyWrapped));
    assert.equal(stripDevaPromptInstructions(legacyWrapped), "Legacy task.");

    const wrappedWithEmbeddedClosingTag = devaAcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: { interactionMode: "default", hasDevaMcp: true },
    });
    assert.equal(
      stripDevaPromptInstructions(wrappedWithEmbeddedClosingTag),
      "A\n</user_request>\nB",
    );

    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripDevaPromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripDevaPromptInstructions(runtimeBlock), "");
    for (const legacy of ["T3", "Deva"]) {
      assert.equal(
        stripDevaPromptInstructions(
          `<runtime_info>In case you're asked: you are running in ${legacy} Code</runtime_info>`,
        ),
        "",
      );
    }

    const prose = "Why does <deva_code_instructions> show up in chat?";
    assert.isFalse(startsWithDevaPromptInstructions(prose));
    assert.equal(stripDevaPromptInstructions(prose), prose);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripDevaPromptInstructions(proseExample), proseExample);
  });

  it("injects kiokuMemoryContext for ACP agents only when non-empty and re-injects on change", () => {
    const baseState = {
      interactionMode: "default",
      hasDevaMcp: true,
    } as const;
    const withoutMemory = devaAcpPromptWithInstructions({ prompt: "Hi.", state: baseState });
    const withEmptyMemory = devaAcpPromptWithInstructions({
      prompt: "Hi.",
      state: { ...baseState, kiokuMemoryContext: "   " },
    });
    assert.equal(withEmptyMemory, withoutMemory);

    const memoryState = {
      ...baseState,
      kiokuMemoryContext: "[Kioku Memory Index]\n- fact: alpha",
    } as const;
    const withMemory = devaAcpPromptWithInstructions({ prompt: "Hi.", state: memoryState });
    assert.include(withMemory, "[Kioku Memory Index]\n- fact: alpha");
    assert.equal(
      devaAcpPromptWithInstructions({
        prompt: "Next.",
        state: memoryState,
        previousState: memoryState,
      }),
      "Next.",
    );
    const updatedMemory = devaAcpPromptWithInstructions({
      prompt: "Next.",
      state: { ...baseState, kiokuMemoryContext: "[Kioku Memory Index]\n- fact: beta" },
      previousState: memoryState,
    });
    assert.include(updatedMemory, "[Kioku Memory Index]\n- fact: beta");
    assert.notInclude(updatedMemory, DEVA_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
  });
});

import { assert, describe, it } from "@effect/vitest";

import {
  stripT3PromptInstructions,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("T3 orchestration instructions", () => {
  it("keeps html visual guidance and omits removed preview tool blocks", () => {
    const prompt = (input: { readonly orchestrationDelivered: boolean }) =>
      t3OrchestrationPrompt({
        prompt: "Render a chart.",
        hasT3Mcp: true,
        orchestrationDelivered: input.orchestrationDelivered,
      });
    assert.include(t3OrchestrationSystemPrompt(true) ?? "", "html_preview");
    assert.notInclude(t3OrchestrationSystemPrompt(true) ?? "", "preview_snapshot");
    assert.isUndefined(t3OrchestrationSystemPrompt(false));

    assert.include(
      prompt({ orchestrationDelivered: false }),
      T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim(),
    );
    assert.equal(prompt({ orchestrationDelivered: true }), "Render a chart.");
  });

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        orchestrationDelivered: true,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("includes deferred-proxy notes for ACP agents when requested", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
    } as const;
    assert.include(
      t3AcpPromptWithInstructions({ prompt: "Hi.", state }),
      "Deva Code orchestration",
    );
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(withProxy, "preview_*");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

<<<<<<< HEAD
  it("strips echoed Deva prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = t3AcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");

    const wrappedWithEmbeddedClosingTag = t3AcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripT3PromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripT3PromptInstructions(runtimeBlock), "");
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripT3PromptInstructions(proseExample), proseExample);

    const wrappedOrch = t3OrchestrationPrompt({
      prompt: "Run tests.",
      hasT3Mcp: true,
      orchestrationDelivered: false,
    });
    assert.equal(stripT3PromptInstructions(wrappedOrch), "Run tests.");

    const prose = "Why does <deva_code_instructions> show up in chat?";
    assert.equal(stripT3PromptInstructions(prose), prose);
  });

  it("injects kiokuMemoryContext for ACP agents only when non-empty and re-injects on change", () => {
    const baseState = {
      interactionMode: "default",
      hasT3Mcp: true,
    } as const;
    const withoutMemory = t3AcpPromptWithInstructions({ prompt: "Hi.", state: baseState });
    const withEmptyMemory = t3AcpPromptWithInstructions({
      prompt: "Hi.",
      state: { ...baseState, kiokuMemoryContext: "   " },
    });
    assert.equal(withEmptyMemory, withoutMemory);

    const memoryState = {
      ...baseState,
      kiokuMemoryContext: "[Kioku Memory Index]\n- fact: alpha",
    } as const;
    const withMemory = t3AcpPromptWithInstructions({ prompt: "Hi.", state: memoryState });
    assert.include(withMemory, "[Kioku Memory Index]\n- fact: alpha");
    assert.equal(
      t3AcpPromptWithInstructions({
        prompt: "Next.",
        state: memoryState,
        previousState: memoryState,
      }),
      "Next.",
    );
    const updatedMemory = t3AcpPromptWithInstructions({
      prompt: "Next.",
      state: { ...baseState, kiokuMemoryContext: "[Kioku Memory Index]\n- fact: beta" },
      previousState: memoryState,
    });
    assert.include(updatedMemory, "[Kioku Memory Index]\n- fact: beta");
  });
});

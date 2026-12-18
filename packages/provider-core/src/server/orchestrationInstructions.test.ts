import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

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
});

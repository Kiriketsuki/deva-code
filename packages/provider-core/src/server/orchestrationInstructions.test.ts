import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 browser instructions", () => {
  it("reach OpenCode and Cursor only when the session holds browser access", () => {
    const prompt = (input: {
      readonly granted: boolean;
      readonly orchestrationDelivered: boolean;
      readonly delivered: boolean;
    }) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasBrowserTools: input.granted,
        orchestrationDelivered: input.orchestrationDelivered,
        browserInstructionsDelivered: input.delivered,
      });
    const heading = "## T3 Code browser";
    const block = T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
    assert.include(t3OrchestrationSystemPrompt(true, true), block);
    assert.notInclude(t3OrchestrationSystemPrompt(true, false), heading);
    assert.isUndefined(t3OrchestrationSystemPrompt(false, true));

    assert.include(
      prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
      block,
    );
    assert.notInclude(
      prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
      heading,
    );

    const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
    assert.include(late, block);
    assert.notInclude(late, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(
      prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
      "Check the login screen.",
    );
  });

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when browser access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasBrowserTools: false,
    } as const;
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = t3AcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## T3 Code browser"), hasBrowserTools);
      assert.equal(
        t3AcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        t3AcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## T3 Code browser",
      );
    }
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
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});

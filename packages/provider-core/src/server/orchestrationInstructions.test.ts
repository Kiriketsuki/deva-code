import { assert, describe, it } from "@effect/vitest";

import {
  buildDevaOrchestrationSections,
  DEVA_CODE_ORCHESTRATION_INSTRUCTIONS,
  DEVA_ORCHESTRATION_SECTION_MAX_BYTES,
  devaAcpPromptWithInstructions,
  devaCodeOrchestrationSections,
  devaOrchestrationPrompt,
  devaOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("Deva orchestration instructions", () => {
  it("keeps html visual guidance and omits removed preview tool blocks", () => {
    const prompt = (input: { readonly orchestrationDelivered: boolean }) =>
      devaOrchestrationPrompt({
        prompt: "Render a chart.",
        hasDevaMcp: true,
        orchestrationDelivered: input.orchestrationDelivered,
      });
    assert.include(devaOrchestrationSystemPrompt(true) ?? "", "html_preview");
    assert.notInclude(devaOrchestrationSystemPrompt(true) ?? "", "preview_snapshot");
    assert.isUndefined(devaOrchestrationSystemPrompt(false));

    assert.include(
      prompt({ orchestrationDelivered: false }),
      DEVA_CODE_ORCHESTRATION_INSTRUCTIONS.trim(),
    );
    assert.equal(prompt({ orchestrationDelivered: true }), "Render a chart.");
  });

  it("sends a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      devaOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasDevaMcp: true,
        orchestrationDelivered: true,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), DEVA_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("builds modular sections strictly under the 4,000-byte Codex cap", () => {
    for (const nativeSubagents of [true, false]) {
      for (const nativeToolHint of [undefined, "claude", "codex"] as const) {
        const sections = buildDevaOrchestrationSections(nativeSubagents, {
          themeRouting: true,
          widgetRouting: true,
          ...(nativeToolHint === undefined ? {} : { nativeToolHint }),
        });
        assert.deepEqual(
          sections.map((section) => section.id),
          ["delegation", "threads", "visuals", "provenance"],
        );
        for (const section of sections) {
          const bytes = Buffer.byteLength(section.content, "utf8");
          assert.isAtMost(
            bytes,
            DEVA_ORCHESTRATION_SECTION_MAX_BYTES,
            `section ${section.id} exceeded ${DEVA_ORCHESTRATION_SECTION_MAX_BYTES} bytes (${bytes})`,
          );
        }
      }
    }
  });

  it("scopes native subagent hints to each provider capability", () => {
    const claude = devaCodeOrchestrationSections(true, { nativeToolHint: "claude" })[0]!;
    const codex = devaCodeOrchestrationSections(true, { nativeToolHint: "codex" })[0]!;
    const generic = devaCodeOrchestrationSections(true)[0]!;
    const delegateOnly = devaCodeOrchestrationSections(false)[0]!;

    assert.include(claude, "`Agent`");
    assert.notInclude(claude, "`spawn_agent`");
    assert.include(codex, "`spawn_agent`");
    assert.notInclude(codex, "`Agent`");
    assert.notInclude(generic, "`Agent`");
    assert.notInclude(generic, "`spawn_agent`");
    assert.include(delegateOnly, "Use `delegate_task` for subagents");
    assert.notInclude(delegateOnly, "`Agent`");
    assert.notInclude(delegateOnly, "`spawn_agent`");
  });

  it("allows explicit standalone thread briefs without breaking default routing", () => {
    const threads = devaCodeOrchestrationSections(true)[1]!;
    assert.include(threads, "or your brief directs standalone threads");
    assert.include(threads, '"Subagent", "delegate", and "parallel" never mean one.');
  });

  it("injects full ACP instructions first and minimal deltas on state changes", () => {
    const state = {
      interactionMode: "default",
      hasDevaMcp: true,
      nativeSubagents: false,
    } as const;
    const first = devaAcpPromptWithInstructions({ prompt: "Hi.", state });
    assert.include(first, "Deva Code orchestration");
    assert.include(first, "Use `delegate_task` for subagents");
    assert.notInclude(first, "`Agent`");
    assert.notInclude(first, "`spawn_agent`");
    assert.equal(
      devaAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );

    const modeDelta = devaAcpPromptWithInstructions({
      prompt: "Plan it.",
      state: { ...state, interactionMode: "plan" },
      previousState: state,
    });
    assert.include(modeDelta, "Deva Code interaction mode: Plan");
    assert.notInclude(modeDelta, "Deva Code orchestration");
    assert.notInclude(modeDelta, "ACP fallback");

    const noMcp = { interactionMode: "default", hasDevaMcp: false } as const;
    const mcpAdded = devaAcpPromptWithInstructions({
      prompt: "Now use tools.",
      state: { ...state, toolExposure: "deferred-proxy" },
      previousState: noMcp,
    });
    assert.notInclude(mcpAdded, "Deva Code interaction mode:");
    assert.include(mcpAdded, "Deva Code orchestration");
    assert.include(mcpAdded, "tool_call({ name, arguments })");

    const proxyAdded = devaAcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
      previousState: state,
    });
    assert.include(proxyAdded, "including `delegate_task`");
    assert.include(proxyAdded, "tool_call({ name, arguments })");
    assert.notInclude(proxyAdded, "Deva Code orchestration");
    assert.notInclude(proxyAdded, "Deva Code interaction mode:");
    assert.notInclude(proxyAdded, "preview_*");
    assert.notInclude(first, "tool_call(");
    assert.equal(devaAcpPromptWithInstructions({ prompt: "/help", state }), "/help");
  });
});

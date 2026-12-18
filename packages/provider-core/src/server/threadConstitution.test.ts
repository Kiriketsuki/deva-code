import { describe, it, expect } from "vite-plus/test";
import { renderThreadConstitutionPrompt } from "@deva/contracts";

import {
  devaAcpPromptWithInstructions,
  wrapThreadConstitutionBlock,
  type DevaAcpInstructionState,
} from "./orchestrationInstructions.ts";
import type { ProviderThreadConstitutionInput } from "./ProviderAdapter.ts";

function makeProviderConstitution(
  revision: number,
  role: ProviderThreadConstitutionInput["role"],
  threadDoc: string,
  cleared?: boolean,
): ProviderThreadConstitutionInput {
  if (cleared) {
    return {
      role: "none",
      revision,
      renderedText: "",
      sections: [],
      truncated: false,
      cleared: true,
    };
  }
  const rendered = renderThreadConstitutionPrompt({ role, threadDoc });
  return {
    role,
    revision,
    renderedText: rendered.text,
    sections: rendered.sections,
    truncated: rendered.truncated,
  };
}

describe("threadConstitution provider-core helpers", () => {
  it("wraps active and cleared thread constitutions in <deva_thread_constitution>", () => {
    const active = makeProviderConstitution(1, "build", "Stay on branch feature/26.");
    const wrapped = wrapThreadConstitutionBlock(active);
    expect(wrapped).toContain('<deva_thread_constitution revision="1" role="build">');
    expect(wrapped).toContain("Stay on branch feature/26.");
    expect(wrapped).toContain("</deva_thread_constitution>");

    const cleared = makeProviderConstitution(2, "none", "", true);
    const wrappedCleared = wrapThreadConstitutionBlock(cleared);
    expect(wrappedCleared).toContain(
      '<deva_thread_constitution revision="2" role="none" cleared="true">',
    );
    expect(wrappedCleared).toContain("previous thread constitution was cleared");
  });

  it("injects ACP constitution on turn 1, skips unchanged turns, re-injects on revision change and post-compaction, and preserves leading / slash commands", () => {
    const rev1 = makeProviderConstitution(1, "review", "Read-only review.");
    const state1: DevaAcpInstructionState = {
      interactionMode: "default",
      hasDevaMcp: true,
      constitutionRevision: 1,
    };

    // Turn 1: initial inject includes both base instructions and constitution
    const turn1 = devaAcpPromptWithInstructions({
      prompt: "Check the diff",
      state: state1,
      constitutionBlock: wrapThreadConstitutionBlock(rev1),
    });
    expect(turn1).toContain("<deva_code_instructions>");
    expect(turn1).toContain('<deva_thread_constitution revision="1" role="review">');
    expect(turn1).toContain("Read-only review.");
    expect(turn1).toContain("<user_request>\nCheck the diff\n</user_request>");

    // Turn 2: unchanged revision -> no re-injection
    const turn2 = devaAcpPromptWithInstructions({
      prompt: "Follow up question",
      state: state1,
      previousState: state1,
      constitutionBlock: wrapThreadConstitutionBlock(rev1),
    });
    expect(turn2).toBe("Follow up question");

    // Turn 3: leading slash command must stay untouched even when revision changed
    const rev2 = makeProviderConstitution(2, "fix", "Apply minimal fix.");
    const state2: DevaAcpInstructionState = {
      ...state1,
      constitutionRevision: 2,
    };
    const slashTurn = devaAcpPromptWithInstructions({
      prompt: "  /compact keep review notes",
      state: state2,
      previousState: state1,
      constitutionBlock: wrapThreadConstitutionBlock(rev2),
    });
    expect(slashTurn).toBe("  /compact keep review notes");

    // Turn 4: mid-thread revision change -> re-injects constitution delta on next turn
    const turn4 = devaAcpPromptWithInstructions({
      prompt: "Now fix the bug",
      state: state2,
      previousState: state1,
      constitutionBlock: wrapThreadConstitutionBlock(rev2),
    });
    expect(turn4).not.toContain("<deva_code_instructions>");
    expect(turn4).toContain('<deva_thread_constitution revision="2" role="fix">');
    expect(turn4).toContain("Apply minimal fix.");
    expect(turn4).toContain("<user_request>\nNow fix the bug\n</user_request>");

    // Turn 5: post-compaction (previousState cleared) -> re-injects both base and latest constitution
    const turn5 = devaAcpPromptWithInstructions({
      prompt: "Continue after compaction",
      state: state2,
      constitutionBlock: wrapThreadConstitutionBlock(rev2),
    });
    expect(turn5).toContain("<deva_code_instructions>");
    expect(turn5).toContain('<deva_thread_constitution revision="2" role="fix">');
    expect(turn5).toContain("Apply minimal fix.");
  });
});

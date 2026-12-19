import { describe, it, expect } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  THREAD_CONSTITUTION_SOFT_WARN_BYTES,
  THREAD_ROLE_IDS,
  THREAD_ROLE_PRESETS,
  ThreadConstitution,
  ThreadConstitutionSummary,
  ThreadConstitutionUpdateInput,
  ThreadId,
  hasActiveThreadConstitution,
  renderThreadConstitutionPrompt,
  summarizeThreadConstitution,
  utf8ByteLength,
} from "./index.ts";

const decodeConstitution = Schema.decodeSync(ThreadConstitution);
const decodeSummary = Schema.decodeSync(ThreadConstitutionSummary);
const decodeUpdateInput = Schema.decodeSync(ThreadConstitutionUpdateInput);

describe("threadConstitution contracts", () => {
  it("defines all 13 built-in roles with concise presets under 700 UTF-8 bytes", () => {
    expect(THREAD_ROLE_IDS).toEqual([
      "none",
      "owner",
      "orch",
      "build",
      "fix",
      "test",
      "review",
      "diagnose",
      "plan",
      "research",
      "ops",
      "scratch",
      "custom",
    ]);

    for (const roleId of THREAD_ROLE_IDS) {
      const preset = THREAD_ROLE_PRESETS[roleId];
      expect(preset.id).toBe(roleId);
      expect(preset.description.length).toBeGreaterThan(0);
      expect(utf8ByteLength(preset.defaultPrompt)).toBeLessThan(700);
    }

    expect(THREAD_ROLE_PRESETS.none.titlePrefix).toBe("");
    expect(THREAD_ROLE_PRESETS.custom.titlePrefix).toBe("");
    expect(THREAD_ROLE_PRESETS.owner.titlePrefix).toBe("Owner:");
    expect(THREAD_ROLE_PRESETS.orch.titlePrefix).toBe("Orch:");
    expect(THREAD_ROLE_PRESETS.build.titlePrefix).toBe("Build:");
    expect(THREAD_ROLE_PRESETS.review.authority.canWrite).toBe(false);
    expect(THREAD_ROLE_PRESETS.owner.authority.canMerge).toBe(true);
    expect(THREAD_ROLE_PRESETS.orch.authority.canCoordinate).toBe(true);
  });

  it("treats none + empty threadDoc as inactive and renders empty output", () => {
    const empty = { role: "none" as const, threadDoc: "   \n  " };
    expect(hasActiveThreadConstitution(empty)).toBe(false);

    const rendered = renderThreadConstitutionPrompt(empty);
    expect(rendered).toEqual({
      text: "",
      sections: [],
      byteLength: 0,
      truncated: false,
      overSoftLimit: false,
    });
  });

  it("renders role preset + threadDoc and flags overSoftLimit past 3,200 bytes", () => {
    const doc = "Rule line.\n".repeat(400);
    const rendered = renderThreadConstitutionPrompt({
      role: "build",
      threadDoc: doc,
    });
    expect(rendered.text).toContain("## Thread Role: Build");
    expect(rendered.text).toContain("## Thread Constitution");
    expect(rendered.byteLength).toBeGreaterThan(THREAD_CONSTITUTION_SOFT_WARN_BYTES);
    expect(rendered.overSoftLimit).toBe(true);
    expect(rendered.truncated).toBe(false);
    expect(rendered.sections.length).toBeGreaterThanOrEqual(2);
    for (const section of rendered.sections) {
      expect(utf8ByteLength(section)).toBeLessThanOrEqual(
        THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
      );
    }
  });

  it("splits multi-byte UTF-8 and surrogate pairs cleanly under 4,000 bytes per section", () => {
    // 4-byte emoji + 3-byte CJK in one unbroken line exceeding 4,000 UTF-8 bytes
    const unbroken = "🚀日本語".repeat(700);
    const rendered = renderThreadConstitutionPrompt({
      role: "custom",
      rolePresetOverrides: { customLabel: "Unicode Specialist" },
      threadDoc: unbroken,
    });

    expect(rendered.sections.length).toBeGreaterThanOrEqual(2);
    for (const section of rendered.sections) {
      const bytes = utf8ByteLength(section);
      expect(bytes).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES);
      // Verify no lone surrogates were produced during splitting
      expect(section.isWellFormed()).toBe(true);
    }
  });

  it("deterministically truncates constitutions exceeding 16,000 UTF-8 bytes", () => {
    const hugeDoc = "🚀 Constraint paragraph with safety checks.\n\n".repeat(600);
    const rendered = renderThreadConstitutionPrompt({
      role: "review",
      threadDoc: hugeDoc,
    });

    expect(rendered.truncated).toBe(true);
    expect(rendered.overSoftLimit).toBe(true);
    expect(rendered.byteLength).toBeLessThanOrEqual(THREAD_CONSTITUTION_HARD_MAX_BYTES);
    expect(rendered.text).toContain(
      `[Thread constitution truncated at ${THREAD_CONSTITUTION_HARD_MAX_BYTES} bytes]`,
    );
    expect(rendered.text.isWellFormed()).toBe(true);
    for (const section of rendered.sections) {
      expect(utf8ByteLength(section)).toBeLessThanOrEqual(
        THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
      );
      expect(section.isWellFormed()).toBe(true);
    }
  });

  it("summarizes constitutions without exposing threadDoc and validates schemas", () => {
    const constitution = decodeConstitution({
      threadId: ThreadId.make("thread-1"),
      role: "custom",
      rolePresetOverrides: { customLabel: "Release Lead" },
      threadDoc: "Never push without checks.",
      revision: 3,
      updatedAt: "2026-12-19T00:00:00.000Z",
    });

    const summary = summarizeThreadConstitution(constitution);
    expect(decodeSummary(summary)).toEqual({
      role: "custom",
      revision: 3,
      hasThreadDoc: true,
      customLabel: "Release Lead",
    });
    expect("threadDoc" in summary).toBe(false);

    const updateInput = decodeUpdateInput({
      threadId: "thread-1",
      role: "fix",
      expectedRevision: 3,
    });
    expect(updateInput.expectedRevision).toBe(3);
  });
});

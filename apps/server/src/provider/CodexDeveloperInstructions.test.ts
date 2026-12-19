import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import { renderThreadConstitutionPrompt } from "@deva/contracts";

import {
  buildCodexAdditionalContext,
  buildCodexConstitutionContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{}, { nativeSubagents: true }, { nativeSubagents: false }, { homeWidgets: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });

  it("emits numbered kind:'application' constitution sections strictly under 4,000 UTF-8 bytes and drops them when cleared", () => {
    const rendered = renderThreadConstitutionPrompt({
      threadRole: "worker",
      stakeholders: [],
      mainMergeGrant: null,
      promptSnapshot: "",
      threadDoc: "Section rule 🚀日本語.\n\n".repeat(350),
    });
    const context = buildCodexAdditionalContext({ model: "gpt-5-codex" }, true, {
      threadRole: "worker",
      revision: 1,
      renderedText: rendered.text,
      authorityHeader: rendered.authorityHeader,
      sections: rendered.sections,
      truncated: rendered.truncated,
    });

    const constitutionKeys = Object.keys(context).filter((k) =>
      k.startsWith("deva_code_constitution_"),
    );
    NodeAssert.ok(constitutionKeys.length >= 2);
    NodeAssert.equal(constitutionKeys[0], "deva_code_constitution_01");
    NodeAssert.equal(constitutionKeys[1], "deva_code_constitution_02");
    // The locked authority header stays whole and first.
    NodeAssert.equal(context["deva_code_constitution_01"]!.value, rendered.authorityHeader);
    for (const key of constitutionKeys) {
      const entry = context[key]!;
      NodeAssert.equal(entry.kind, "application");
      const bytes = Buffer.byteLength(entry.value, "utf8");
      NodeAssert.ok(
        bytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
        `${key} exceeded 4,000 bytes: ${bytes}`,
      );
    }

    // Cleared constitution produces no entries
    const cleared = buildCodexConstitutionContext({
      threadRole: "none",
      revision: 2,
      renderedText: "",
      authorityHeader: "",
      sections: [],
      truncated: false,
      cleared: true,
    });
    NodeAssert.deepEqual(cleared, {});
  });

  it("defensively splits oversized raw sections passed directly to buildCodexConstitutionContext under 4,000 UTF-8 bytes", () => {
    const oversizedSection = "Direct caller rule 🚀日本語.\n".repeat(350);
    NodeAssert.ok(
      Buffer.byteLength(oversizedSection, "utf8") > CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
    );

    const context = buildCodexConstitutionContext({
      threadRole: "worker",
      revision: 1,
      renderedText: oversizedSection,
      authorityHeader: "",
      sections: [oversizedSection],
      truncated: false,
    });

    const keys = Object.keys(context);
    NodeAssert.ok(keys.length >= 2);
    for (const key of keys) {
      const entry = context[key]!;
      NodeAssert.equal(entry.kind, "application");
      const bytes = Buffer.byteLength(entry.value, "utf8");
      NodeAssert.ok(
        bytes <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
        `${key} exceeded 4,000 bytes: ${bytes}`,
      );
    }
  });
});

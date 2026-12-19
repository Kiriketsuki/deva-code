import { describe, expect, it } from "@effect/vitest";

import {
  agentName,
  cleanText,
  hasValidEvidenceList,
  isInvisibleChar,
  observationRefusal,
} from "./kiokuGate.ts";

describe("kiokuGate", () => {
  it("strips Unicode Cf and DEFAULT_IGNORABLE code points including NFKC-produced invisibles", () => {
    expect(isInvisibleChar("\u200b")).toBe(true);
    expect(isInvisibleChar("\ufeff")).toBe(true);
    expect(isInvisibleChar("\u00ad")).toBe(true);
    expect(isInvisibleChar("\u3164")).toBe(true);
    expect(isInvisibleChar("\uffa0")).toBe(true);
    expect(isInvisibleChar("\u{1bca0}")).toBe(true);
    expect(isInvisibleChar("\u{1d175}")).toBe(true);
    expect(isInvisibleChar("\u{e0041}")).toBe(true);
    expect(isInvisibleChar("a")).toBe(false);

    // U+FFA0 NFKC-normalizes to U+3164; both passes must leave empty string.
    expect(cleanText("\uffa0\u200b\u202e\ufeff\u{e0020}  ")).toBe("");
    // Full-width ASCII normalizes cleanly via NFKC.
    expect(cleanText("  \u200bＣｌａｕｄｅ\u00ad  ")).toBe("Claude");
  });

  it("extracts normalized agent name before @", () => {
    expect(agentName("Claude@dev-laptop")).toBe("claude");
    expect(agentName("  \u200bCLAUDE\ufeff@other-host  ")).toBe("claude");
    expect(agentName("ＣＯＤＥＸ@box")).toBe("codex");
    expect(agentName("\u200b\u3164@host")).toBe("");
  });

  it("refuses blank judge, blank evidence, or judge matching author", () => {
    expect(observationRefusal("claude@a", "   ", "passed 3/3")).toBe("the judge is blank");
    expect(observationRefusal("claude@a", "\u200b\uffa0@box", "passed 3/3")).toBe(
      "the judge is blank",
    );
    expect(observationRefusal("claude@a", "codex@a", " \u200b\u{e0001} ")).toBe(
      "the evidence is blank",
    );
    expect(observationRefusal("claude@host-a", "CLAUDE\u200b@host-b", "vitest green")).toContain(
      "is the author",
    );
    expect(observationRefusal("claude@host-a", "codex@host-a", "vp test run passed")).toBeNull();
  });

  it("validates Sirke evidence lists against blank and invisible-only entries", () => {
    expect(hasValidEvidenceList([])).toBe(false);
    expect(hasValidEvidenceList(["   "])).toBe(false);
    expect(hasValidEvidenceList(["valid", "\u200b\ufeff"])).toBe(false);
    expect(hasValidEvidenceList(["vp test run passed (12/12)"])).toBe(true);
  });
});

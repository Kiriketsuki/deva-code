import { splitThreadConstitutionSections } from "@deva/contracts";
import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@deva/provider-core/server/runtimeInstructions";
import type { ProviderThreadConstitutionInput } from "@deva/provider-core/server/ProviderAdapter";

import { devaCodeOrchestrationSections } from "@deva/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;
const CODEX_KIOKU_MEMORY_MAX_BYTES = 3_600;

export interface DevaCodeToolAvailability {
  readonly nativeSubagents?: boolean;
  readonly homeWidgets?: boolean;
  readonly kiokuMemoryContext?: string | undefined;
}

const normalizeAvailability = (
  availability: boolean | DevaCodeToolAvailability,
): DevaCodeToolAvailability => (typeof availability === "boolean" ? {} : availability);

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffix = "\n…(truncated)";
  const targetBytes = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  // Iterate code points so truncation never splits a surrogate pair or multi-byte UTF-8 sequence.
  let out = "";
  let used = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (used + chBytes > targetBytes) break;
    out += ch;
    used += chBytes;
  }
  return out.trimEnd() + suffix;
}

export interface CodexRuntimeInfo {
  readonly model: string;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

export function buildCodexConstitutionContext(
  constitution: ProviderThreadConstitutionInput | undefined,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  if (
    constitution === undefined ||
    constitution.cleared === true ||
    constitution.sections.length === 0
  ) {
    return {};
  }
  const boundedSections = constitution.sections.flatMap((section) =>
    splitThreadConstitutionSections(section, CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES),
  );
  if (boundedSections.length === 0) {
    return {};
  }
  return Object.fromEntries(
    boundedSections.map((section, index) => [
      `deva_code_constitution_${String(index + 1).padStart(2, "0")}`,
      { kind: "application" as const, value: section },
    ]),
  );
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | DevaCodeToolAvailability = true,
  threadConstitution?: ProviderThreadConstitutionInput,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  const availability = normalizeAvailability(toolsAvailable);
  const kiokuMemory =
    typeof availability.kiokuMemoryContext === "string" &&
    availability.kiokuMemoryContext.trim().length > 0
      ? truncateUtf8Bytes(availability.kiokuMemoryContext.trim(), CODEX_KIOKU_MEMORY_MAX_BYTES)
      : undefined;
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...Object.fromEntries(
      devaCodeOrchestrationSections({ nativeSubagents: availability.nativeSubagents }).map(
        (section, index) => [
          `deva_code_orchestration_${String(index + 1).padStart(2, "0")}`,
          { kind: "application" as const, value: section },
        ],
      ),
    ),
    deva_code_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({ harness: "Codex", ...runtime }),
    },
    ...(kiokuMemory === undefined
      ? {}
      : {
          deva_code_kioku_memory: {
            kind: "application" as const,
            value: kiokuMemory,
          },
        }),
    ...buildCodexConstitutionContext(threadConstitution),
  };
}

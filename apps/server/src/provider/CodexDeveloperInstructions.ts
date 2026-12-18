import { splitThreadConstitutionSections } from "@deva/contracts";
import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@deva/provider-core/server/runtimeInstructions";
import type { ProviderThreadConstitutionInput } from "@deva/provider-core/server/ProviderAdapter";

import { devaCodeOrchestrationSections } from "@deva/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

export interface T3CodeToolAvailability {
  readonly nativeSubagents?: boolean;
  readonly homeWidgets?: boolean;
}

const normalizeAvailability = (
  availability: boolean | T3CodeToolAvailability,
): T3CodeToolAvailability => (typeof availability === "boolean" ? {} : availability);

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
  toolsAvailable: boolean | T3CodeToolAvailability = true,
  threadConstitution?: ProviderThreadConstitutionInput,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  const availability = normalizeAvailability(toolsAvailable);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  return {
    ...Object.fromEntries(
      devaCodeOrchestrationSections(availability.nativeSubagents, {
        themeRouting: true,
        widgetRouting: availability.homeWidgets === true,
        nativeToolHint: "codex",
      }).map((section, index) => [
        `deva_code_orchestration_${String(index + 1).padStart(2, "0")}`,
        { kind: "application" as const, value: section },
      ]),
    ),
    deva_code_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({ harness: "Codex", ...runtime }),
    },
    ...buildCodexConstitutionContext(threadConstitution),
  };
}

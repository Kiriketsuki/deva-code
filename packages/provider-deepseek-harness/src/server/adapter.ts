import { ProviderDriverKind } from "@deva/contracts";
import { AcpRegistrySettings, resolveLocalShim } from "@deva/provider-acp-registry/settings";
import type { LocalAcpFlavor } from "@deva/provider-acp-registry/server";
import { findModelConfigOption } from "@deva/provider-acp/server/runtimeModel";
import { flattenSelectChoices } from "@deva/provider-acp/server/sessionConfig";
import { tokenizeCliArgs } from "@deva/shared/cliArgs";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { DeepSeekHarnessSettings } from "../settings.ts";
import { deepSeekUsage } from "./usage.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
export function toAcpSettings(settings: DeepSeekHarnessSettings): AcpRegistrySettings {
  return {
    ...decodeSettings({
      enabled: settings.enabled,
      source: "local",
      commandPath: settings.binaryPath,
      commandArgs: ["acp", ...tokenizeCliArgs(settings.launchArgs)],
      customModels: settings.customModels,
    }),
    [resolveLocalShim]: true,
  };
}

// Harness config selects use opaque [provider, model] values. Older agents expose plain IDs.
export function harnessModelValue(model: string, values: readonly string[]) {
  if (values.includes(model) || !values.some((value) => value.startsWith("["))) return model;
  const separator = model.indexOf("/");
  const route =
    separator < 0
      ? ["deepseek-official", model]
      : [model.slice(0, separator), model.slice(separator + 1)];
  return JSON.stringify(route);
}

export const deepSeekFlavor = {
  driver: ProviderDriverKind.make("deepseekHarness"),
  reportsPerTurnPromptUsage: true,
  extractPromptUsage: deepSeekUsage,
  applyModelSelection: Effect.fn("DeepSeekHarness.applyModelSelection")(function* ({
    runtime,
    modelSelection,
    startResult,
  }) {
    const model = modelSelection.model;
    if (!model || model === "default") return;
    const option = findModelConfigOption(yield* runtime.getConfigOptions);
    if (option) {
      const value = harnessModelValue(
        model,
        flattenSelectChoices(option.options).map((choice) => choice.value),
      );
      if (option.currentValue !== value)
        yield* runtime.setConfigOption(option.id, value, { allowUnlistedValue: true });
      return value;
    }
    const models = startResult.sessionSetupResult.models;
    if (models && models.currentModelId !== model) yield* runtime.setSessionModel(model);
    return model;
  }),
} satisfies LocalAcpFlavor;

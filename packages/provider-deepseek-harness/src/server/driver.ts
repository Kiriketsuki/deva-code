import {
  LocalAcpDriver,
  type AcpRegistryDriverEnv,
} from "@deva/provider-acp-registry/server/driver";
import type { ProviderDriver } from "@deva/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { DeepSeekHarnessSettings } from "../settings.ts";
import { deepSeekFlavor, toAcpSettings } from "./adapter.ts";
import { harnessSnapshot, probeVersion } from "./status.ts";
import { deepSeekUsageReader, makeTurnUsageReader, type UsageEnv } from "./usage.ts";

const decodeSettings = Schema.decodeSync(DeepSeekHarnessSettings);
export const DeepSeekHarnessDriver: ProviderDriver<
  DeepSeekHarnessSettings,
  AcpRegistryDriverEnv,
  UsageEnv
> = {
  driverKind: deepSeekFlavor.driver,
  metadata: { displayName: "DeepSeek Harness", supportsMultipleInstances: true },
  usage: deepSeekUsageReader,
  configSchema: DeepSeekHarnessSettings,
  defaultConfig: () => decodeSettings({}),
  create: Effect.fn("DeepSeekHarnessDriver.create")(function* (input) {
    const { config } = input;
    const apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
    const environment = [...input.environment];
    if (apiKey) environment.push({ name: "DEEPSEEK_API_KEY", value: apiKey, sensitive: true });
    const instance = yield* LocalAcpDriver.create({
      ...input,
      config: toAcpSettings(config),
      environment,
      flavor: { ...deepSeekFlavor, readTurnUsage: yield* makeTurnUsageReader(input) },
      isolateProbeHistory: true,
      probeVersion: (env) => probeVersion(config.binaryPath, env),
    });
    const { snapshot } = instance;
    return {
      ...instance,
      snapshot: {
        ...snapshot,
        getSnapshot: Effect.map(snapshot.getSnapshot, harnessSnapshot),
        refresh: Effect.map(snapshot.refresh, harnessSnapshot),
        streamChanges: Stream.map(snapshot.streamChanges, harnessSnapshot),
      },
    };
  }),
};

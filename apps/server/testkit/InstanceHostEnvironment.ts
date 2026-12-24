import { ProviderInstanceId, type ProviderInstanceConfig } from "@deva/contracts";
import type { AnyProviderDriver, ProviderInstance } from "@deva/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@deva/provider-core/server/instanceEnvironment";
import * as SecretResolver from "@deva/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { makeProviderInstanceRegistry } from "../src/provider/ProviderInstanceRegistry.ts";

/** The server environment, and the merged process environment, a driver of `entry` starts with. */
export const instanceHostEnvironment = Effect.fn("InstanceHostEnvironment.read")(function* (
  entry: ProviderInstanceConfig,
  server: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = "linux",
) {
  const instanceId = ProviderInstanceId.make("login_probe");
  const seen: Array<{ readonly host: NodeJS.ProcessEnv; readonly process: NodeJS.ProcessEnv }> = [];
  const driver: AnyProviderDriver = {
    driverKind: entry.driver,
    metadata: { displayName: "Login probe" },
    configSchema: Schema.Unknown,
    defaultConfig: () => ({}),
    create: (input) =>
      Effect.gen(function* () {
        const host = yield* HostProcess.Environment;
        seen.push({
          host,
          process: yield* mergeProviderInstanceEnvironment(input.environment, host),
        });
        return { instanceId: input.instanceId, enabled: input.enabled } as ProviderInstance;
      }),
  };
  yield* makeProviderInstanceRegistry({
    drivers: [driver],
    configMap: { [instanceId]: entry },
  }).pipe(
    Effect.provideService(SecretResolver.SecretResolver, {
      label: (provider) => Effect.succeed(provider),
      read: (references) => Effect.succeed(references.map(() => undefined)),
      invalidate: () => Effect.void,
    }),
    Effect.provideService(HostProcess.Environment, server),
    Effect.provideService(HostProcess.Platform, platform),
  );
  const [first] = seen;
  if (first === undefined) return yield* Effect.die("The registry did not create the instance.");
  return first;
});

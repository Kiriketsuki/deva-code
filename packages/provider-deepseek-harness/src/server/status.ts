import type { ServerProvider } from "@deva/contracts";
import { createModelCapabilities } from "@deva/shared/model";
import { resolveSpawnCommand } from "@deva/shared/shell";
import {
  parseCliVersionResult,
  providerProbeEnvironment,
  spawnAndCollect,
} from "@deva/provider-core/server/snapshotProbe";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";

export const probeVersion = Effect.fn("DeepSeekHarness.probeVersion")(function* (
  command: string,
  environment: NodeJS.ProcessEnv,
) {
  const env = providerProbeEnvironment(environment);
  const resolved = yield* resolveSpawnCommand(command, ["--version"], { env });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(resolved.command, resolved.args, {
      env,
      shell: resolved.shell,
      extendEnv: false,
    }),
  ).pipe(
    Effect.scoped,
    Effect.timeout("5 seconds"),
    Effect.map((result) => (result.code === 0 ? parseCliVersionResult(result) : null)),
    Effect.orElseSucceed(() => null),
  );
});

const builtins = [
  ["deepseek-reasoner", "DeepSeek Reasoner"],
  ["deepseek-chat", "DeepSeek Chat"],
] as const;
export function harnessSnapshot(snapshot: ServerProvider): ServerProvider {
  const models = snapshot.models.filter((model) => model.slug !== "default");
  const fallback = snapshot.models.find((model) => model.slug === "default");
  const extras = builtins.flatMap(([slug, name]) =>
    models.some((model) => model.slug === slug)
      ? []
      : [
          {
            slug,
            name,
            isCustom: false,
            capabilities:
              fallback?.capabilities ?? createModelCapabilities({ optionDescriptors: [] }),
          },
        ],
  );
  return {
    ...snapshot,
    models: [...models, ...extras],
    ...(!snapshot.enabled
      ? { message: "DeepSeek Harness is disabled." }
      : !snapshot.installed
        ? { message: "DeepSeek Harness is unavailable. Check the dsh binary path." }
        : {}),
  };
}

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
import { rateModel } from "./usage.ts";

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
  const covered = new Set<string>();
  let fallback = snapshot.models.find((model) => model.slug === "default")?.capabilities;
  for (const model of models) {
    const id = rateModel(model.slug);
    covered.add(id);
    if (
      !model.isCustom &&
      id.startsWith("deepseek-") &&
      model.capabilities?.optionDescriptors?.length
    ) {
      fallback ??= model.capabilities;
    }
  }
  for (const [slug, name] of builtins) {
    if (covered.has(slug)) continue;
    models.push({
      slug,
      name,
      isCustom: false,
      capabilities: fallback ?? createModelCapabilities({ optionDescriptors: [] }),
    });
  }
  return {
    ...snapshot,
    models,
    ...(!snapshot.enabled
      ? { message: "DeepSeek Harness is disabled." }
      : !snapshot.installed
        ? { message: "DeepSeek Harness is unavailable. Check the dsh binary path." }
        : {}),
  };
}

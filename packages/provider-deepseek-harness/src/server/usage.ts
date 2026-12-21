import * as NodeZlib from "node:zlib";
import * as NodeStream from "@effect/platform-node/NodeStream";
import type { LocalAcpFlavor } from "@deva/provider-acp-registry/server";
import type { ProviderDriverCreateInput } from "@deva/provider-core/server/driver";
import * as ProviderHost from "@deva/provider-core/server/ProviderHost";
import { mergeProviderInstanceEnvironment } from "@deva/provider-core/server/instanceEnvironment";
import { type ProviderUsageReader, type UsageRecord } from "@deva/provider-core/server/usage";
import * as HostProcess from "@deva/shared/HostProcess";
import type { Usage } from "effect-acp/compat";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { DeepSeekHarnessSettings } from "../settings.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function deepSeekUsage(meta: unknown): Usage | undefined {
  if (!isRecord(meta)) return;
  const data = isRecord(meta.usage) ? meta.usage : meta;
  const cachedReadTokens = count(
    data.prompt_cache_hit_tokens ?? data.cachedReadTokens ?? data.cacheReadTokens,
  );
  const cachedWriteTokens = count(data.cacheWriteTokens ?? data.cachedWriteTokens);
  const miss = count(data.prompt_cache_miss_tokens);
  const input = count(data.inputTokens);
  const outputTokens = count(data.completion_tokens ?? data.outputTokens);
  const details = data.completion_tokens_details;
  const thoughtTokens = count(
    data.reasoningTokens ??
      data.thoughtTokens ??
      (isRecord(details) ? details.reasoning_tokens : undefined),
  );
  // Harness log input excludes cache reads and writes. ACP and the DeepSeek API include them.
  const cached = (cachedReadTokens ?? 0) + (cachedWriteTokens ?? 0);
  const inputTokens =
    count(data.prompt_tokens) ??
    (miss !== undefined
      ? miss + cached
      : input === undefined
        ? undefined
        : input + ("cacheReadTokens" in data || "cacheWriteTokens" in data ? cached : 0));
  if (
    inputTokens === undefined ||
    outputTokens === undefined ||
    cached > inputTokens ||
    (miss !== undefined && miss + cached !== inputTokens) ||
    (thoughtTokens ?? 0) > outputTokens
  )
    return;
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ...(cachedReadTokens === undefined ? {} : { cachedReadTokens }),
    ...(cachedWriteTokens === undefined ? {} : { cachedWriteTokens }),
    ...(thoughtTokens === undefined ? {} : { thoughtTokens }),
  };
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export function harnessRoute(model: string) {
  if (!model.trimStart().startsWith("[")) return undefined;
  const route = parseJson(model);
  return Array.isArray(route) && typeof route[0] === "string" && typeof route[1] === "string"
    ? ([route[0], route[1]] as const)
    : undefined;
}

export function rateModel(model: string) {
  return harnessRoute(model)?.[1] ?? model.replace(/^deepseek-official\//, "");
}

const Receipt = Schema.Struct({
  sessionId: Schema.String,
  model: Schema.String,
  time: Schema.Number,
  usage: Schema.Unknown,
});
const isReceipt = Schema.is(Receipt);
const encodeReceipt = Schema.encodeEffect(Schema.fromJsonString(Receipt));
function parseReceipt(value: unknown): readonly UsageRecord[] {
  if (!isReceipt(value)) return [];
  const usage = deepSeekUsage(value.usage);
  if (!usage) return [];
  const cachedInputTokens = usage.cachedReadTokens ?? 0;
  const cacheCreationTokens = usage.cachedWriteTokens ?? 0;
  return [
    {
      provider: "deepseekHarness",
      model: rateModel(value.model),
      sessionId: value.sessionId,
      timestampMs: value.time,
      totals: {
        uncachedInputTokens: usage.inputTokens - cachedInputTokens - cacheCreationTokens,
        cachedInputTokens,
        cacheCreationTokens,
        reasoningTokens: usage.thoughtTokens ?? 0,
        outputTokens: usage.outputTokens,
      },
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: JSON.stringify(["deepseekHarness", value.sessionId, value.time]),
    },
  ];
}

const directory = (path: Path.Path, stateDir: string, id: string) =>
  path.join(stateDir, "usage", "deepseekHarness", Buffer.from(id).toString("hex"));
export type UsageEnv = Path.Path;
export const deepSeekUsageReader: ProviderUsageReader<DeepSeekHarnessSettings, UsageEnv> = {
  kind: "transcripts",
  provider: "deepseekHarness",
  rateModel,
  format: {
    selectFields: { sessionId: true, model: true, time: true, usage: true },
    usageMarkers: ['"usage"'],
    parseLine: (line) => parseReceipt(parseJson(line)),
    parseProjected: parseReceipt,
  },
  directories: ({ instanceId }, { stateDir }) =>
    Effect.map(Path.Path, (path) =>
      stateDir ? [{ dir: directory(path, stateDir, instanceId) }] : [],
    ),
};

// The native ACP usage_update carries context occupancy only. Read the current session's
// committed messages when the user grants usage access. Never count streamed chunks twice.
function projectKey(cwd: string) {
  const slug =
    cwd
      .replace(/[\\/:]+/gu, "-")
      .replace(
        /[^A-Za-z0-9._-]/g,
        (ch) => "~" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"),
      )
      .replace(/^-+/u, "") || "root";
  return "--" + slug.slice(0, 251) + "--";
}

type ReadTurnUsage = NonNullable<LocalAcpFlavor["readTurnUsage"]>;
export const makeTurnUsageReader = Effect.fn("DeepSeekHarness.makeTurnUsageReader")(function* (
  input: ProviderDriverCreateInput<DeepSeekHarnessSettings>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const host = yield* ProviderHost.ProviderHost;
  const env = yield* mergeProviderInstanceEnvironment(
    input.environment,
    yield* HostProcess.Environment,
  );
  const home = env.DSH_HOME?.trim() || path.join(yield* HostProcess.HomeDirectory, ".dsh");
  const dir = directory(path, host.paths.stateDir, input.instanceId);
  const nativeUsage = Effect.fn("DeepSeekHarness.nativeUsage")(function* (
    turn: Parameters<ReadTurnUsage>[0],
  ) {
    if (!/^[a-z0-9_-]+$/iu.test(turn.sessionId)) return;
    const folder = path.join(home, "sessions", projectKey(turn.cwd), turn.sessionId);
    const file = (yield* fs.readDirectory(folder))
      .filter((name) => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/u.test(name))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
      .at(-1);
    if (!file) return;
    const source = fs.stream(path.join(folder, file));
    const bytes = file.endsWith(".zstd")
      ? source.pipe(NodeStream.pipeThroughSimple(() => NodeZlib.createZstdDecompress()))
      : source;
    let total: Usage | undefined;
    yield* bytes.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.sync(() => {
          if (!line.includes('"usage"')) return;
          const event = parseJson(line);
          if (
            !isRecord(event) ||
            event.type !== "assistant/message" ||
            typeof event.time !== "number" ||
            event.time < turn.startedAtMs ||
            !isRecord(event.data)
          )
            return;
          const usage = deepSeekUsage(event.data.usage);
          if (!usage) return;
          total =
            total === undefined
              ? usage
              : {
                  inputTokens: total.inputTokens + usage.inputTokens,
                  outputTokens: total.outputTokens + usage.outputTokens,
                  totalTokens: total.totalTokens + usage.totalTokens,
                  cachedReadTokens: (total.cachedReadTokens ?? 0) + (usage.cachedReadTokens ?? 0),
                  cachedWriteTokens:
                    (total.cachedWriteTokens ?? 0) + (usage.cachedWriteTokens ?? 0),
                  thoughtTokens: (total.thoughtTokens ?? 0) + (usage.thoughtTokens ?? 0),
                };
        }),
      ),
    );
    return total;
  });
  const read: ReadTurnUsage = Effect.fn("DeepSeekHarness.readTurnUsage")(function* (turn) {
    if (!input.usageAccess || !(yield* input.usageAccess)) return turn.usage;
    const usage =
      turn.usage ??
      (yield* nativeUsage(turn).pipe(
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => undefined),
      ));
    if (usage) {
      const receipt = {
        time: turn.startedAtMs,
        sessionId: turn.sessionId,
        model: turn.model,
        usage,
      };
      yield* fs
        .makeDirectory(dir, { recursive: true })
        .pipe(
          Effect.andThen(
            encodeReceipt(receipt).pipe(
              Effect.flatMap((line) =>
                fs.writeFileString(path.join(dir, "turns.jsonl"), line + "\n", { flag: "a" }),
              ),
            ),
          ),
          Effect.ignore,
        );
    }
    return usage;
  });
  return read;
});

import { expect, it } from "vite-plus/test";
import { harnessModelValue } from "./adapter.ts";
import { deepSeekUsage, deepSeekUsageReader } from "./usage.ts";

it("keeps cache misses separate and counts reasoning once", () => {
  expect(
    deepSeekUsage({
      prompt_tokens: 120,
      prompt_cache_hit_tokens: 90,
      prompt_cache_miss_tokens: 30,
      completion_tokens: 40,
      completion_tokens_details: { reasoning_tokens: 25 },
    }),
  ).toEqual({
    inputTokens: 120,
    cachedReadTokens: 90,
    outputTokens: 40,
    thoughtTokens: 25,
    totalTokens: 160,
  });
  expect(deepSeekUsage({ used: 64000, size: 128000 })).toBeUndefined();
});

it("prices the underlying Harness model and splits uncached input for UsageService", () => {
  const usage = deepSeekUsage({
    inputTokens: 30,
    cacheReadTokens: 90,
    cacheWriteTokens: 5,
    outputTokens: 40,
    reasoningTokens: 25,
  });
  expect(usage?.inputTokens).toBe(125);
  if (deepSeekUsageReader.kind !== "transcripts") throw new Error("Expected a transcript reader");
  const receipt = {
    sessionId: "session-1",
    time: 1700000000000,
    model: '["deepseek-official","deepseek-chat"]',
    usage,
  };
  expect(deepSeekUsageReader.format.parseProjected(receipt, undefined)).toMatchObject([
    {
      provider: "deepseekHarness",
      model: "deepseek-chat",
      totals: {
        uncachedInputTokens: 30,
        cachedInputTokens: 90,
        cacheCreationTokens: 5,
        outputTokens: 40,
        reasoningTokens: 25,
      },
    },
  ]);
  expect(
    deepSeekUsage({ prompt_tokens: 10, prompt_cache_hit_tokens: 12, completion_tokens: 1 }),
  ).toBeUndefined();
});

it("routes plain ACP choices and provider-qualified model selections", () => {
  const choices = ['["deepseek-official","deepseek-chat"]'];
  expect(harnessModelValue("deepseek-chat", choices)).toBe(choices[0]);
  expect(harnessModelValue("openrouter/org/model", choices)).toBe('["openrouter","org/model"]');
  expect(harnessModelValue("deepseek-chat", ["deepseek-chat"])).toBe("deepseek-chat");
});

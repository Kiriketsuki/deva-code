import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { UsageProviderKind } from "./usage.ts";
import { KiokuProviderDriverKind } from "./kiokuMemory.ts";
import { ProviderDriverKind } from "./providerInstance.ts";
import { DEFAULT_MODEL_BY_PROVIDER } from "./model.ts";

const isUsage = Schema.is(UsageProviderKind);
const isMemory = Schema.is(KiokuProviderDriverKind);

describe("DeepSeek Harness contracts", () => {
  it("routes built-in models, usage and memory policy by driver", () => {
    const driver = ProviderDriverKind.make("deepseekHarness");
    expect(isUsage(driver)).toBe(true);
    expect(isMemory(driver)).toBe(true);
    expect(DEFAULT_MODEL_BY_PROVIDER[driver]).toBe("deepseek-reasoner");
  });
});

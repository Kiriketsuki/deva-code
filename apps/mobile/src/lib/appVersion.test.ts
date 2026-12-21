import { describe, expect, it } from "vite-plus/test";

import { androidVersionCode } from "./appVersion";

describe("androidVersionCode", () => {
  it("maps each release version to a larger code", () => {
    expect(androidVersionCode("0.31.0")).toBe(31_000);
    expect(androidVersionCode("0.33.1")).toBe(33_001);
    expect(androidVersionCode("1.2.3")).toBe(1_002_003);
    expect(androidVersionCode("0.33.1")).toBeGreaterThan(androidVersionCode("0.33.0"));
    expect(androidVersionCode("0.34.0")).toBeGreaterThan(androidVersionCode("0.33.999"));
  });

  it("uses the numeric part of a prerelease version", () => {
    expect(androidVersionCode("0.34.0-rc.1")).toBe(34_000);
  });

  it("keeps code 1 for a build with no release version", () => {
    expect(androidVersionCode(undefined)).toBe(1);
    expect(androidVersionCode("")).toBe(1);
    expect(androidVersionCode("next")).toBe(1);
  });

  it("refuses a version that would collide with the next minor", () => {
    expect(() => androidVersionCode("0.1.1000")).toThrow("versionCode");
  });
});

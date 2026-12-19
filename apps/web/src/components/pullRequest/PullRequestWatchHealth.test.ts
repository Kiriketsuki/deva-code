import { describe, expect, it } from "vite-plus/test";
import { isUnhealthyWatch } from "./PullRequestWatchHealth";

describe("isUnhealthyWatch", () => {
  it("treats a missing watch and an omitted health as healthy", () => {
    expect(isUnhealthyWatch(undefined)).toBe(false);
    expect(isUnhealthyWatch({})).toBe(false);
    expect(isUnhealthyWatch({ health: "healthy" })).toBe(false);
  });

  it("flags degraded and conflicting watches", () => {
    expect(isUnhealthyWatch({ health: "degraded" })).toBe(true);
    expect(isUnhealthyWatch({ health: "conflicting" })).toBe(true);
  });
});

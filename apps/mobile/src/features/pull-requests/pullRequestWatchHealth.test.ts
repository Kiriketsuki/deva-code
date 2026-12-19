import { describe, expect, it } from "vite-plus/test";
import { pullRequestWatchHealthStatus } from "./pullRequestWatchHealth";

describe("pullRequestWatchHealthStatus", () => {
  it("reads a missing watch or a missing health as healthy", () => {
    for (const watch of [undefined, {}]) {
      const status = pullRequestWatchHealthStatus(watch);
      expect(status.badge).toBeNull();
      expect(status.icon).toBe("eye");
      expect(status.tint).toBe("accent-foreground-muted");
    }
  });

  it("tints a degraded watch with the warning color", () => {
    const status = pullRequestWatchHealthStatus({ health: "degraded" });
    expect(status.badge).toBe("Degraded");
    expect(status.tint).toBe("accent-warning-foreground");
    expect(status.label).toContain("degraded");
  });

  it("tints a conflicting watch with the danger color", () => {
    const status = pullRequestWatchHealthStatus({ health: "conflicting" });
    expect(status.badge).toBe("Conflicting");
    expect(status.tint).toBe("accent-danger-foreground");
    expect(status.label).toContain("conflicting");
  });
});

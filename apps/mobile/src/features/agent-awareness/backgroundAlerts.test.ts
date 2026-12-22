import { describe, expect, it, vi } from "vite-plus/test";
import { backgroundAlertsPlan, syncBackgroundAlerts } from "./backgroundAlerts";

const ready = {
  android: true,
  enabled: undefined,
  granted: true,
  hasMachine: true,
  active: true,
  running: false,
};

describe("background alerts", () => {
  it("defaults to on and only starts while visible", () => {
    expect(backgroundAlertsPlan(ready)).toEqual({ action: "start", status: "starting" });
    expect(backgroundAlertsPlan({ ...ready, active: false }).action).toBe("none");
    expect(backgroundAlertsPlan({ ...ready, active: false, running: true })).toEqual({
      action: "none",
      status: "running",
    });
  });

  it.each([
    [{ enabled: false }, "off"],
    [{ granted: false }, "permission"],
    [{ hasMachine: false }, "machine"],
  ] as const)("stops when a condition ends in the background %o", (change, status) => {
    expect(backgroundAlertsPlan({ ...ready, ...change, running: true, active: false })).toEqual({
      action: "stop",
      status,
    });
    expect(backgroundAlertsPlan({ ...ready, ...change }).action).toBe("stop");
  });

  it("does not touch the native module on iOS", async () => {
    const native = { start: vi.fn(), stop: vi.fn(), running: vi.fn() };
    expect(await syncBackgroundAlerts({ ...ready, android: false }, native)).toBe("off");
    for (const fn of Object.values(native)) expect(fn).not.toHaveBeenCalled();
  });

  it("cancels an outstanding start even before the service reports running", async () => {
    const native = { start: vi.fn(), stop: vi.fn(), running: () => false };
    expect(await syncBackgroundAlerts({ ...ready, enabled: false }, native)).toBe("off");
    expect(native.stop).toHaveBeenCalledOnce();
  });

  it("reports the real outcome of a start request", async () => {
    const native = { start: vi.fn(), stop: vi.fn(), running: () => false };
    native.start.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await syncBackgroundAlerts(ready, native)).toBe("refused");
    expect(await syncBackgroundAlerts(ready, native)).toBe("running");
  });
});

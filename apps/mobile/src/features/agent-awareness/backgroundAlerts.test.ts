import { describe, expect, it, vi } from "vite-plus/test";
import { backgroundAlertsPlan, syncBackgroundAlerts } from "./backgroundAlerts";

const ready = {
  android: true,
  enabled: undefined,
  granted: true,
  channel: null,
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
    [{ channel: "blocked" }, "channel"],
    [{ hasMachine: false }, "machine"],
  ] as const)("stops when a condition ends in the background %o", (change, status) => {
    expect(backgroundAlertsPlan({ ...ready, ...change, running: true, active: false })).toEqual({
      action: "stop",
      status,
    });
    expect(backgroundAlertsPlan({ ...ready, ...change }).action).toBe("stop");
  });

  it("allows an absent channel and resumes after Android restores a blocked one", async () => {
    const native = { start: vi.fn(async () => true), stop: vi.fn(), running: () => false };
    expect(await syncBackgroundAlerts(ready, native)).toBe("running");
    expect(await syncBackgroundAlerts({ ...ready, channel: "blocked" }, native)).toBe("channel");
    expect(native.stop).toHaveBeenCalledOnce();
    expect(await syncBackgroundAlerts({ ...ready, channel: "enabled" }, native)).toBe("running");
    expect(native.start).toHaveBeenCalledTimes(2);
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

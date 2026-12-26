import { EnvironmentId } from "@deva/contracts";
import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createBackgroundReconnectCoordinator,
  missingBackgroundServerIds,
  type BackgroundServerSnapshot,
} from "./background-reconnect";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function state(overrides: Partial<SupervisorConnectionState>): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    ...overrides,
  };
}

function server(
  environmentId: EnvironmentId,
  overrides: Partial<BackgroundServerSnapshot> = {},
): BackgroundServerSnapshot {
  return {
    environmentId,
    enabled: true,
    supported: true,
    state: state({ phase: "connected", attempt: 1 }),
    ...overrides,
  };
}

describe("background reconnect coordinator", () => {
  it("counts only enabled supported servers in backoff, connecting, or offline", () => {
    const ENV_OFFLINE = EnvironmentId.make("env-offline");
    const missing = missingBackgroundServerIds([
      server(ENV_A, { state: state({ phase: "backoff", attempt: 2 }) }),
      server(ENV_B, { state: state({ phase: "connecting", attempt: 1 }) }),
      server(ENV_OFFLINE, { state: state({ phase: "offline", network: "offline", attempt: 1 }) }),
      server(EnvironmentId.make("env-connected"), { state: state({ phase: "connected" }) }),
      server(EnvironmentId.make("env-off"), { enabled: false, state: state({ phase: "backoff" }) }),
      server(EnvironmentId.make("env-off-offline"), {
        enabled: false,
        state: state({ phase: "offline", network: "offline" }),
      }),
      server(EnvironmentId.make("env-unsupported"), {
        supported: false,
        state: state({ phase: "backoff" }),
      }),
      server(EnvironmentId.make("env-blocked"), { state: state({ phase: "blocked" }) }),
      server(EnvironmentId.make("env-available"), {
        state: state({ phase: "available", desired: false }),
      }),
    ]);
    expect(missing).toEqual([ENV_A, ENV_B, ENV_OFFLINE]);
  });

  it("emits scheduled-retry on alarm and releases wake lock when the attempt connects or fails", () => {
    const syncAlarm = vi.fn();
    const finishAttempt = vi.fn();
    const emitRetry = vi.fn();
    const coordinator = createBackgroundReconnectCoordinator({
      syncAlarm,
      finishAttempt,
      emitRetry,
    });

    // Server A is lost in backoff at attempt 2.
    coordinator.update(true, [server(ENV_A, { state: state({ phase: "backoff", attempt: 2 }) })]);
    expect(syncAlarm).toHaveBeenLastCalledWith(true, [ENV_A]);

    // Alarm fires -> triggers one scheduled-retry.
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(1);
    expect(finishAttempt).not.toHaveBeenCalled();

    // Supervisor moves to connecting attempt 3 -> still in flight.
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "connecting", attempt: 3 }) }),
    ]);
    expect(finishAttempt).not.toHaveBeenCalled();

    // Attempt 3 fails back to backoff -> wake lock finishes immediately.
    coordinator.update(true, [server(ENV_A, { state: state({ phase: "backoff", attempt: 3 }) })]);
    expect(finishAttempt).toHaveBeenCalledTimes(1);

    // Next alarm fires and attempt 4 connects -> alarm cleared and wake lock finished.
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(2);
    coordinator.update(true, [server(ENV_A, { state: state({ phase: "connected", attempt: 4 }) })]);
    expect(finishAttempt).toHaveBeenCalledTimes(2);
    expect(syncAlarm).toHaveBeenLastCalledWith(true, []);
  });

  it("does not re-emit if a second alarm arrives while an attempt is already in flight and releases when alerts turn off", () => {
    const syncAlarm = vi.fn();
    const finishAttempt = vi.fn();
    const emitRetry = vi.fn();
    const coordinator = createBackgroundReconnectCoordinator({
      syncAlarm,
      finishAttempt,
      emitRetry,
    });

    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "connecting", attempt: 1 }) }),
    ]);
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(1);
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(1);

    // Alerts turned off cancels alarm and finishes wake lock.
    coordinator.update(false, [
      server(ENV_A, { state: state({ phase: "connecting", attempt: 1 }) }),
    ]);
    expect(syncAlarm).toHaveBeenLastCalledWith(false, []);
    expect(finishAttempt).toHaveBeenCalledTimes(1);
  });

  it("arms alarm for offline server, holds lock through one attempt, releases lock on return to offline, and keeps alarm interval growing", () => {
    const syncAlarm = vi.fn();
    const finishAttempt = vi.fn();
    const emitRetry = vi.fn();
    const coordinator = createBackgroundReconnectCoordinator({
      syncAlarm,
      finishAttempt,
      emitRetry,
    });

    // Server A enters offline at attempt 1 -> alarm armed once.
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "offline", network: "offline", attempt: 1 }) }),
    ]);
    expect(syncAlarm).toHaveBeenCalledTimes(1);
    expect(syncAlarm).toHaveBeenLastCalledWith(true, [ENV_A]);

    // Alarm fires -> emits one scheduled-retry.
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(1);
    expect(finishAttempt).not.toHaveBeenCalled();

    // Unrelated update while still parked at offline attempt 1 must not release lock early.
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "offline", network: "offline", attempt: 1 }) }),
    ]);
    expect(finishAttempt).not.toHaveBeenCalled();

    // Supervisor moves to connecting attempt 1 -> lock stays held.
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "connecting", network: "offline", attempt: 1 }) }),
    ]);
    expect(finishAttempt).not.toHaveBeenCalled();

    // Attempt fails back to offline attempt 2 -> wake lock released immediately, missing set unchanged so alarm interval grows.
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "offline", network: "offline", attempt: 2 }) }),
    ]);
    expect(finishAttempt).toHaveBeenCalledTimes(1);
    expect(syncAlarm).toHaveBeenCalledTimes(1);
  });

  it("expires stale pending bookkeeping after the 30s lock timeout so a later alarm wakes another server", () => {
    let nowMs = 1_000;
    const syncAlarm = vi.fn();
    const finishAttempt = vi.fn();
    const emitRetry = vi.fn();
    const coordinator = createBackgroundReconnectCoordinator({
      syncAlarm,
      finishAttempt,
      emitRetry,
      now: () => nowMs,
      attemptTimeoutMs: 30_000,
    });

    // Server A is connecting when alarm 1 fires.
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "connecting", attempt: 1 }) }),
    ]);
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(1);

    // Duplicate alarm inside the same 30s attempt is still ignored.
    nowMs += 5_000;
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(1);

    // Server A stays connecting past the 30s timeout while Server B drops into backoff.
    nowMs += 30_000;
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "connecting", attempt: 1 }) }),
      server(ENV_B, { state: state({ phase: "backoff", attempt: 1 }) }),
    ]);
    expect(syncAlarm).toHaveBeenLastCalledWith(true, [ENV_A, ENV_B]);

    // Later real alarm expires stale tracking and wakes Server B even while A is still connecting.
    coordinator.onAlarmFired();
    expect(emitRetry).toHaveBeenCalledTimes(2);
    expect(finishAttempt).not.toHaveBeenCalled();

    // Server B connects while A is still connecting -> lock releases immediately for B's attempt.
    coordinator.update(true, [
      server(ENV_A, { state: state({ phase: "connecting", attempt: 1 }) }),
      server(ENV_B, { state: state({ phase: "connected", attempt: 2 }) }),
    ]);
    expect(finishAttempt).toHaveBeenCalledTimes(1);
  });

  it("cancels alarm and releases lock on sign-out even with a missing independently paired server", () => {
    const syncAlarm = vi.fn();
    const finishAttempt = vi.fn();
    const emitRetry = vi.fn();
    const coordinator = createBackgroundReconnectCoordinator({
      syncAlarm,
      finishAttempt,
      emitRetry,
    });

    // Independently paired server A is missing and an alarm attempt is active.
    coordinator.update(true, [server(ENV_A, { state: state({ phase: "backoff", attempt: 2 }) })]);
    coordinator.onAlarmFired();
    expect(syncAlarm).toHaveBeenLastCalledWith(true, [ENV_A]);

    // User signs out -> immediately cancels alarm and releases wake lock.
    coordinator.onSignOut();
    expect(syncAlarm).toHaveBeenLastCalledWith(false, []);
    expect(finishAttempt).toHaveBeenCalledTimes(1);

    // Subsequent snapshot with the same missing local server stays cancelled after sign-out.
    const syncCalls = syncAlarm.mock.calls.length;
    coordinator.update(true, [server(ENV_A, { state: state({ phase: "backoff", attempt: 2 }) })]);
    expect(syncAlarm).toHaveBeenCalledTimes(syncCalls);

    // Turning alerts off and back on, or signing back in, resumes normal alarm scheduling.
    coordinator.onSignIn();
    coordinator.update(true, [server(ENV_A, { state: state({ phase: "backoff", attempt: 2 }) })]);
    expect(syncAlarm).toHaveBeenLastCalledWith(true, [ENV_A]);
  });
});

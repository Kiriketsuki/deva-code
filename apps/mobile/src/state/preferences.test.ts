import { AVAILABLE_CONNECTION_STATE } from "@deva/client-runtime/connection";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";
import { EnvironmentId, ProviderInstanceId } from "@deva/contracts";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import { RegistryContext } from "@effect/atom-react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import type { BackgroundLossEntry } from "../connection/background-loss-history";
import type { BackgroundServerSnapshot } from "../connection/background-reconnect";
import type { BackgroundAlertsStatus } from "../features/agent-awareness/backgroundAlerts";
import { attachBackgroundLossHistoryBridge } from "../features/agent-awareness/backgroundReconnectBridge";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("../lib/runtime", async () => {
  const Layer = await import("effect/Layer");
  return {
    runtime: { runPromise: vi.fn() },
    layer: Layer.empty,
  };
});

import { createMobilePreferencesState } from "./preferences";
import { useAtomCommand } from "./use-atom-command";
import * as MobilePreferences from "../persistence/mobile-preferences";

function makePreferencesState(
  service: Omit<MobilePreferences.MobilePreferencesStore["Service"], "update"> &
    Partial<Pick<MobilePreferences.MobilePreferencesStore["Service"], "update">>,
) {
  const completeService = MobilePreferences.MobilePreferencesStore.of({
    ...service,
    update:
      service.update ??
      ((transform) =>
        service.load.pipe(
          Effect.flatMap((current) => service.savePatch(transform(current))),
          Effect.mapError((cause) =>
            cause._tag === "MobilePreferencesSaveError"
              ? cause
              : new MobilePreferences.MobilePreferencesSaveError({ cause }),
          ),
        )),
  });
  return createMobilePreferencesState(
    Atom.runtime(Layer.succeed(MobilePreferences.MobilePreferencesStore, completeService)),
  );
}

describe("mobile preferences state", () => {
  it.effect("keeps both favorites when the React command sends updates before a render", () =>
    Effect.gen(function* () {
      let persisted: MobilePreferences.Preferences = { modelFavorites: [] };
      const state = makePreferencesState({
        load: Effect.succeed(persisted),
        savePatch: (patch) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...patch };
            return persisted;
          }),
        update: (transform) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...transform(persisted) };
            return persisted;
          }),
      });
      const registry = AtomRegistry.make();
      const unmountPreferences = registry.mount(state.preferencesAtom);
      yield* AtomRegistry.getResult(registry, state.preferencesAtom, { suspendOnWaiting: true });

      function useSavePreferences() {
        return useAtomCommand(state.savePreferences, { reportFailure: false });
      }
      const setters: Array<ReturnType<typeof useSavePreferences>> = [];
      function CaptureSetter() {
        setters.push(useSavePreferences());
        return null;
      }
      renderToString(
        createElement(RegistryContext.Provider, { value: registry }, createElement(CaptureSetter)),
      );
      const savePreferences = setters[0]!;
      const provider = ProviderInstanceId.make("codex");
      const first = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "astra" }],
        }),
      });
      const second = savePreferences({
        transform: (current) => ({
          modelFavorites: [...(current.modelFavorites ?? []), { provider, model: "sol" }],
        }),
      });
      yield* Effect.promise(() => Promise.all([first, second]));

      expect(persisted.modelFavorites).toEqual([
        { provider, model: "astra" },
        { provider, model: "sol" },
      ]);

      yield* Effect.promise(() =>
        savePreferences({
          transform: (current) => ({
            modelFavorites: (current.modelFavorites ?? []).filter(
              (favorite) => favorite.model !== "astra",
            ),
          }),
        }),
      );
      expect(persisted.modelFavorites).toEqual([{ provider, model: "sol" }]);

      expect(persisted.streamingHapticsEnabled).toBeUndefined();
      yield* Effect.promise(() => savePreferences({ streamingHapticsEnabled: true }));
      expect(persisted.streamingHapticsEnabled).toBe(true);
      yield* Effect.promise(() => savePreferences({ streamingHapticsEnabled: false }));
      expect(persisted.streamingHapticsEnabled).toBe(false);

      unmountPreferences();
      registry.dispose();
    }),
  );

  it.effect("persists and clears background loss history via runAtomCommand", () =>
    Effect.gen(function* () {
      const envA = EnvironmentId.make("env-a");
      const entry = {
        kind: "server-loss" as const,
        environmentId: envA,
        serverLabel: "Sample Alpha",
        startedAt: 1_000,
        endedAt: 70_000,
      };
      let persisted: MobilePreferences.Preferences = { backgroundLossHistory: [entry] };
      const state = makePreferencesState({
        load: Effect.sync(() => persisted),
        savePatch: (patch) =>
          Effect.sync(() => {
            persisted = { ...persisted, ...patch };
            return persisted;
          }),
      });
      const registry = AtomRegistry.make();
      const unmountPreferences = registry.mount(state.preferencesAtom);
      const initial = yield* AtomRegistry.getResult(registry, state.preferencesAtom, {
        suspendOnWaiting: true,
      });
      expect(initial.backgroundLossHistory).toEqual([entry]);

      yield* Effect.promise(() =>
        runAtomCommand(registry, state.savePreferences, { backgroundLossHistory: [] }),
      );
      expect(persisted.backgroundLossHistory).toEqual([]);

      // Saving an unrelated preference after clearing keeps the history empty.
      yield* Effect.promise(() =>
        runAtomCommand(registry, state.savePreferences, { streamingHapticsEnabled: true }),
      );
      const after = yield* AtomRegistry.getResult(registry, state.preferencesAtom, {
        suspendOnWaiting: true,
      });
      expect(after.backgroundLossHistory).toEqual([]);

      unmountPreferences();
      registry.dispose();
    }),
  );

  it.effect("flags load failure so callers do not treat empty fallback as loaded preferences", () =>
    Effect.gen(function* () {
      const state = makePreferencesState({
        load: Effect.fail(new MobilePreferences.MobilePreferencesLoadError({ cause: "boom" })),
        savePatch: () => Effect.succeed({}),
      });
      const registry = AtomRegistry.make();
      const unmountPreferences = registry.mount(state.preferencesAtom);
      const loaded = yield* AtomRegistry.getResult(registry, state.preferencesAtom, {
        suspendOnWaiting: true,
      });
      expect(loaded).toEqual({});
      expect(registry.get(state.preferencesLoadFailedAtom)).toBe(true);

      unmountPreferences();
      registry.dispose();
    }),
  );

  const attachRealBridge = (options: {
    initial?: MobilePreferences.Preferences;
    savePatch: (
      patch: Partial<MobilePreferences.Preferences>,
      getPersisted: () => MobilePreferences.Preferences,
      setPersisted: (next: MobilePreferences.Preferences) => void,
    ) => Effect.Effect<MobilePreferences.Preferences, MobilePreferences.MobilePreferencesSaveError>;
    alertsStatus?: BackgroundAlertsStatus;
    readStop?: (allowFinalize: boolean) => {
      readonly startedAt: number;
      readonly endedAt: number;
      readonly cause: "background" | "user";
      readonly mayBeBattery: boolean;
    } | null;
    clearStop?: (startedAt: number) => void;
    isAppActive?: () => boolean;
    now: () => number;
  }) =>
    Effect.gen(function* () {
      let persisted: MobilePreferences.Preferences = {
        ...(options.initial ?? { backgroundAlertsEnabled: true }),
      };
      const getPersisted = () => persisted;
      const setPersisted = (next: MobilePreferences.Preferences) => {
        persisted = next;
      };
      const state = makePreferencesState({
        load: Effect.sync(() => persisted),
        savePatch: (patch) => options.savePatch(patch, getPersisted, setPersisted),
        update: (transform) => options.savePatch(transform(persisted), getPersisted, setPersisted),
      });
      const registry = AtomRegistry.make();
      const unmountPreferences = registry.mount(state.preferencesAtom);
      yield* AtomRegistry.getResult(registry, state.preferencesAtom, { suspendOnWaiting: true });

      const alertsStatusAtom = Atom.make<BackgroundAlertsStatus>(options.alertsStatus ?? "running");
      const catalogAtom = Atom.make<{
        readonly catalogReady: boolean;
        readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
      }>({ catalogReady: true, servers: [] });
      const savePromises: Array<Promise<boolean>> = [];
      const saveHistory = vi.fn((backgroundLossHistory: ReadonlyArray<BackgroundLossEntry>) => {
        const p = runAtomCommand(registry, state.savePreferences, { backgroundLossHistory }).then(
          AsyncResult.isSuccess,
        );
        savePromises.push(p);
        return p;
      });
      const readStop = vi.fn(options.readStop ?? (() => null));
      const clearStop = vi.fn(options.clearStop ?? (() => {}));
      const bridge = attachBackgroundLossHistoryBridge({
        registry,
        alertsStatusAtom,
        catalogAtom,
        preferencesAtom: state.preferencesAtom,
        loadFailedAtom: state.preferencesLoadFailedAtom,
        readStop,
        clearStop,
        isAppActive: options.isAppActive,
        saveHistory,
        now: options.now,
      });
      return {
        state,
        registry,
        alertsStatusAtom,
        catalogAtom,
        savePromises,
        saveHistory,
        readStop,
        clearStop,
        bridge,
        getPersisted,
        awaitSave: (index: number) =>
          Effect.promise(async () => {
            await savePromises[index];
            await Promise.resolve();
          }),
        dispose: () => {
          bridge.detach();
          unmountPreferences();
          registry.dispose();
        },
      };
    });

  it.effect(
    "F6: a store that always fails saves once per real event and stops over fake time",
    () =>
      Effect.gen(function* () {
        const envA = EnvironmentId.make("env-a");
        let now = Date.UTC(2026, 11, 25, 8, 0, 0);
        let storeSaveCalls = 0;
        const h = yield* attachRealBridge({
          now: () => now,
          savePatch: () =>
            Effect.sync(() => {
              storeSaveCalls += 1;
            }).pipe(
              Effect.andThen(
                Effect.fail(new MobilePreferences.MobilePreferencesSaveError({ cause: "disk" })),
              ),
            ),
        });
        vi.useFakeTimers();
        try {
          h.registry.set(h.catalogAtom, {
            catalogReady: true,
            servers: [
              {
                environmentId: envA,
                label: "Sample Alpha",
                enabled: true,
                supported: true,
                state: {
                  ...AVAILABLE_CONNECTION_STATE,
                  desired: true,
                  network: "online",
                  phase: "backoff",
                  attempt: 1,
                  disconnectedSince: now,
                },
              },
            ],
          });
          yield* h.awaitSave(0);
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5 * 60_000));
          expect(storeSaveCalls).toBe(1);
          expect(h.saveHistory).toHaveBeenCalledTimes(1);

          now += 120_000;
          h.registry.set(h.catalogAtom, {
            catalogReady: true,
            servers: [
              {
                environmentId: envA,
                label: "Sample Alpha",
                enabled: true,
                supported: true,
                state: {
                  ...AVAILABLE_CONNECTION_STATE,
                  desired: true,
                  network: "online",
                  phase: "connected",
                  connectedSince: now,
                },
              },
            ],
          });
          yield* h.awaitSave(1);
          yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5 * 60_000));
          expect(storeSaveCalls).toBe(2);
          expect(h.saveHistory).toHaveBeenCalledTimes(2);
        } finally {
          h.dispose();
          vi.useRealTimers();
        }
      }),
  );

  it.effect(
    "F13: background server changes at 30s and 90s pass false to readStop even while status says running",
    () =>
      Effect.gen(function* () {
        const envA = EnvironmentId.make("env-a");
        const swipeAt = Date.UTC(2026, 11, 25, 8, 0, 0);
        let now = swipeAt;
        const h = yield* attachRealBridge({
          alertsStatus: "running",
          isAppActive: () => false,
          now: () => now,
          savePatch: (patch, getPersisted, setPersisted) =>
            Effect.sync(() => {
              const next = { ...getPersisted(), ...patch };
              setPersisted(next);
              return next;
            }),
        });
        h.readStop.mockClear();

        now = swipeAt + 30_000;
        h.registry.set(h.catalogAtom, {
          catalogReady: true,
          servers: [
            {
              environmentId: envA,
              label: "Sample Alpha",
              enabled: true,
              supported: true,
              state: {
                ...AVAILABLE_CONNECTION_STATE,
                desired: true,
                network: "online",
                phase: "backoff",
                attempt: 1,
                disconnectedSince: now,
              },
            },
          ],
        });

        now = swipeAt + 90_000;
        h.registry.set(h.catalogAtom, {
          catalogReady: true,
          servers: [
            {
              environmentId: envA,
              label: "Sample Alpha",
              enabled: true,
              supported: true,
              state: {
                ...AVAILABLE_CONNECTION_STATE,
                desired: true,
                network: "online",
                phase: "connecting",
                attempt: 2,
                disconnectedSince: swipeAt + 30_000,
              },
            },
          ],
        });

        expect(h.readStop).toHaveBeenCalledTimes(2);
        expect(h.readStop).toHaveBeenNthCalledWith(1, false);
        expect(h.readStop).toHaveBeenNthCalledWith(2, false);
        h.dispose();
      }),
  );

  it.effect(
    "F16: a loss that ends after two failed saves is saved with its end time and pending stop",
    () =>
      Effect.gen(function* () {
        const envA = EnvironmentId.make("env-a");
        const start = Date.UTC(2026, 11, 25, 8, 0, 0);
        let now = start;
        const stop1 = {
          startedAt: start - 600_000,
          endedAt: start,
          cause: "background" as const,
          mayBeBattery: true as const,
        };
        let pendingStop: typeof stop1 | null = stop1;
        let shouldFail = true;
        const h = yield* attachRealBridge({
          now: () => now,
          readStop: () => pendingStop,
          clearStop: (startedAt) => {
            if (pendingStop?.startedAt === startedAt) pendingStop = null;
          },
          savePatch: (patch, getPersisted, setPersisted) =>
            shouldFail
              ? Effect.fail(new MobilePreferences.MobilePreferencesSaveError({ cause: "disk" }))
              : Effect.sync(() => {
                  const next = { ...getPersisted(), ...patch };
                  setPersisted(next);
                  return next;
                }),
        });

        // Initial load attempted to save stop1 (save #1 failed).
        yield* h.awaitSave(0);
        expect(h.saveHistory).toHaveBeenCalledTimes(1);
        expect(pendingStop).toEqual(stop1);

        // Server A drops -> save #2 fails.
        h.registry.set(h.catalogAtom, {
          catalogReady: true,
          servers: [
            {
              environmentId: envA,
              label: "Sample Alpha",
              enabled: true,
              supported: true,
              state: {
                ...AVAILABLE_CONNECTION_STATE,
                desired: true,
                network: "online",
                phase: "backoff",
                attempt: 1,
                disconnectedSince: start,
              },
            },
          ],
        });
        yield* h.awaitSave(1);
        expect(h.saveHistory).toHaveBeenCalledTimes(2);
        expect(pendingStop).toEqual(stop1);

        // Store recovers; server A reconnects after 120s -> save #3 saves BOTH the ended loss and stop1.
        shouldFail = false;
        now = start + 120_000;
        h.registry.set(h.catalogAtom, {
          catalogReady: true,
          servers: [
            {
              environmentId: envA,
              label: "Sample Alpha",
              enabled: true,
              supported: true,
              state: {
                ...AVAILABLE_CONNECTION_STATE,
                desired: true,
                network: "online",
                phase: "connected",
                connectedSince: now,
              },
            },
          ],
        });
        yield* h.awaitSave(2);
        expect(h.saveHistory).toHaveBeenCalledTimes(3);
        expect(h.clearStop).toHaveBeenCalledWith(stop1.startedAt);
        expect(pendingStop).toBeNull();
        expect(h.getPersisted().backgroundLossHistory).toEqual([
          {
            kind: "server-loss",
            environmentId: envA,
            serverLabel: "Sample Alpha",
            startedAt: start,
            endedAt: start + 120_000,
            alarmRetries: 0,
          },
          { kind: "app-stopped", ...stop1 },
        ]);
        h.dispose();
      }),
  );

  it.effect("F6: a change during a save flushes once more with the newest state on success", () =>
    Effect.gen(function* () {
      const envA = EnvironmentId.make("env-a");
      const start = Date.UTC(2026, 11, 25, 8, 0, 0);
      let now = start;
      const gate1 = yield* Deferred.make<void>();
      const gate2 = yield* Deferred.make<void>();
      const gates = [gate1, gate2];
      let saveNum = 0;
      const h = yield* attachRealBridge({
        now: () => now,
        savePatch: (patch, getPersisted, setPersisted) =>
          Effect.gen(function* () {
            const gate = gates[saveNum++]!;
            yield* Deferred.await(gate);
            const next = { ...getPersisted(), ...patch };
            setPersisted(next);
            return next;
          }),
      });

      h.registry.set(h.catalogAtom, {
        catalogReady: true,
        servers: [
          {
            environmentId: envA,
            label: "Sample Alpha",
            enabled: true,
            supported: true,
            state: {
              ...AVAILABLE_CONNECTION_STATE,
              desired: true,
              network: "online",
              phase: "backoff",
              attempt: 1,
              disconnectedSince: start,
            },
          },
        ],
      });
      expect(h.saveHistory).toHaveBeenCalledTimes(1);

      // Reconnect arrives while Save #1 is in flight.
      now = start + 120_000;
      h.registry.set(h.catalogAtom, {
        catalogReady: true,
        servers: [
          {
            environmentId: envA,
            label: "Sample Alpha",
            enabled: true,
            supported: true,
            state: {
              ...AVAILABLE_CONNECTION_STATE,
              desired: true,
              network: "online",
              phase: "connected",
              connectedSince: now,
            },
          },
        ],
      });
      expect(h.saveHistory).toHaveBeenCalledTimes(1);

      yield* Deferred.succeed(gate1, undefined);
      yield* h.awaitSave(0);
      expect(h.saveHistory).toHaveBeenCalledTimes(2);

      yield* Deferred.succeed(gate2, undefined);
      yield* h.awaitSave(1);
      expect(h.saveHistory).toHaveBeenCalledTimes(2);
      expect(h.getPersisted().backgroundLossHistory).toEqual([
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: start,
          endedAt: start + 120_000,
          alarmRetries: 0,
        },
      ]);
      h.dispose();
    }),
  );

  it.effect(
    "F6: changing another preference field triggers no bridge save and is not overwritten",
    () =>
      Effect.gen(function* () {
        const envA = EnvironmentId.make("env-a");
        const now = Date.UTC(2026, 11, 25, 8, 0, 0);
        const h = yield* attachRealBridge({
          initial: { backgroundAlertsEnabled: true, streamingHapticsEnabled: false },
          now: () => now,
          savePatch: (patch, getPersisted, setPersisted) =>
            Effect.sync(() => {
              const next = { ...getPersisted(), ...patch };
              setPersisted(next);
              return next;
            }),
        });
        expect(h.saveHistory).not.toHaveBeenCalled();

        yield* Effect.promise(() =>
          runAtomCommand(h.registry, h.state.savePreferences, { streamingHapticsEnabled: true }),
        );
        expect(h.saveHistory).not.toHaveBeenCalled();
        expect(h.getPersisted().streamingHapticsEnabled).toBe(true);

        h.registry.set(h.catalogAtom, {
          catalogReady: true,
          servers: [
            {
              environmentId: envA,
              label: "Sample Alpha",
              enabled: true,
              supported: true,
              state: {
                ...AVAILABLE_CONNECTION_STATE,
                desired: true,
                network: "online",
                phase: "backoff",
                attempt: 1,
                disconnectedSince: now,
              },
            },
          ],
        });
        yield* h.awaitSave(0);
        expect(h.saveHistory).toHaveBeenCalledTimes(1);
        expect(h.getPersisted().streamingHapticsEnabled).toBe(true);
        h.dispose();
      }),
  );

  it.effect("F6: detaching during an in-flight save starts no further saves", () =>
    Effect.gen(function* () {
      const envA = EnvironmentId.make("env-a");
      const start = Date.UTC(2026, 11, 25, 8, 0, 0);
      let now = start;
      const gate1 = yield* Deferred.make<void>();
      const h = yield* attachRealBridge({
        now: () => now,
        savePatch: (patch, getPersisted, setPersisted) =>
          Effect.gen(function* () {
            yield* Deferred.await(gate1);
            const next = { ...getPersisted(), ...patch };
            setPersisted(next);
            return next;
          }),
      });

      h.registry.set(h.catalogAtom, {
        catalogReady: true,
        servers: [
          {
            environmentId: envA,
            label: "Sample Alpha",
            enabled: true,
            supported: true,
            state: {
              ...AVAILABLE_CONNECTION_STATE,
              desired: true,
              network: "online",
              phase: "backoff",
              attempt: 1,
              disconnectedSince: start,
            },
          },
        ],
      });
      expect(h.saveHistory).toHaveBeenCalledTimes(1);

      now = start + 120_000;
      h.registry.set(h.catalogAtom, {
        catalogReady: true,
        servers: [
          {
            environmentId: envA,
            label: "Sample Alpha",
            enabled: true,
            supported: true,
            state: {
              ...AVAILABLE_CONNECTION_STATE,
              desired: true,
              network: "online",
              phase: "connected",
              connectedSince: now,
            },
          },
        ],
      });
      h.bridge.detach();
      yield* Deferred.succeed(gate1, undefined);
      yield* h.awaitSave(0);
      expect(h.saveHistory).toHaveBeenCalledTimes(1);
      h.dispose();
    }),
  );
});

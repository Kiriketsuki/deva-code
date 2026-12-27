import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";
import { EnvironmentId, ProviderInstanceId } from "@deva/contracts";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import { RegistryContext } from "@effect/atom-react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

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
});

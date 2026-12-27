import {
  reportAtomCommandResult,
  settlePromise,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";
import * as Application from "expo-application";
import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { subscribeAppActive } from "../../lib/appState";
import { whenLaunchSettled } from "../../lib/launchSettled";
import { appAtomRegistry } from "../../state/atom-registry";
import { flushPendingWrites } from "./app-updates";
import {
  createReleaseUpdater,
  NO_RELEASE_UPDATE,
  type ReleaseUpdateNative,
  type ReleaseUpdateState,
} from "./release-update";

interface NativeAppUpdate extends ReleaseUpdateNative {
  addListener(
    eventName: "onDownloadProgress",
    listener: (event: { readonly percent: number }) => void,
  ): { remove(): void };
}

const STORAGE_KEY = "deva.release-update.v1";

// app.config.ts sets the flag only for the Android build that GitHub releases.
const native =
  Platform.OS === "android" && Constants.expoConfig?.extra?.githubUpdates === true
    ? requireOptionalNativeModule<NativeAppUpdate>("T3AppUpdate")
    : null;

export const releaseUpdateAtom = Atom.make<ReleaseUpdateState>(NO_RELEASE_UPDATE).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:release-update"),
);

async function saveDrafts(): Promise<void> {
  const saved = await settlePromise(flushPendingWrites);
  if (saved._tag !== "Failure") return;
  reportAtomCommandResult(saved, { label: "app update draft save" });
  throw squashAtomCommandFailure(saved);
}

/** Null in each build that GitHub does not release. */
export const releaseUpdater = native
  ? createReleaseUpdater({
      installedVersionCode: Number(Application.nativeBuildVersion),
      native,
      now: Date.now,
      load: () => SecureStore.getItemAsync(STORAGE_KEY),
      save: (value) => SecureStore.setItemAsync(STORAGE_KEY, value),
      beforeInstall: saveDrafts,
      onChange: (state) => appAtomRegistry.set(releaseUpdateAtom, state),
    })
  : null;

/** Looks for a new release when the app opens and when it comes back to the front. */
export function installReleaseUpdates(): () => void {
  if (!native || !releaseUpdater) return () => undefined;
  const updater = releaseUpdater;
  const progress = native.addListener("onDownloadProgress", ({ percent }) =>
    updater.progress(percent),
  );
  const unsubscribe = subscribeAppActive(() => void updater.resume());
  let disposed = false;
  void whenLaunchSettled().then(() => (disposed ? undefined : updater.start()));
  return () => {
    disposed = true;
    progress.remove();
    unsubscribe();
  };
}

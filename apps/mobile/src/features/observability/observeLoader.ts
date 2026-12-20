import type { Observe as ExpoObserve } from "expo-observe";

export type ObserveClient = Pick<
  typeof ExpoObserve,
  "configure" | "dispatchEvents" | "reportError"
>;

export function hasEasProjectId(projectId: unknown): projectId is string {
  return typeof projectId === "string" && projectId.trim() !== "";
}

// Backstop for a build without `extra.eas.projectId`: skips expo-observe so crash reporting stays off.
// It cannot prevent the Android crash. Android creates every Expo native module at startup, and
// expo-observe throws there without a project ID, so app.config.ts must always set one (#78).
export function resolveObserve(
  projectId: unknown,
  load: () => ObserveClient,
): ObserveClient | null {
  if (!hasEasProjectId(projectId)) return null;
  try {
    return load();
  } catch (error) {
    console.warn("[observe] expo-observe failed to start; crash reports are off", error);
    return null;
  }
}

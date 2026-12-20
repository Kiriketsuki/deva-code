import Constants from "expo-constants";

import { resolveObserve, type ObserveClient } from "./observeLoader";

const loadExpoObserve = (): ObserveClient =>
  (require("expo-observe") as typeof import("expo-observe")).Observe;

export const observe = resolveObserve(Constants.expoConfig?.extra?.eas?.projectId, loadExpoObserve);

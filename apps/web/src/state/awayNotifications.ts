import { createAwayNotificationsEnvironmentAtoms } from "@deva/client-runtime/state/away-notifications";
import type { AwayAlertItem, EnvironmentId } from "@deva/contracts";
import { Atom } from "effect/reactivity";
import { connectionAtomRuntime } from "../connection/runtime";

export const awayNotifications = createAwayNotificationsEnvironmentAtoms(connectionAtomRuntime);
export const awayCardAtom = Atom.make<
  ({ environmentId: EnvironmentId } & AwayAlertItem["deepLink"]) | null
>(null);

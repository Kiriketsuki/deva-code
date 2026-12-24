import { createThreadConstitutionEnvironmentAtoms } from "@deva/client-runtime/state/thread-constitution";
import type { ScopedThreadRef } from "@deva/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";

export type ThreadConstitutionFocusSection = "main-merges";

export interface PendingThreadConstitutionOpen {
  readonly ref: ScopedThreadRef;
  readonly focusSection?: ThreadConstitutionFocusSection | undefined;
}

export const threadConstitutionEnvironment =
  createThreadConstitutionEnvironmentAtoms(connectionAtomRuntime);

/** Consumed by ChatView once the target thread mounts to open its Constitution drawer directly. */
export const pendingThreadConstitutionOpenAtom = Atom.make<PendingThreadConstitutionOpen | null>(
  null,
).pipe(Atom.keepAlive, Atom.withLabel("web-thread-constitution:pending-open"));

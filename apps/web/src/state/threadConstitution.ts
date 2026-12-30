import { createThreadConstitutionEnvironmentAtoms } from "@deva/client-runtime/state/thread-constitution";
import type { ScopedThreadRef } from "@deva/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";

export type ThreadConstitutionFocusSection = "main-merges" | "settle-policy";

export interface PendingThreadConstitutionOpen {
  readonly requestId: number;
  readonly ref: ScopedThreadRef;
  readonly focusSection?: ThreadConstitutionFocusSection | undefined;
}

let nextOpenRequestId = 0;

export function createPendingThreadConstitutionOpen(
  ref: ScopedThreadRef,
  focusSection?: ThreadConstitutionFocusSection,
): PendingThreadConstitutionOpen {
  nextOpenRequestId += 1;
  return { requestId: nextOpenRequestId, ref, focusSection };
}

export const threadConstitutionEnvironment =
  createThreadConstitutionEnvironmentAtoms(connectionAtomRuntime);

/** Consumed by ChatView once the target thread mounts to open its Constitution drawer directly. */
export const pendingThreadConstitutionOpenAtom = Atom.make<PendingThreadConstitutionOpen | null>(
  null,
).pipe(Atom.keepAlive, Atom.withLabel("web-thread-constitution:pending-open"));

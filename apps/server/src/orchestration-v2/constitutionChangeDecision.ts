import type { ThreadConstitution, ThreadId } from "@deva/contracts";

import { tuneIsOpen } from "./constitutionTune.ts";

export type ConstitutionChangeCaller =
  | { readonly kind: "person" }
  /** An outside MCP client that acts on a token of the person. */
  | { readonly kind: "client" }
  /** A linked computer, or a socket session that is no person. */
  | { readonly kind: "foreign" }
  | {
      readonly kind: "thread";
      readonly constitution: Pick<
        ThreadConstitution,
        "threadId" | "threadRole" | "tunesThreadId" | "tuneEndsAt"
      >;
      readonly canSpawn: boolean;
      /** A clean one-way descent of the target from this thread. */
      readonly targetDescends: boolean;
    };

/** Who may change a Constitution. See docs/internals/18_constitution-rights.md. */
export function decideConstitutionChange(
  caller: ConstitutionChangeCaller,
  targetId: ThreadId,
  now: string,
): { readonly allow: "write" | "propose" } | { readonly refuse: string } {
  if (caller.kind === "person" || caller.kind === "client") return { allow: "write" };
  if (caller.kind === "foreign") {
    return { refuse: "A linked environment does not edit a constitution on this machine." };
  }
  const { constitution } = caller;
  if (constitution.tunesThreadId !== undefined) {
    if (constitution.tunesThreadId !== targetId) {
      return { refuse: "This helper can propose a Constitution only for its own target thread." };
    }
    return tuneIsOpen(constitution, now)
      ? { allow: "propose" }
      : { refuse: "This helper has ended. A person can start a new one." };
  }
  if (constitution.threadId === targetId) return { allow: "write" };
  if (!caller.canSpawn || !["owner", "orch"].includes(constitution.threadRole)) {
    return { refuse: "Only an Owner or Orch that can spawn edits another thread's constitution." };
  }
  return caller.targetDescends
    ? { allow: "write" }
    : { refuse: "The target thread does not descend from the calling thread." };
}

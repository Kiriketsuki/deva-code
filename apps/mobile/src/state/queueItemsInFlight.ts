import type { CoordinatorQueuesRetrySteerInput, EnvironmentId } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { useContext } from "react";

// Outlives the cards and the sheet. Both can unmount while a command still runs.
const inFlightAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-queue-items-in-flight"),
);

/** Runs `work` alone for its key. Returns null when other work holds the key. */
export async function runExclusive<A>(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  work: () => Promise<A>,
): Promise<A | null> {
  const held = registry.get(inFlightAtom);
  if (held.has(key)) return null;
  registry.set(inFlightAtom, new Set(held).add(key));
  try {
    return await work();
  } finally {
    registry.set(
      inFlightAtom,
      new Set([...registry.get(inFlightAtom)].filter((other) => other !== key)),
    );
  }
}

export const queueItemKey = (
  environmentId: EnvironmentId,
  { targetKind, id }: CoordinatorQueuesRetrySteerInput,
) => JSON.stringify([environmentId, targetKind, id]);

/** One command at a time for one key, on every surface that uses it. */
export function useExclusiveCommand(key: string) {
  const registry = useContext(RegistryContext);
  return {
    pending: useAtomValue(inFlightAtom, (held) => held.has(key)),
    exclusive: <A>(work: () => Promise<A>) => runExclusive(registry, key, work),
  };
}

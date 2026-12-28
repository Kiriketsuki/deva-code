import { inFlightAtom, runExclusive } from "@deva/client-runtime/state/queue-items-in-flight";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useContext } from "react";

/** One command at a time for one key, on every surface that uses it. */
export function useExclusiveCommand(key: string) {
  const registry = useContext(RegistryContext);
  return {
    pending: useAtomValue(inFlightAtom, (held) => held.has(key)),
    exclusive: <A>(work: () => Promise<A>) => runExclusive(registry, key, work),
  };
}

import { AsyncResult } from "effect/reactivity";

interface HostRequestSnapshot<A, E> {
  readonly accountId: string | null;
  readonly result: AsyncResult.AsyncResult<A, E>;
}

export function hostRequestSnapshot<A, E>(
  last: HostRequestSnapshot<A, E>,
  current: HostRequestSnapshot<A, E>,
  active: boolean,
): HostRequestSnapshot<A, E> {
  if (last.accountId !== current.accountId) return current;
  if (!active || current.result === last.result) return last;
  // A long pause can outlive the query's idle TTL. Keep the list until the new query answers.
  if (AsyncResult.isInitial(current.result) && AsyncResult.isSuccess(last.result)) return last;
  return current;
}

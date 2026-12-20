/**
 * Remembers failed attempts per key, so a caller skips a key until its cooldown ends.
 * The caller passes the clock reading, so a test controls time with the Effect clock.
 */
export interface RetryCooldown {
  readonly isCoolingDown: (key: string, nowMs: number) => boolean;
  readonly recordFailure: (key: string, nowMs: number) => void;
  readonly recordSuccess: (key: string) => void;
}

export function makeRetryCooldown(cooldownMs: number): RetryCooldown {
  const retryAtByKey = new Map<string, number>();
  return {
    isCoolingDown: (key, nowMs) => nowMs < (retryAtByKey.get(key) ?? 0),
    recordFailure: (key, nowMs) => {
      retryAtByKey.set(key, nowMs + cooldownMs);
    },
    recordSuccess: (key) => {
      retryAtByKey.delete(key);
    },
  };
}

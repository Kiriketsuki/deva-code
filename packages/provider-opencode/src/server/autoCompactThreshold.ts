// OpenCode 1.x's own constants: session/overflow.ts COMPACTION_BUFFER and
// provider/transform.ts OUTPUT_TOKEN_MAX (OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX overrides it).
const OPENCODE_COMPACTION_BUFFER = 20_000;
export const OPENCODE_OUTPUT_TOKEN_MAX = 32_000;

export interface OpenCodeCompactionConfig {
  readonly auto?: boolean | undefined;
  /** OpenCode 1.x name for the token reserve. */
  readonly reserved?: number | undefined;
  /** OpenCode 2.x name for the same reserve. */
  readonly buffer?: number | undefined;
}

export interface OpenCodeContextLimit {
  readonly context: number;
  readonly input?: number | undefined;
  readonly output: number;
}

/** Where OpenCode starts compacting on its own (session/overflow.ts), or undefined when it never does. */
export function openCodeAutoCompactThreshold(input: {
  readonly limit: OpenCodeContextLimit | undefined;
  readonly compaction: OpenCodeCompactionConfig | undefined;
  readonly outputTokenMax: number;
}): number | undefined {
  const { limit, compaction } = input;
  if (limit === undefined || limit.context === 0 || compaction?.auto === false) return undefined;
  const maxOutput = Math.min(limit.output, input.outputTokenMax) || input.outputTokenMax;
  const reserve = compaction?.buffer ?? compaction?.reserved;
  const usable = limit.input
    ? limit.input - (reserve ?? Math.min(OPENCODE_COMPACTION_BUFFER, maxOutput))
    : limit.context - maxOutput;
  return usable > 0 ? Math.floor(usable) : undefined;
}

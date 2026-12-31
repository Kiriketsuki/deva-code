import type { RunId } from "@deva/contracts";
import * as Effect from "effect/Effect";

import type { Authority } from "../src/bots/BotRunAuthority.ts";

// Partial services model ordinary threads only. A Bot attempt requires the real store.
const unexpected = () => Effect.die(new Error("This fixture has no Bot admission."));

export const ordinaryThreadAuthority: Authority = {
  enforces: () => false,
  genericTools: ({ botAttempt }) => (botAttempt ? unexpected() : Effect.undefined),
  ordinary: () => Effect.undefined,
  isRestricted: () => Effect.succeed(false),
  protectedRun: () => Effect.succeed(false),
  queued: () => Effect.succeed(new Set<RunId>()),
  checkAttempt: unexpected,
  withAttempt: unexpected,
  answer: unexpected,
  guard: unexpected,
  preflight: unexpected,
  record: unexpected,
  restore: unexpected,
};

import { type BotChange, type BotSubscribeInput, WS_METHODS } from "@deva/contracts";
import * as Stream from "effect/Stream";
import type { RpcSession } from "./session.ts";

export function botChanges(session: RpcSession, input: BotSubscribeInput) {
  return Stream.suspend(() => {
    let sequence = input.afterSequence;
    return session.client[WS_METHODS.botsSubscribe](input).pipe(
      // Advance the cursor between frames even when the transport delivers a batch.
      Stream.rechunk(1),
      Stream.filter((frame) => frame.sequence > sequence),
      Stream.map((frame): BotChange => {
        const gap = frame.sequence !== sequence + 1;
        sequence = frame.sequence;
        return gap && frame.kind !== "counts" ? { kind: "reset", sequence } : frame;
      }),
    );
  });
}

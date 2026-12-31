import type { BotError, ProviderInstanceId, ThreadId } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { BotMemoryControls } from "./BotMemoryControls.ts";
import type { Attempt } from "./BotRunAuthority.ts";
import { failure } from "./botMemoryViews.ts";

type View = Effect.Success<ReturnType<BotMemoryControls["Service"]["openView"]>>;
const lookup = "deva_bot_memory_lookup";
const decode = Schema.decodeUnknownEffect(Schema.Struct({ query: Schema.String }), {
  onExcessProperty: "error",
});

export const make = Effect.fn("BotProviderHost.make")(function* (
  view: View | undefined,
  instanceId: ProviderInstanceId,
  checked: <A>(effect: Effect.Effect<A, BotError>) => Effect.Effect<A, BotError>,
  coordinate?: (input: unknown) => Effect.Effect<string, BotError>,
) {
  // The ledger charges the index once per invocation. Validate before reusing its text.
  const index = view ? yield* checked(view.contextIndex()) : "";
  const getKiokuMemoryContext = Effect.fn("BotProviderHost.context")(function* (
    provider?: ProviderInstanceId,
  ) {
    if (provider !== undefined && provider !== instanceId) return yield* failure("source_denied");
    return yield* checked(Effect.succeed(index));
  });
  const callTool = Effect.fn("BotProviderHost.callTool")(function* (
    name: string | undefined,
    input: unknown,
  ) {
    if (name === "deva_bot" && coordinate) {
      const result = yield* checked(Effect.result(coordinate(input)));
      return result._tag === "Success" ? result.success : yield* Effect.fail(result.failure);
    }
    if (!view || name !== lookup) return yield* failure("source_denied");
    const { query } = yield* decode(input).pipe(
      Effect.mapError(() => ({ _tag: "BotError", reason: "invalid_input" }) as const),
    );
    if (query.length > 256 || !query.trim() || /^[*%_?\s]+$/.test(query))
      return yield* failure("invalid_input");
    return yield* checked(view.lookup(query.trim()));
  });
  const tools: readonly string[] = view ? (coordinate ? [lookup, "deva_bot"] : [lookup]) : [];
  return { getKiokuMemoryContext, mcp: { tools, callTool } };
});
export type Host = Effect.Success<ReturnType<typeof make>>;
export const current = Context.Reference<
  (Attempt & { readonly threadId: ThreadId; readonly host: Host }) | undefined
>("deva/bots/BotProviderHost", {
  defaultValue: () => undefined,
});

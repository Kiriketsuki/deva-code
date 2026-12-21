import type { GovernanceEvent } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

/**
 * Publishes governance events. The event bus subscribes through `subscribe`, so this service needs
 * no change when that bus lands. Each event is also logged for the audit trail.
 */
export class GovernanceEventSink extends Context.Service<
  GovernanceEventSink,
  {
    readonly publish: (event: GovernanceEvent) => Effect.Effect<void>;
    readonly subscribe: Stream.Stream<GovernanceEvent>;
  }
>()("deva/orchestration-v2/GovernanceEventSink") {}

const make = Effect.gen(function* () {
  const hub = yield* PubSub.unbounded<GovernanceEvent>();

  const publish: GovernanceEventSink["Service"]["publish"] = Effect.fn(
    "GovernanceEventSink.publish",
  )(function* (event) {
    yield* Effect.logInfo(
      "Governance event.",
      event.type === "governance.merge.executed"
        ? { ...event }
        : { type: event.type, actor: event.actor },
    );
    yield* PubSub.publish(hub, event);
  });

  return GovernanceEventSink.of({ publish, subscribe: Stream.fromPubSub(hub) });
});

export const layer = Layer.effect(GovernanceEventSink, make);

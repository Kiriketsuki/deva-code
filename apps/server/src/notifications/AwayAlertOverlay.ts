import type { CoordinatorNeedsYouId, ThreadId } from "@deva/contracts";
import type { ProjectThreadAwarenessV2Input } from "@deva/shared/agentAwareness";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

type Entry = NonNullable<ProjectThreadAwarenessV2Input["awayAlert"]> & {
  readonly needsYouId?: CoordinatorNeedsYouId | undefined;
};

export class AwayAlertOverlay extends Context.Service<AwayAlertOverlay, Map<ThreadId, Entry>>()(
  "deva/notifications/AwayAlertOverlay",
) {}

export const layer = Layer.effect(
  AwayAlertOverlay,
  Effect.sync(() => new Map<ThreadId, Entry>()),
);

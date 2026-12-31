import type {
  BotDefinition,
  BotError,
  BotInvocationId,
  BotRef,
  BotResources,
  ModelSelection,
  ProviderDriverKind,
} from "@deva/contracts";
import { modelSelectionsEqual } from "@deva/shared/model";
import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import type * as Scope from "effect/Scope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { Attempt, Grant } from "./BotRunAuthority.ts";
import type { Host } from "./BotProviderHost.ts";
import { digest, failure } from "./botMemoryViews.ts";

type Computer = BotResources["computer"];
type Assignment = {
  readonly ref: BotRef;
  readonly computer: Exclude<Computer, { kind: "unassigned" }>;
  readonly generation: number;
  readonly trustedPrivateHost: boolean;
  readonly online: boolean;
  readonly lease: Attempt & { readonly invocationId: BotInvocationId };
};

export interface Profile {
  readonly selection: ModelSelection;
  readonly driver: ProviderDriverKind;
  readonly revision: number;
  readonly replay?: boolean;
  readonly isolated: boolean;
  readonly nativeMemoryDisabled: boolean;
  readonly restrictedTools: boolean;
  readonly approvals: boolean;
  readonly stop: boolean;
}

export interface Target extends Assignment {
  readonly profile: Profile;
  readonly openSession: (
    input: ProviderAdapter.ProviderAdapterOpenSessionInput & {
      readonly host: Host;
      readonly contextIndex: string;
      readonly standingAuthority: "ask-first";
      readonly suppression: Readonly<Record<string, false | "1">>;
    },
  ) => Effect.Effect<
    ProviderAdapter.ProviderAdapterSessionRuntime,
    ProviderAdapter.ProviderAdapterError,
    Scope.Scope
  >;
}

// The controller owns the lease. A provider never supplies a target or a profile.
type Resolve = (grant: Grant) => Effect.Effect<Target | undefined, BotError>;

export function fakeGuest(initial: Target) {
  let current = initial;
  return {
    resolve: () => Effect.sync(() => (current.computer.kind === "personal" ? current : undefined)),
    setOnline: (online: boolean) => {
      current = { ...current, online };
    },
    replace: (target: Target) => {
      current = target;
    },
  };
}

export function compatible(profile: Profile) {
  const replay =
    profile.driver === "acpRegistry" &&
    profile.replay === true &&
    profile.selection.instanceId === "devReplay";
  const native =
    (profile.driver === "codex" || profile.driver === "claudeAgent") &&
    !profile.replay &&
    profile.selection.instanceId !== "devReplay";
  return (
    (replay || native) &&
    profile.selection.model.trim().length > 0 &&
    profile.selection.model.trim().toLowerCase() !== "default" &&
    profile.isolated === true &&
    profile.nativeMemoryDisabled === true &&
    profile.restrictedTools === true &&
    profile.approvals === true &&
    profile.stop === true &&
    Number.isSafeInteger(profile.revision) &&
    profile.revision > 0
  );
}

const make = (resolve: Resolve) => {
  const acquire = Effect.fn("BotComputer.acquire")(function* (
    grant: Grant,
    attempt: Attempt,
    definition: BotDefinition,
  ) {
    const c = grant.context;
    const { computer } = definition.resources;
    const { route } = definition;
    if (
      (c.source !== "web" &&
        c.source !== "mobile" &&
        !(c.source === "directive" && grant.ownerLink)) ||
      c.target.environmentId !== c.ref.homeEnvironmentId ||
      digest(c.ref) !== digest(definition.ref) ||
      definition.revision !== c.revision ||
      c.memoryGeneration !== definition.resources.memory.generation ||
      grant.limit.runtimeMode !== "approval-required"
    )
      return yield* failure("source_denied");
    if (
      computer.kind === "unassigned" ||
      route.mode !== "off" ||
      route.candidates.length ||
      route.primary.model.toLowerCase() === "default"
    )
      return yield* failure("capability_missing");
    const target = yield* resolve(grant);
    if (!target) return yield* failure("capability_missing");
    if (
      digest(target.ref) !== digest(c.ref) ||
      digest(target.computer) !== digest(computer) ||
      target.generation !== c.computerGeneration ||
      !Number.isSafeInteger(target.generation) ||
      target.generation < 1
    )
      return yield* failure("generation_conflict");
    if (
      computer.kind === "host" &&
      (computer.environmentId !== c.ref.homeEnvironmentId || target.trustedPrivateHost !== true)
    )
      return yield* failure("source_denied");
    const { lease, profile } = target;
    if (
      lease.invocationId !== c.invocationId ||
      lease.runId !== attempt.runId ||
      lease.attemptId !== attempt.attemptId ||
      lease.fence !== attempt.fence ||
      lease.fence !== c.fence
    )
      return yield* failure("policy_changed");
    if (!target.online) return yield* failure("computer_offline");
    if (!compatible(profile) || !modelSelectionsEqual(profile.selection, route.primary))
      return yield* failure("capability_missing");
    return target;
  });
  return { acquire };
};

export class BotComputer extends Context.Service<BotComputer, ReturnType<typeof make>>()(
  "deva/bots/BotComputer",
) {}
export const layer = (resolve: Resolve) => Layer.succeed(BotComputer, make(resolve));

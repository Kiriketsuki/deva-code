import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { SourceControlProviderKind } from "@deva/contracts";

import { WITHHELD_LOGIN } from "../provider/withheldLogin.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { SourceControlDrivers } from "./builtInDrivers.ts";

/** What the forge of a checkout adds to the environment of the agents working in it. */
export class AgentSourceControlEnvironment extends Context.Service<
  AgentSourceControlEnvironment,
  {
    readonly forCheckout: (
      cwd: string,
    ) => Effect.Effect<Readonly<Record<string, Redacted.Redacted<string>>>>;
  }
>()("deva/sourceControl/AgentSourceControlEnvironment") {}

/**
 * Replaces a chosen login that the server cannot read. `gh` refuses the fixed text. Without it, `gh`
 * would act as the active login of the machine, which can be another account.
 */
export const UNREADABLE_LOGIN: Readonly<Record<string, Redacted.Redacted<string>>> = {
  GH_TOKEN: Redacted.make(WITHHELD_LOGIN),
  GITHUB_TOKEN: Redacted.make(WITHHELD_LOGIN),
};

export const isUnreadableLogin = (
  variables: Readonly<Record<string, Redacted.Redacted<string>>> | undefined,
): boolean => {
  const token = variables?.GH_TOKEN;
  return token !== undefined && Redacted.value(token) === WITHHELD_LOGIN;
};

const CHECKOUT_LIMIT = 256;

const NONE: Readonly<Record<string, Redacted.Redacted<string>>> = {};
const none = AgentSourceControlEnvironment.of({
  forCheckout: Effect.fn("AgentSourceControlEnvironment.none")(function* () {
    return yield* Effect.succeed(NONE);
  }),
});

// Runtimes without source control, such as the CLI's, build the orchestration runtime too, so
// both services are optional here rather than requirements every such runtime must satisfy.
export const layer = Layer.effect(
  AgentSourceControlEnvironment,
  Effect.gen(function* () {
    const identities = yield* Effect.serviceOption(
      RepositoryIdentityResolver.RepositoryIdentityResolver,
    );
    const drivers = yield* Effect.serviceOption(SourceControlDrivers);
    if (Option.isNone(identities) || Option.isNone(drivers)) {
      return none;
    }
    /** The forge of each checkout that had a login, for a turn that cannot read the repository. */
    const forges = new Map<string, SourceControlProviderKind>();
    return AgentSourceControlEnvironment.of({
      forCheckout: Effect.fn("AgentSourceControlEnvironment.forCheckout")(function* (cwd) {
        const identity = yield* identities.value
          .resolve(cwd)
          .pipe(Effect.orElseSucceed(() => null));
        // Null also stands for a git that timed out, so the driver checks the checkout again.
        const forge = identity === null ? forges.get(cwd) : identity.provider;
        if (forge === undefined) return NONE;
        const driver = yield* drivers.value.get(forge);
        const environment = yield* driver?.agentEnvironment?.(cwd) ?? Effect.succeed(NONE);
        forges.delete(cwd);
        if (environment !== "unreadable" && Object.keys(environment).length === 0) return NONE;
        forges.set(cwd, forge);
        const oldest = forges.size > CHECKOUT_LIMIT ? forges.keys().next().value : undefined;
        if (oldest !== undefined) forges.delete(oldest);
        return environment === "unreadable" ? UNREADABLE_LOGIN : environment;
      }),
    });
  }),
);

/** For runtimes without source control, such as tests and the CLI. */
export const layerNone = Layer.succeed(AgentSourceControlEnvironment, none);

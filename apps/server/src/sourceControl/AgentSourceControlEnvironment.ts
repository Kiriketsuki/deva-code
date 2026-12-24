import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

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
    return AgentSourceControlEnvironment.of({
      forCheckout: Effect.fn("AgentSourceControlEnvironment.forCheckout")(function* (cwd) {
        const identity = yield* identities.value
          .resolve(cwd)
          .pipe(Effect.orElseSucceed(() => null));
        // Null also stands for a git that timed out, so each forge looks at the checkout itself.
        const forges = identity === null ? drivers.value.kinds : [identity.provider];
        for (const forge of forges) {
          const driver = forge === undefined ? null : yield* drivers.value.get(forge);
          if (driver?.agentEnvironment === undefined) continue;
          const environment = yield* driver.agentEnvironment(cwd);
          if (environment === "unreadable") return UNREADABLE_LOGIN;
          if (Object.keys(environment).length > 0) return environment;
        }
        return NONE;
      }),
    });
  }),
);

/** For runtimes without source control, such as tests and the CLI. */
export const layerNone = Layer.succeed(AgentSourceControlEnvironment, none);

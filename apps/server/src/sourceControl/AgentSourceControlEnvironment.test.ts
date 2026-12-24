import { expect, it } from "@effect/vitest";
import { type RepositoryIdentity, SourceControlProviderKind } from "@deva/contracts";
import type { AgentEnvironment } from "@deva/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as AgentSourceControlEnvironment from "./AgentSourceControlEnvironment.ts";
import { SourceControlDrivers } from "./builtInDrivers.ts";

const github = SourceControlProviderKind.make("github");

it.effect("never reads a failed look at the repository as no login chosen", () => {
  const state = {
    identity: null as { readonly provider?: SourceControlProviderKind } | null,
    login: { GH_TOKEN: Redacted.make("made-up-token") } as AgentEnvironment,
  };
  const layer = AgentSourceControlEnvironment.layer.pipe(
    Layer.provide(
      Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
        resolve: () => Effect.sync(() => state.identity as RepositoryIdentity | null),
      } as unknown as RepositoryIdentityResolver.RepositoryIdentityResolver["Service"]),
    ),
    Layer.provide(
      Layer.succeed(SourceControlDrivers, {
        kinds: [github],
        get: () => Effect.succeed({ agentEnvironment: () => Effect.sync(() => state.login) }),
        loaded: () => [],
      } as unknown as SourceControlDrivers["Service"]),
    ),
  );
  return Effect.gen(function* () {
    const environment = yield* AgentSourceControlEnvironment.AgentSourceControlEnvironment;
    const turn = environment
      .forCheckout("/repo")
      .pipe(
        Effect.map((variables) =>
          Object.fromEntries(
            Object.entries(variables).map(([name, value]) => [name, Redacted.value(value)]),
          ),
        ),
      );
    const fixedText = {
      GH_TOKEN: "withheld-by-deva-code",
      GITHUB_TOKEN: "withheld-by-deva-code",
    };
    // A resolver that timed out and one that found nothing both answer null, so the driver looks.
    expect(yield* turn).toEqual({ GH_TOKEN: "made-up-token" });
    state.login = "unreadable";
    expect(yield* turn).toEqual(fixedText);
    state.login = {};
    expect(yield* turn).toEqual({});

    state.identity = { provider: github };
    state.login = "unreadable";
    expect(yield* turn).toEqual(fixedText);
    // The resolver read this repository, and no known forge hosts it.
    state.identity = {};
    expect(yield* turn).toEqual({});
  }).pipe(Effect.provide(layer));
});

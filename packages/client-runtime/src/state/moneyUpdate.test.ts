import {
  AuthSettingsWriteScope,
  EnvironmentId,
  WS_METHODS,
  type AuthSessionState,
  type MoneyMutation,
} from "@deva/contracts";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createServerEnvironmentAtoms } from "./server.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

const environmentId = EnvironmentId.make("env-1");
const remove: MoneyMutation = { type: "remove", id: "global:monthly:global" };
const save: MoneyMutation = {
  type: "save",
  budget: {
    id: "global:monthly:global",
    scope: "global",
    target: "global",
    period: "monthly",
    limit: 5,
    thresholds: [75],
    hard: false,
  },
};

it.effect("sends each money command that overlaps another, and shares identical ones", () =>
  Effect.gen(function* () {
    const removeReply = yield* Deferred.make<void>();
    const saveReply = yield* Deferred.make<void>();
    const sent: string[] = [];
    const client = {
      [WS_METHODS.serverMoneyUpdate]: (input: MoneyMutation) => {
        sent.push(input.type);
        return Deferred.await(input.type === "remove" ? removeReply : saveReply);
      },
    } as unknown as RpcSession["client"];
    const supervisor = EnvironmentSupervisor.of({
      target: { environmentId, label: "Local" },
      session: yield* SubscriptionRef.make(Option.some({ client })),
    } as unknown as EnvironmentSupervisor["Service"]);
    const environment = EnvironmentRegistry.of({
      run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
    } as Pick<EnvironmentRegistry["Service"], "run"> as EnvironmentRegistry["Service"]);
    const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, environment));
    const { moneyUpdate } = createServerEnvironmentAtoms<never, never>(runtime as never, {
      initialConfigValueAtom: () => Atom.make(null),
    });
    const session = {
      authenticated: true,
      scopes: [AuthSettingsWriteScope],
      auth: {},
    } as unknown as AuthSessionState;
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() =>
        AtomRegistry.make({
          initialValues: [
            [
              createEnvironmentSessionAtoms(runtime).sessionStateAtom(environmentId),
              AsyncResult.success(session),
            ],
          ],
        }),
      ),
      (current) => Effect.sync(() => current.dispose()),
    );
    const run = (input: MoneyMutation) =>
      Effect.forkChild(moneyUpdate.run(registry, { environmentId, input }), {
        startImmediately: true,
      });

    const removing = yield* run(remove);
    const saving = yield* run(save);
    const savingAgain = yield* run({ ...save, budget: { ...save.budget } });
    expect(sent).toEqual(["remove", "save"]);

    yield* Deferred.succeed(removeReply, undefined);
    expect(Exit.isSuccess(yield* Effect.exit(Fiber.join(removing)))).toBe(true);
    expect(saving.pollUnsafe()).toBeUndefined();

    yield* Deferred.succeed(saveReply, undefined);
    yield* Fiber.join(saving);
    yield* Fiber.join(savingAgain);
    expect(sent).toEqual(["remove", "save"]);
  }).pipe(Effect.scoped),
);

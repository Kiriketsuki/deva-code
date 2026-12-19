import { type AuthEnvironmentScope, type AuthSessionState, EnvironmentId } from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createMemoryGraphState, resetFallbackMemoryGraph } from "./memoryGraph.ts";
import { awaitAtomResult } from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

/** Shared test harness: a fake connected environment with a scripted RPC client. */

function makeConnectedState(): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
}

function makeSessionResponse(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };
}

export const makeMemoryTestHarness = Effect.fn("MemoryGraphTest.makeHarness")(function* (options: {
  readonly environmentId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly kiokuMemoryCapability?: boolean;
  readonly rpcOverrides?: Record<string, (input: unknown) => Effect.Effect<unknown, unknown>>;
}) {
  const envId = EnvironmentId.make(options.environmentId);
  resetFallbackMemoryGraph(envId);
  yield* Effect.addFinalizer(() => Effect.sync(() => resetFallbackMemoryGraph(envId)));

  const target = new PrimaryConnectionTarget({
    environmentId: envId,
    label: options.environmentId,
    httpBaseUrl: "https://memory.example.test",
    wsBaseUrl: "wss://memory.example.test",
  });
  const prepared: PreparedConnection = {
    environmentId: envId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: "wss://memory.example.test/ws",
    httpAuthorization: { _tag: "Bearer", token: "test-token" },
    target,
  };

  const rpcSession = {
    client: (options.rpcOverrides ?? {}) as unknown as RpcSession["client"],
    initialConfig: Effect.succeed({
      environment: {
        capabilities: {
          repositoryIdentity: false,
          ...(options.kiokuMemoryCapability === true ? { kiokuMemory: true } : {}),
        },
      },
    }),
    closed: Effect.never,
  } as unknown as RpcSession;

  const stateRef = yield* SubscriptionRef.make(makeConnectedState());
  const sessionRef = yield* SubscriptionRef.make(Option.some(rpcSession));
  const preparedRef = yield* SubscriptionRef.make(Option.some(prepared));

  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: stateRef,
    session: sessionRef,
    prepared: preparedRef,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _id,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);

  const envRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(stateRef),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, envRegistry),
      RpcHttp.layerRemoteHttpClient(() =>
        Promise.resolve(Response.json(makeSessionResponse(options.scopes))),
      ),
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );

  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
    Effect.sync(() => reg.dispose()),
  );

  // Prime session state atom so permissionAtom & authorize see the resolved grants immediately.
  const sessionAtoms = createEnvironmentSessionAtoms(runtime);
  yield* awaitAtomResult(registry, sessionAtoms.sessionStateAtom(envId));

  const memory = createMemoryGraphState(runtime);
  return { envId, registry, memory, sessionRef };
});

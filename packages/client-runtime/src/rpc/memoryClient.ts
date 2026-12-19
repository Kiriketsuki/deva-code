import {
  clientRpcRequiredScopes,
  type EnvironmentAuthorizationError,
  type KiokuMemoryRpcError,
  type EnvironmentId,
  type KiokuMemoryGraphSnapshot,
  MEMORY_WS_METHODS,
  type MemoryFactLinkInput,
  MemoryFactLinkResult,
  type MemoryFactRetireInput,
  MemoryFactRetireResult,
  type MemoryFactUnlinkInput,
  MemoryFactUnlinkResult,
  type MemoryFactUpsertInput,
  MemoryFactUpsertResult,
  type MemoryGitSyncInput,
  MemoryGitSyncResult,
  type MemoryGraphGetInput,
  type MemoryProblemMergeInput,
  MemoryProblemMergeResult,
  type MemorySimObserveInput,
  MemorySimObserveResult,
  type MemoryWsMethod,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-i18n";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { translatableMessage } from "../errors/translatable.ts";
import { RpcPermissionGuard } from "./client.ts";
import {
  linkFallbackFacts,
  mergeFallbackProblems,
  observeFallbackAttempt,
  readFallbackMemoryGraph,
  resetFallbackMemoryGraph,
  retireFallbackFact,
  seedFallbackMemoryGraph,
  syncFallbackGit,
  unlinkFallbackFacts,
  upsertFallbackFact,
} from "./memoryFallbackStore.ts";
import { MemoryGraphError } from "./memoryGraphError.ts";
import type {
  MemoryFactLinkWriteResult,
  MemoryFactUnlinkWriteResult,
  MemoryFactWriteResult,
  MemoryGitSyncWriteResult,
  MemoryMergeWriteResult,
  MemoryObserveWriteResult,
} from "./memoryWriteResults.ts";
import { createSampleMemoryGraphSnapshot } from "./memorySampleGraph.ts";
import {
  decodeKiokuGraphPayload,
  encodeMemoryRequest,
  mapMemoryRpcError,
  renameWireKeys,
} from "./memoryWireCodec.ts";

export {
  createSampleMemoryGraphSnapshot,
  MemoryGraphError,
  resetFallbackMemoryGraph,
  seedFallbackMemoryGraph,
};

type MemoryRpcError = MemoryGraphError | EnvironmentAuthorizationError;
type MemoryEnv = EnvironmentSupervisor.EnvironmentSupervisor;

export const withMemoryPermissionGuard =
  (
    authorize: (
      environmentId: EnvironmentId,
      method: string,
      input: unknown,
    ) => Effect.Effect<void, EnvironmentAuthorizationError>,
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, RpcPermissionGuard, { authorize });

const authorizeMemoryRequest = Effect.fn("MemoryRpc.authorize")(function* (
  method: MemoryWsMethod,
  input: unknown,
) {
  if (clientRpcRequiredScopes(method, input).length === 0) return;
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const guard = yield* RpcPermissionGuard;
  yield* guard.authorize(supervisor.target.environmentId, method, input);
});

type ServerRpcFailure =
  | EnvironmentAuthorizationError
  | MemoryGraphError
  | KiokuMemoryRpcError
  | Error;
type ResultDecoder<A> = (raw: unknown) => Effect.Effect<A, MemoryGraphError>;
type ResultAdapter<Wire, Input, A> = (wire: Wire, input: Input) => A;

/**
 * Environments whose session client exposed a `memory.*` handler at least once. After a
 * disconnect, a write to one of them must fail instead of landing in the fallback store, which
 * the server never sees.
 */
const liveMemoryEnvironments = new Set<EnvironmentId>();

/**
 * Calls the live `memory.*` handler when the session client exposes the method. It returns none
 * when no session exists or the client lacks the method, and the caller then uses the fallback
 * store. A disconnected environment that never had a live handler also reaches the fallback.
 */
const tryInvokeServerMemoryRpc = Effect.fn("MemoryRpc.tryInvokeServer")(function* <A>(
  method: MemoryWsMethod,
  input: unknown,
  decodeResult: ResultDecoder<A>,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const sessionOption = yield* SubscriptionRef.get(supervisor.session);
  if (Option.isNone(sessionOption)) return Option.none<A>();
  const handler = (sessionOption.value.client as unknown as Record<string, unknown>)[method];
  if (typeof handler !== "function") return Option.none<A>();
  liveMemoryEnvironments.add(supervisor.target.environmentId);

  const invoke = handler as (payload: unknown) => Effect.Effect<unknown, ServerRpcFailure>;
  const raw = yield* invoke(input).pipe(Effect.mapError(mapMemoryRpcError));
  return Option.some(yield* decodeResult(raw));
});

const resultDecoder =
  <A, E extends { readonly message: string }>(
    method: MemoryWsMethod,
    decode: (input: unknown) => Effect.Effect<A, E>,
  ): ResultDecoder<A> =>
  (raw) =>
    decode(renameWireKeys(raw)).pipe(
      Effect.mapError(
        (error) =>
          new MemoryGraphError({
            code: "transport",
            message: `Invalid ${method} response: ${error.message}`,
          }),
      ),
    );

const decodeUpsertResult = resultDecoder(
  MEMORY_WS_METHODS.factUpsert,
  Schema.decodeUnknownEffect(MemoryFactUpsertResult),
);
const decodeRetireResult = resultDecoder(
  MEMORY_WS_METHODS.factRetire,
  Schema.decodeUnknownEffect(MemoryFactRetireResult),
);
const decodeLinkResult = resultDecoder(
  MEMORY_WS_METHODS.factLink,
  Schema.decodeUnknownEffect(MemoryFactLinkResult),
);
const decodeUnlinkResult = resultDecoder(
  MEMORY_WS_METHODS.factUnlink,
  Schema.decodeUnknownEffect(MemoryFactUnlinkResult),
);
const decodeObserveResult = resultDecoder(
  MEMORY_WS_METHODS.simObserve,
  Schema.decodeUnknownEffect(MemorySimObserveResult),
);
const decodeMergeResult = resultDecoder(
  MEMORY_WS_METHODS.problemMerge,
  Schema.decodeUnknownEffect(MemoryProblemMergeResult),
);
const decodeGitSyncResult = resultDecoder(
  MEMORY_WS_METHODS.gitSync,
  Schema.decodeUnknownEffect(MemoryGitSyncResult),
);
const decodeGraphResult: ResultDecoder<KiokuMemoryGraphSnapshot> = (raw) =>
  decodeKiokuGraphPayload(raw, MEMORY_WS_METHODS.graphGet);

/** Runs the live RPC when available, otherwise the fallback store. */
const dispatchWrite = Effect.fn("MemoryRpc.dispatchWrite")(function* <Wire, A, Input>(
  method: MemoryWsMethod,
  decodeResult: ResultDecoder<Wire>,
  adapt: ResultAdapter<Wire, Input, A>,
  input: Input,
  fallback: (environmentId: EnvironmentId, input: Input) => Effect.Effect<A, MemoryGraphError>,
): Effect.fn.Return<A, MemoryRpcError, MemoryEnv> {
  yield* authorizeMemoryRequest(method, input);
  // The input schema trims and validates, so the fallback store sees the same input.
  const payload = (yield* encodeMemoryRequest(method, input)) as Input;
  const remote = yield* tryInvokeServerMemoryRpc(method, payload, decodeResult);
  if (Option.isSome(remote)) return adapt(remote.value, payload);
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const environmentId = supervisor.target.environmentId;
  if (liveMemoryEnvironments.has(environmentId)) {
    return yield* new MemoryGraphError({
      code: "transport",
      ...translatableMessage(msg`Memory server is disconnected. The write was not saved.`),
    });
  }
  return yield* fallback(environmentId, payload);
});

export const fetchMemoryGraph = Effect.fn("MemoryRpc.fetchGraph")(function* (
  input: MemoryGraphGetInput = {},
): Effect.fn.Return<KiokuMemoryGraphSnapshot, MemoryRpcError, MemoryEnv> {
  const payload = yield* encodeMemoryRequest(MEMORY_WS_METHODS.graphGet, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.graphGet,
    payload,
    decodeGraphResult,
  );
  if (Option.isSome(remote)) return { ...remote.value, source: remote.value.source ?? "server" };
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  return readFallbackMemoryGraph(supervisor.target.environmentId, input);
});

export const upsertMemoryFact = (input: MemoryFactUpsertInput) =>
  dispatchWrite(
    MEMORY_WS_METHODS.factUpsert,
    decodeUpsertResult,
    (fact): MemoryFactWriteResult => ({ fact }),
    input,
    upsertFallbackFact,
  );

export const retireMemoryFact = (input: MemoryFactRetireInput) =>
  dispatchWrite(
    MEMORY_WS_METHODS.factRetire,
    decodeRetireResult,
    (fact): MemoryFactWriteResult => ({ fact }),
    input,
    retireFallbackFact,
  );

export const linkMemoryFacts = (input: MemoryFactLinkInput) =>
  dispatchWrite(
    MEMORY_WS_METHODS.factLink,
    decodeLinkResult,
    (link): MemoryFactLinkWriteResult => ({ link }),
    input,
    linkFallbackFacts,
  );

export const unlinkMemoryFacts = (input: MemoryFactUnlinkInput) =>
  dispatchWrite(
    MEMORY_WS_METHODS.factUnlink,
    decodeUnlinkResult,
    ({ removed }): MemoryFactUnlinkWriteResult => ({ removed }),
    input,
    unlinkFallbackFacts,
  );

export const observeMemoryAttempt = (input: MemorySimObserveInput) =>
  dispatchWrite(
    MEMORY_WS_METHODS.simObserve,
    decodeObserveResult,
    (attempt): MemoryObserveWriteResult => ({ attempt }),
    input,
    observeFallbackAttempt,
  );

export const mergeMemoryProblems = (input: MemoryProblemMergeInput) =>
  dispatchWrite(
    MEMORY_WS_METHODS.problemMerge,
    decodeMergeResult,
    (targetProblem, request): MemoryMergeWriteResult => ({
      targetProblem,
      mergedProblemId: request.from,
    }),
    input,
    mergeFallbackProblems,
  );

export const syncMemoryGit = (input: MemoryGitSyncInput = {}) =>
  dispatchWrite(
    MEMORY_WS_METHODS.gitSync,
    decodeGitSyncResult,
    ({ status }): MemoryGitSyncWriteResult => ({ gitSync: status }),
    input,
    (environmentId) => syncFallbackGit(environmentId),
  );

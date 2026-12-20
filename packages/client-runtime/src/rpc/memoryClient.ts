import {
  type EnvironmentAuthorizationError,
  type EnvironmentId,
  type KiokuMemoryGraphSnapshot,
  WS_METHODS,
  type MemoryFactLinkInput,
  KiokuFactLink,
  type MemoryFactRetireInput,
  type MemoryFactUnlinkInput,
  MemoryFactUnlinkResult,
  type MemoryFactUpsertInput,
  KiokuFact,
  type MemoryGitSyncInput,
  KiokuGitSyncResult,
  type MemoryGraphGetInput,
  type MemoryProblemMergeInput,
  MemoryGraphProblem,
  type MemorySimObserveInput,
  KiokuAttempt,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-i18n";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { translatableMessage } from "../errors/translatable.ts";
import { type EnvironmentRpcInput, requestInSession, RpcPermissionGuard } from "./client.ts";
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
  type MemoryWsMethod,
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
  if (typeof sessionOption.value.client[method] !== "function") return Option.none<A>();
  liveMemoryEnvironments.add(supervisor.target.environmentId);

  const raw = yield* requestInSession(
    sessionOption.value,
    method,
    input as EnvironmentRpcInput<MemoryWsMethod>,
  ).pipe(Effect.mapError(mapMemoryRpcError));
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
  WS_METHODS.memoryFactUpsert,
  Schema.decodeUnknownEffect(KiokuFact),
);
const decodeRetireResult = resultDecoder(
  WS_METHODS.memoryFactRetire,
  Schema.decodeUnknownEffect(KiokuFact),
);
const decodeLinkResult = resultDecoder(
  WS_METHODS.memoryFactLink,
  Schema.decodeUnknownEffect(KiokuFactLink),
);
const decodeUnlinkResult = resultDecoder(
  WS_METHODS.memoryFactUnlink,
  Schema.decodeUnknownEffect(MemoryFactUnlinkResult),
);
const decodeObserveResult = resultDecoder(
  WS_METHODS.memorySimObserve,
  Schema.decodeUnknownEffect(KiokuAttempt),
);
const decodeMergeResult = resultDecoder(
  WS_METHODS.memoryProblemMerge,
  Schema.decodeUnknownEffect(MemoryGraphProblem),
);
const decodeGitSyncResult = resultDecoder(
  WS_METHODS.memoryGitSync,
  Schema.decodeUnknownEffect(KiokuGitSyncResult),
);
const decodeGraphResult: ResultDecoder<KiokuMemoryGraphSnapshot> = (raw) =>
  decodeKiokuGraphPayload(raw, WS_METHODS.memoryGraphGet);

/** Runs the live RPC when available, otherwise the fallback store. */
const dispatchWrite = Effect.fn("MemoryRpc.dispatchWrite")(function* <Wire, A, Input>(
  method: MemoryWsMethod,
  decodeResult: ResultDecoder<Wire>,
  adapt: ResultAdapter<Wire, Input, A>,
  input: Input,
  fallback: (environmentId: EnvironmentId, input: Input) => Effect.Effect<A, MemoryGraphError>,
): Effect.fn.Return<A, MemoryRpcError, MemoryEnv> {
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
  const payload = yield* encodeMemoryRequest(WS_METHODS.memoryGraphGet, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    WS_METHODS.memoryGraphGet,
    payload,
    decodeGraphResult,
  );
  if (Option.isSome(remote)) return { ...remote.value, source: remote.value.source ?? "server" };
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  return readFallbackMemoryGraph(supervisor.target.environmentId, input);
});

export const upsertMemoryFact = (input: MemoryFactUpsertInput) =>
  dispatchWrite(
    WS_METHODS.memoryFactUpsert,
    decodeUpsertResult,
    (fact): MemoryFactWriteResult => ({ fact }),
    input,
    upsertFallbackFact,
  );

export const retireMemoryFact = (input: MemoryFactRetireInput) =>
  dispatchWrite(
    WS_METHODS.memoryFactRetire,
    decodeRetireResult,
    (fact): MemoryFactWriteResult => ({ fact }),
    input,
    retireFallbackFact,
  );

export const linkMemoryFacts = (input: MemoryFactLinkInput) =>
  dispatchWrite(
    WS_METHODS.memoryFactLink,
    decodeLinkResult,
    (link): MemoryFactLinkWriteResult => ({ link }),
    input,
    linkFallbackFacts,
  );

export const unlinkMemoryFacts = (input: MemoryFactUnlinkInput) =>
  dispatchWrite(
    WS_METHODS.memoryFactUnlink,
    decodeUnlinkResult,
    ({ removed }): MemoryFactUnlinkWriteResult => ({ removed }),
    input,
    unlinkFallbackFacts,
  );

export const observeMemoryAttempt = (input: MemorySimObserveInput) =>
  dispatchWrite(
    WS_METHODS.memorySimObserve,
    decodeObserveResult,
    (attempt): MemoryObserveWriteResult => ({ attempt }),
    input,
    observeFallbackAttempt,
  );

export const mergeMemoryProblems = (input: MemoryProblemMergeInput) =>
  dispatchWrite(
    WS_METHODS.memoryProblemMerge,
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
    WS_METHODS.memoryGitSync,
    decodeGitSyncResult,
    ({ status }): MemoryGitSyncWriteResult => ({ gitSync: status }),
    input,
    (environmentId) => syncFallbackGit(environmentId),
  );

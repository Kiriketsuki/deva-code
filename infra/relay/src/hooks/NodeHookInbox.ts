import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as HookInbox from "./HookInbox.ts";
import { HOOK_INBOX_MAX_BYTES, HOOK_INBOX_MAX_PER_HOOK, type HeldHook } from "./HookInboxStore.ts";
import { sendUpstream, TUNNEL_OFFLINE_STATUS } from "./upstream.ts";

const HOOK_INBOX_MAX_REQUESTS = 500;
const HOOK_INBOX_TTL_MS = 24 * 60 * 60 * 1_000;
const INITIAL_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 60_000;
const BUSY_RETRY_DELAY_MS = 5_000;
const UNREACHABLE_STATUSES = new Set([502, 503, 504, TUNNEL_OFFLINE_STATUS]);
const BUSY_STATUSES = new Set([429, 500]);

const PersistedHookSchema = Schema.Struct({
  id: Schema.String,
  receivedAt: Schema.String,
  method: Schema.String,
  rawHookId: Schema.String,
  rawToken: Schema.String,
  hookKey: Schema.String,
  query: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  bodyBase64: Schema.String,
});

const PersistedInboxStateSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    baseUrl: Schema.String,
    failures: Schema.Number,
    hooks: Schema.Array(PersistedHookSchema),
  }),
);

const decodePersistedState = Schema.decodeUnknownOption(
  Schema.fromJsonString(PersistedInboxStateSchema),
);
const encodePersistedState = Schema.encodeSync(Schema.fromJsonString(PersistedInboxStateSchema));

interface EndpointInbox {
  baseUrl: string;
  failures: number;
  hooks: Array<HeldHook>;
  activeFiber: Fiber.Fiber<void, never> | null;
}

export interface NodeHookInboxOptions {
  readonly stateFilePath?: string;
}

function toArrayBufferUint8Array(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

function classifyUpstreamOutcome(
  result: Result.Result<Option.Option<{ readonly status: number }>, unknown>,
): "unreachable" | "busy" | "delivered" {
  if (Result.isFailure(result) || Option.isNone(result.success)) {
    return "unreachable";
  }
  const { status } = result.success.value;
  if (UNREACHABLE_STATUSES.has(status)) {
    return "unreachable";
  }
  return BUSY_STATUSES.has(status) ? "busy" : "delivered";
}

/**
 * Pure-Node Effect implementation of `HookInbox` (replaces Cloudflare Durable Objects)
 * with Semaphore serialization, retry backoff, and optional JSON persistence on disk.
 */
export const layerNodeHookInbox = (options?: NodeHookInboxOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const scope = yield* Effect.scope;
      const mutex = Semaphore.makeUnsafe(1);
      const endpoints = new Map<string, EndpointInbox>();

      if (options?.stateFilePath) {
        const raw = yield* fs
          .readFileString(options.stateFilePath)
          .pipe(Effect.orElseSucceed(() => ""));
        if (raw.trim().length > 0) {
          const decoded = decodePersistedState(raw);
          if (Option.isSome(decoded)) {
            for (const [endpointKey, entry] of Object.entries(decoded.value)) {
              const hooks: Array<HeldHook> = [];
              for (const persisted of entry.hooks) {
                const bodyBytes = Base64.decode(persisted.bodyBase64);
                if (Result.isFailure(bodyBytes)) {
                  continue;
                }
                hooks.push({
                  id: persisted.id,
                  receivedAt: persisted.receivedAt,
                  method: persisted.method,
                  rawHookId: persisted.rawHookId,
                  rawToken: persisted.rawToken,
                  hookKey: persisted.hookKey,
                  query: persisted.query,
                  headers: persisted.headers,
                  body: toArrayBufferUint8Array(bodyBytes.success),
                });
              }
              if (hooks.length > 0) {
                endpoints.set(endpointKey, {
                  baseUrl: entry.baseUrl,
                  failures: entry.failures,
                  hooks,
                  activeFiber: null,
                });
              }
            }
          }
        }
      }

      const persist = Effect.fnUntraced(function* () {
        if (!options?.stateFilePath) {
          return;
        }
        const serialized: Record<
          string,
          {
            baseUrl: string;
            failures: number;
            hooks: Array<typeof PersistedHookSchema.Type>;
          }
        > = {};
        for (const [endpointKey, entry] of endpoints) {
          if (entry.hooks.length === 0) {
            continue;
          }
          serialized[endpointKey] = {
            baseUrl: entry.baseUrl,
            failures: entry.failures,
            hooks: entry.hooks.map((hook) => ({
              id: hook.id,
              receivedAt: hook.receivedAt,
              method: hook.method,
              rawHookId: hook.rawHookId,
              rawToken: hook.rawToken,
              hookKey: hook.hookKey,
              query: hook.query,
              headers: { ...hook.headers },
              bodyBase64: Base64.encode(hook.body),
            })),
          };
        }
        yield* fs.makeDirectory(path.dirname(options.stateFilePath), { recursive: true });
        yield* fs.writeFileString(options.stateFilePath, encodePersistedState(serialized));
      });

      const pruneExpired = (entry: EndpointInbox, nowMs: number) => {
        entry.hooks = entry.hooks.filter((hook) => {
          const parsed = DateTime.make(hook.receivedAt);
          if (Option.isNone(parsed)) {
            return false;
          }
          return nowMs - DateTime.toEpochMillis(parsed.value) <= HOOK_INBOX_TTL_MS;
        });
      };

      const deliverOnce = Effect.fnUntraced(function* (endpointKey: string) {
        const snapshot = yield* mutex.withPermits(1)(
          Effect.gen(function* () {
            const entry = endpoints.get(endpointKey);
            if (!entry) {
              return null;
            }
            const nowMs = yield* Clock.currentTimeMillis;
            pruneExpired(entry, nowMs);
            if (entry.hooks.length === 0) {
              endpoints.delete(endpointKey);
              yield* persist();
              return null;
            }
            return {
              baseUrl: entry.baseUrl,
              hooks: [...entry.hooks],
            };
          }),
        );
        if (snapshot === null) {
          return { nextDelayMs: null as number | null };
        }

        const busyHookKeys = new Set<string>();
        for (const hook of snapshot.hooks) {
          if (busyHookKeys.has(hook.hookKey)) {
            continue;
          }
          const deliveryResult = yield* sendUpstream(snapshot.baseUrl, hook).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
            Effect.result,
          );
          const outcome = classifyUpstreamOutcome(deliveryResult);
          if (outcome === "unreachable") {
            const retryMs = yield* mutex.withPermits(1)(
              Effect.gen(function* () {
                const entry = endpoints.get(endpointKey);
                if (!entry) {
                  return null;
                }
                entry.failures += 1;
                yield* persist();
                return Math.min(
                  INITIAL_RETRY_DELAY_MS * 2 ** Math.min(entry.failures - 1, 6),
                  MAX_RETRY_DELAY_MS,
                );
              }),
            );
            return { nextDelayMs: retryMs };
          }
          if (outcome === "busy") {
            busyHookKeys.add(hook.hookKey);
            continue;
          }
          yield* mutex.withPermits(1)(
            Effect.gen(function* () {
              const entry = endpoints.get(endpointKey);
              if (!entry) {
                return;
              }
              entry.failures = 0;
              entry.hooks = entry.hooks.filter((item) => item.id !== hook.id);
              if (entry.hooks.length === 0) {
                endpoints.delete(endpointKey);
              }
              yield* persist();
            }),
          );
        }

        return yield* mutex.withPermits(1)(
          Effect.sync(() => {
            const entry = endpoints.get(endpointKey);
            if (!entry || entry.hooks.length === 0) {
              return { nextDelayMs: null as number | null };
            }
            return {
              nextDelayMs: busyHookKeys.size > 0 ? BUSY_RETRY_DELAY_MS : 100,
            };
          }),
        );
      });

      const scheduleDeliveryLoop = Effect.fn("NodeHookInbox.deliverLoop")(function* (
        endpointKey: string,
        initialDelayMs: number,
      ) {
        let delayMs: number | null = initialDelayMs;
        while (delayMs !== null) {
          if (delayMs > 0) {
            yield* Effect.sleep(Duration.millis(delayMs));
          }
          const step = yield* deliverOnce(endpointKey);
          delayMs = step.nextDelayMs;
        }
      });

      const ensureLoopRunning = Effect.fnUntraced(function* (
        endpointKey: string,
        entry: EndpointInbox,
        delayMs: number,
      ) {
        if (entry.activeFiber !== null) {
          yield* Fiber.interrupt(entry.activeFiber);
          entry.activeFiber = null;
        }
        const loop = scheduleDeliveryLoop(endpointKey, delayMs).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("NodeHookInbox delivery failed", {
              endpointKey,
              cause: Cause.pretty(cause),
            }),
          ),
          Effect.ensuring(
            mutex.withPermits(1)(
              Effect.sync(() => {
                const entryForClear = endpoints.get(endpointKey);
                if (entryForClear) {
                  entryForClear.activeFiber = null;
                }
              }),
            ),
          ),
        );
        entry.activeFiber = yield* Effect.forkIn(loop, scope);
      });

      return Layer.succeed(
        HookInbox.HookInbox,
        HookInbox.HookInbox.of({
          hold: Effect.fn("NodeHookInbox.hold")(function ({ endpointKey, baseUrl, hook }) {
            return mutex
              .withPermits(1)(
                Effect.gen(function* () {
                  const entry = endpoints.get(endpointKey) ?? {
                    baseUrl,
                    failures: 0,
                    hooks: [],
                    activeFiber: null,
                  };
                  entry.baseUrl = baseUrl;
                  const nowMs = yield* Clock.currentTimeMillis;
                  pruneExpired(entry, nowMs);

                  if (entry.hooks.some((existing) => existing.id === hook.id)) {
                    return false;
                  }
                  if (entry.hooks.length >= HOOK_INBOX_MAX_REQUESTS) {
                    return false;
                  }
                  let perHookCount = 0;
                  let totalBytes = 0;
                  for (const item of entry.hooks) {
                    totalBytes += item.body.byteLength;
                    if (item.hookKey === hook.hookKey) {
                      perHookCount += 1;
                    }
                  }
                  if (
                    perHookCount >= HOOK_INBOX_MAX_PER_HOOK ||
                    totalBytes + hook.body.byteLength > HOOK_INBOX_MAX_BYTES
                  ) {
                    return false;
                  }

                  entry.hooks.push(hook);
                  endpoints.set(endpointKey, entry);
                  yield* persist();
                  if (entry.activeFiber === null) {
                    yield* ensureLoopRunning(endpointKey, entry, INITIAL_RETRY_DELAY_MS);
                  }
                  return true;
                }),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new HookInbox.HookInboxError({
                      operation: "hold",
                      endpointKey,
                      cause,
                    }),
                ),
              );
          }),
          wake: Effect.fn("NodeHookInbox.wake")(function ({ endpointKey, baseUrl }) {
            return mutex
              .withPermits(1)(
                Effect.gen(function* () {
                  const entry = endpoints.get(endpointKey);
                  if (!entry || entry.hooks.length === 0) {
                    return false;
                  }
                  entry.baseUrl = baseUrl;
                  entry.failures = 0;
                  yield* persist();
                  yield* ensureLoopRunning(endpointKey, entry, 0);
                  return true;
                }),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new HookInbox.HookInboxError({
                      operation: "wake",
                      endpointKey,
                      cause,
                    }),
                ),
              );
          }),
          clear: Effect.fn("NodeHookInbox.clear")(function ({ endpointKey }) {
            return mutex
              .withPermits(1)(
                Effect.gen(function* () {
                  const entry = endpoints.get(endpointKey);
                  if (!entry) {
                    return;
                  }
                  endpoints.delete(endpointKey);
                  if (entry.activeFiber !== null) {
                    yield* Fiber.interrupt(entry.activeFiber);
                    entry.activeFiber = null;
                  }
                  yield* persist();
                }),
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new HookInbox.HookInboxError({
                      operation: "clear",
                      endpointKey,
                      cause,
                    }),
                ),
              );
          }),
        }),
      );
    }),
  );

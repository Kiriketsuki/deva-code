import type { CloudflareTunnelMode } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import { formatHostForUrl, isWildcardHost } from "@t3tools/shared/hostClassification";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";

export type CloudflareTunnelStatus = "disabled" | "starting" | "active" | "error";

export interface StandaloneCloudflareTunnelState {
  readonly mode: CloudflareTunnelMode;
  readonly status: CloudflareTunnelStatus;
  readonly publicUrl: string | null;
  readonly error: string | null;
}

export const DISABLED_CLOUDFLARE_TUNNEL_STATE: StandaloneCloudflareTunnelState = {
  mode: "off",
  status: "disabled",
  publicUrl: null,
  error: null,
};

export interface CloudflareTunnelTarget {
  readonly localHost: string;
  readonly localPort: number;
}

export class CloudflareTunnelRuntime extends Context.Service<
  CloudflareTunnelRuntime,
  {
    readonly getState: Effect.Effect<StandaloneCloudflareTunnelState>;
    readonly currentPublicUrl: Effect.Effect<string | null>;
    readonly changes: Stream.Stream<StandaloneCloudflareTunnelState>;
    readonly waitForReady: (timeout: Duration.Duration) => Effect.Effect<string | null>;
    readonly start: (target: CloudflareTunnelTarget) => Effect.Effect<void>;
    readonly stop: Effect.Effect<void>;
  }
>()("deva/tunnel/CloudflareTunnelRuntime") {}

const QUICK_TUNNEL_URL_PATTERN =
  /\b(https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.trycloudflare\.com)\b/iu;
const METRICS_ADDRESS_PATTERN = /\bStarting metrics server on (127\.0\.0\.1:\d+)\/metrics\b/u;
const CONNECTED_LOG_PATTERN = /\bRegistered tunnel connection\b/iu;
const ERROR_LOG_PATTERN = /\b(?:ERR|FTL|PNC)\b/u;

const FORCE_KILL_AFTER = Duration.seconds(5);
const METRICS_CONFIG_TIMEOUT = Duration.seconds(3);
const METRICS_CONFIG_ATTEMPTS = 10;
const METRICS_CONFIG_RETRY_DELAY = Duration.millis(500);
const RESTART_STABLE_UPTIME_MS = 30_000;
const RESTART_BACKOFF_BASE_MS = 1_000;
const RESTART_BACKOFF_MAX_MS = 60_000;

const ConnectorConfigBody = Schema.Struct({
  config: Schema.Struct({
    ingress: Schema.optional(
      Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            hostname: Schema.optional(Schema.String),
            service: Schema.optional(Schema.String),
          }),
        ),
      ),
    ),
  }),
});

const decodeConnectorConfig = Schema.decodeUnknownOption(ConnectorConfigBody);
const decodeConnectorConfigResponse = HttpClientResponse.schemaBodyJson(ConnectorConfigBody);

export function parseQuickTunnelUrl(line: string): string | null {
  const match = QUICK_TUNNEL_URL_PATTERN.exec(line);
  if (!match?.[1]) return null;
  return normalizeConfiguredTunnelUrl(match[1]);
}

export function parseMetricsAddress(line: string): string | null {
  return METRICS_ADDRESS_PATTERN.exec(line)?.[1] ?? null;
}

export function normalizeConfiguredTunnelUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function extractPublicUrlFromDecodedConfig(
  decoded: typeof ConnectorConfigBody.Type,
): string | null {
  const ingress = decoded.config.ingress ?? [];
  for (const rule of ingress) {
    const hostname = rule.hostname?.trim();
    if (!hostname || hostname.includes("*")) continue;
    const normalized = normalizeConfiguredTunnelUrl(`https://${hostname}`);
    if (normalized !== null) return normalized;
  }
  return null;
}

export function extractPublicUrlFromMetricsConfig(payload: unknown): string | null {
  const decoded = decodeConnectorConfig(payload);
  if (Option.isNone(decoded)) return null;
  return extractPublicUrlFromDecodedConfig(decoded.value);
}

function localTargetOrigin(target: CloudflareTunnelTarget): string {
  const host = isWildcardHost(target.localHost)
    ? target.localHost === "::" || target.localHost === "[::]"
      ? "::1"
      : "127.0.0.1"
    : target.localHost;
  return `http://${formatHostForUrl(host)}:${target.localPort}`;
}

function extractCloudflaredErrorDetail(line: string): string {
  const quoted = /error="([^"]+)"/u.exec(line)?.[1];
  return quoted ?? line.slice(0, 240);
}

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const relayClient = yield* RelayClient.RelayClient;
  const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);
  const env = yield* HostProcess.Environment;
  const runtimeScope = yield* Effect.scope;
  const semaphore = yield* Semaphore.make(1);

  const stateRef = yield* Ref.make<StandaloneCloudflareTunnelState>(
    DISABLED_CLOUDFLARE_TUNNEL_STATE,
  );
  const changesQueue = yield* Queue.sliding<StandaloneCloudflareTunnelState>(4);
  const activeScopeRef = yield* Ref.make<Scope.Closeable | null>(null);
  const supervisorFiberRef = yield* Ref.make<Fiber.Fiber<void> | null>(null);
  const readyRef = yield* Ref.make<Deferred.Deferred<string | null> | null>(null);
  const stoppedRef = yield* Ref.make(true);

  const publishState = Effect.fnUntraced(function* (next: StandaloneCloudflareTunnelState) {
    const previous = yield* Ref.getAndSet(stateRef, next);
    if (
      previous.mode === next.mode &&
      previous.status === next.status &&
      previous.publicUrl === next.publicUrl &&
      previous.error === next.error
    ) {
      return;
    }
    yield* Queue.offer(changesQueue, next);
  });

  const settleReady = (value: string | null) =>
    Ref.get(readyRef).pipe(
      Effect.flatMap((deferred) =>
        deferred ? Deferred.succeed(deferred, value).pipe(Effect.ignore) : Effect.void,
      ),
    );

  const resolveExecutable = Effect.fnUntraced(function* () {
    const resolved = yield* relayClient.resolve;
    if (resolved.status === "available") return { ok: true as const, value: resolved };
    if (resolved.status === "unsupported") {
      return {
        ok: false as const,
        reason: `Cloudflare Tunnel client is unsupported on ${resolved.platform}-${resolved.arch}.`,
      };
    }
    return yield* relayClient.install.pipe(
      Effect.map((installed) => ({ ok: true as const, value: installed })),
      Effect.catch((cause) => Effect.succeed({ ok: false as const, reason: cause.message })),
    );
  });

  const resolveNamedTunnelPublicUrl = Effect.fnUntraced(function* (
    metricsAddressDeferred: Deferred.Deferred<string>,
  ) {
    const configured = normalizeConfiguredTunnelUrl(config.cloudflareTunnelUrl);
    if (configured !== null) return configured;

    const metricsAddr = yield* Deferred.await(metricsAddressDeferred).pipe(
      Effect.timeoutOption(METRICS_CONFIG_TIMEOUT),
    );
    if (Option.isNone(metricsAddr)) return null;

    const configUrl = `http://${metricsAddr.value}/config`;
    for (let attempt = 0; attempt < METRICS_CONFIG_ATTEMPTS; attempt += 1) {
      if (attempt > 0) yield* Effect.sleep(METRICS_CONFIG_RETRY_DELAY);
      const body = yield* httpClient.get(configUrl).pipe(
        Effect.flatMap(decodeConnectorConfigResponse),
        Effect.scoped,
        Effect.timeoutOption(METRICS_CONFIG_TIMEOUT),
        Effect.orElseSucceed(() => Option.none<typeof ConnectorConfigBody.Type>()),
      );
      if (Option.isSome(body)) {
        const discovered = extractPublicUrlFromDecodedConfig(body.value);
        if (discovered !== null) return discovered;
      }
    }
    return null;
  });

  const stopChildScope = Ref.getAndSet(activeScopeRef, null).pipe(
    Effect.flatMap((scope) =>
      scope ? Scope.close(scope, Exit.void).pipe(Effect.ignore) : Effect.void,
    ),
  );

  const stopInternal = Effect.uninterruptible(
    Effect.gen(function* () {
      yield* Ref.set(stoppedRef, true);
      const supervisor = yield* Ref.getAndSet(supervisorFiberRef, null);
      if (supervisor) yield* Fiber.interrupt(supervisor).pipe(Effect.ignore);
      yield* stopChildScope;
      yield* settleReady(null);
      yield* publishState(DISABLED_CLOUDFLARE_TUNNEL_STATE);
    }),
  );

  const runLoop = Effect.fnUntraced(function* (
    mode: Exclude<CloudflareTunnelMode, "off">,
    target: CloudflareTunnelTarget,
    token: string | undefined,
  ) {
    const configuredUrl = normalizeConfiguredTunnelUrl(config.cloudflareTunnelUrl);
    const origin = localTargetOrigin(target);
    let backoffMs = RESTART_BACKOFF_BASE_MS;

    while (!(yield* Ref.get(stoppedRef))) {
      yield* publishState({
        mode,
        status: "starting",
        publicUrl: configuredUrl,
        error: null,
      });

      const executableResult = yield* resolveExecutable();
      if (!executableResult.ok) {
        yield* publishState({
          mode,
          status: "error",
          publicUrl: null,
          error: executableResult.reason,
        });
        yield* settleReady(null);
        return;
      }

      const args =
        mode === "quick"
          ? [
              "tunnel",
              "--no-autoupdate",
              "--loglevel",
              "info",
              "--metrics",
              "127.0.0.1:0",
              "--url",
              origin,
            ]
          : ["tunnel", "--no-autoupdate", "--loglevel", "info", "--metrics", "127.0.0.1:0", "run"];

      const childEnv: Record<string, string | undefined> = {
        ...env,
        ...(env.TUNNEL_POST_QUANTUM?.trim() ? {} : { TUNNEL_POST_QUANTUM: "true" }),
        // Pass token only via process env so secrets never appear on child argv.
        ...(mode === "token" && token ? { TUNNEL_TOKEN: token } : {}),
      };

      const childScope = yield* Scope.make("sequential");
      yield* Ref.set(activeScopeRef, childScope);

      const startedAt = yield* Clock.currentTimeMillis;
      const spawned = yield* spawner
        .spawn(
          ChildProcess.make(executableResult.value.executablePath, args, {
            detached: false,
            forceKillAfter: FORCE_KILL_AFTER,
            env: childEnv,
            shell: false,
            stderr: "pipe",
            stdout: "pipe",
          }),
        )
        .pipe(Effect.provideService(Scope.Scope, childScope), Effect.result);

      if (Result.isFailure(spawned)) {
        yield* stopChildScope;
        yield* publishState({
          mode,
          status: "error",
          publicUrl: null,
          error: `Failed to start cloudflared: ${String(spawned.failure)}`,
        });
        yield* settleReady(null);
        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(backoffMs * 2, RESTART_BACKOFF_MAX_MS);
        continue;
      }

      const child = spawned.success;
      const metricsAddress = yield* Deferred.make<string>();
      const connectedRef = yield* Ref.make(false);
      const lastErrorRef = yield* Ref.make<string | null>(null);

      const observer = child.all.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map((line) => line.trim()),
        Stream.filter((line) => line.length > 0),
        Stream.runForEach((line) =>
          Effect.gen(function* () {
            const addr = parseMetricsAddress(line);
            if (addr) yield* Deferred.succeed(metricsAddress, addr).pipe(Effect.ignore);

            if (mode === "quick") {
              const quickUrl = parseQuickTunnelUrl(line);
              if (quickUrl) {
                yield* Ref.set(connectedRef, true);
                yield* publishState({
                  mode,
                  status: "active",
                  publicUrl: quickUrl,
                  error: null,
                });
                yield* settleReady(quickUrl);
              }
            } else if (CONNECTED_LOG_PATTERN.test(line) && !(yield* Ref.get(connectedRef))) {
              yield* Ref.set(connectedRef, true);
              const discoveredUrl = yield* resolveNamedTunnelPublicUrl(metricsAddress);
              yield* publishState({
                mode,
                status: discoveredUrl ? "active" : "error",
                publicUrl: discoveredUrl,
                error: discoveredUrl
                  ? null
                  : "Connected to Cloudflare, but no HTTPS ingress hostname was found. Set Public URL in Settings.",
              });
              yield* settleReady(discoveredUrl);
            }

            if (ERROR_LOG_PATTERN.test(line)) {
              const sanitized = token ? line.replaceAll(token, "<redacted>") : line;
              yield* Ref.set(lastErrorRef, extractCloudflaredErrorDetail(sanitized));
            }
          }),
        ),
        Effect.ignoreCause,
      );

      yield* Effect.forkIn(observer, childScope);
      const exitResult = yield* Effect.result(child.exitCode);
      yield* stopChildScope;

      if (yield* Ref.get(stoppedRef)) return;

      const uptimeMs = (yield* Clock.currentTimeMillis) - startedAt;
      backoffMs =
        uptimeMs >= RESTART_STABLE_UPTIME_MS && (yield* Ref.get(connectedRef))
          ? RESTART_BACKOFF_BASE_MS
          : Math.min(backoffMs * 2, RESTART_BACKOFF_MAX_MS);

      const detail =
        (yield* Ref.get(lastErrorRef)) ??
        (Result.isSuccess(exitResult)
          ? `cloudflared exited with code ${Number(exitResult.success)}`
          : `cloudflared exited: ${String(exitResult.failure)}`);

      yield* publishState({
        mode,
        status: "error",
        publicUrl: null,
        error: detail,
      });
      yield* settleReady(null);
      yield* Effect.sleep(Duration.millis(backoffMs));
    }
  });

  const start = Effect.fn("CloudflareTunnelRuntime.start")(function* (
    target: CloudflareTunnelTarget,
  ) {
    yield* stopInternal;
    const mode = config.cloudflareTunnelMode ?? "off";
    if (mode === "off") return;

    const ready = yield* Deferred.make<string | null>();
    yield* Ref.set(readyRef, ready);

    if (mode === "token") {
      const tokenValue = config.cloudflareTunnelToken
        ? Redacted.value(config.cloudflareTunnelToken).trim()
        : "";
      if (!tokenValue) {
        yield* publishState({
          mode: "token",
          status: "error",
          publicUrl: normalizeConfiguredTunnelUrl(config.cloudflareTunnelUrl),
          error: "Named Cloudflare Tunnel mode requires a tunnel token.",
        });
        yield* settleReady(null);
        return;
      }
      yield* Ref.set(stoppedRef, false);
      const fiber = yield* Effect.forkIn(runLoop("token", target, tokenValue), runtimeScope);
      yield* Ref.set(supervisorFiberRef, fiber);
      return;
    }

    yield* Ref.set(stoppedRef, false);
    const fiber = yield* Effect.forkIn(runLoop("quick", target, undefined), runtimeScope);
    yield* Ref.set(supervisorFiberRef, fiber);
  }, semaphore.withPermits(1));

  const stop = semaphore.withPermits(1)(stopInternal);

  const waitForReady = Effect.fn("CloudflareTunnelRuntime.waitForReady")(function* (
    timeout: Duration.Duration,
  ) {
    const state = yield* Ref.get(stateRef);
    if (state.status === "active") return state.publicUrl;
    if (state.status === "disabled" || state.status === "error") return state.publicUrl;
    const ready = yield* Ref.get(readyRef);
    if (!ready) return state.publicUrl;
    return yield* Deferred.await(ready).pipe(
      Effect.timeoutOption(timeout),
      Effect.map((opt) => Option.getOrElse(opt, () => null)),
    );
  });

  yield* Effect.addFinalizer(() => stopInternal);

  return CloudflareTunnelRuntime.of({
    getState: Ref.get(stateRef),
    currentPublicUrl: Ref.get(stateRef).pipe(
      Effect.map((state) => (state.status === "active" ? state.publicUrl : null)),
    ),
    changes: Stream.fromQueue(changesQueue),
    waitForReady,
    start,
    stop,
  });
});

export const layer = Layer.effect(CloudflareTunnelRuntime, make);

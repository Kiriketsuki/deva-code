import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import {
  CloudflareTunnelRuntime,
  DISABLED_CLOUDFLARE_TUNNEL_STATE,
  extractPublicUrlFromMetricsConfig,
  layer as cloudflareTunnelRuntimeLayer,
  normalizeConfiguredTunnelUrl,
  parseMetricsAddress,
  parseQuickTunnelUrl,
} from "./CloudflareTunnelRuntime.ts";

describe("CloudflareTunnelRuntime helpers", () => {
  it("extracts valid trycloudflare quick tunnel URLs from log output", () => {
    assert.equal(
      parseQuickTunnelUrl(
        "2026-12-17T00:00:00Z INF +------------------------------------------------------------+",
      ),
      null,
    );
    assert.equal(
      parseQuickTunnelUrl(
        "2026-12-17T00:00:00Z INF |  https://gentle-breeze-1234.trycloudflare.com/some/path  |",
      ),
      "https://gentle-breeze-1234.trycloudflare.com",
    );
    assert.equal(
      parseQuickTunnelUrl("Assigned https://SUB-Domain.TryCloudflare.com as your tunnel"),
      "https://sub-domain.trycloudflare.com",
    );
    assert.equal(parseQuickTunnelUrl("http://insecure.trycloudflare.com"), null);
  });

  it("extracts metrics listener addresses", () => {
    assert.equal(
      parseMetricsAddress(
        "2026-12-17T00:00:00Z INF Starting metrics server on 127.0.0.1:49321/metrics",
      ),
      "127.0.0.1:49321",
    );
    assert.equal(parseMetricsAddress("Starting server"), null);
  });

  it("extracts the first non-wildcard HTTPS ingress URL from cloudflared /config payload", () => {
    assert.equal(
      extractPublicUrlFromMetricsConfig({
        config: {
          ingress: [
            { service: "http_status:404" },
            { hostname: "*.ignored.example.com", service: "http://127.0.0.1:3773" },
            { hostname: "deva.example.com", service: "http://127.0.0.1:3773" },
          ],
        },
      }),
      "https://deva.example.com",
    );
    assert.equal(extractPublicUrlFromMetricsConfig({ config: { ingress: [] } }), null);
    assert.equal(extractPublicUrlFromMetricsConfig(null), null);
  });

  it("validates configured HTTPS tunnel URLs", () => {
    assert.equal(
      normalizeConfiguredTunnelUrl("  https://deva.example.com/pair  "),
      "https://deva.example.com",
    );
    assert.equal(normalizeConfiguredTunnelUrl("http://deva.example.com"), null);
    assert.equal(normalizeConfiguredTunnelUrl("https://user:pass@deva.example.com"), null);
    assert.equal(normalizeConfiguredTunnelUrl(""), null);
  });
});

describe("CloudflareTunnelRuntime service", () => {
  const layerMockSpawner = ChildProcessSpawner.make(() =>
    Effect.sync(() =>
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(999),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    ),
  );

  const layerMockRelayClient = Layer.succeed(RelayClient.RelayClient, {
    resolve: Effect.succeed({ status: "missing" } as RelayClient.RelayClientStatus),
    install: Effect.fail(
      new RelayClient.RelayClientInstallError({
        reason: "download_failed",
        message: "disabled in test",
      }),
    ),
    installWithProgress: () =>
      Effect.fail(
        new RelayClient.RelayClientInstallError({
          reason: "download_failed",
          message: "disabled in test",
        }),
      ),
    pruneManagedVersions: Effect.void,
  });

  it.effect("stays disabled when cloudflareTunnelMode is off", () =>
    Effect.gen(function* () {
      const runtime = yield* CloudflareTunnelRuntime;
      yield* runtime.start({ localHost: "127.0.0.1", localPort: 3773 });
      assert.deepEqual(yield* runtime.getState, DISABLED_CLOUDFLARE_TUNNEL_STATE);
      assert.isNull(yield* runtime.currentPublicUrl);
    }).pipe(
      Effect.provide(
        cloudflareTunnelRuntimeLayer.pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-cf-tunnel-off-" })),
          Layer.provide(layerMockRelayClient),
          Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, layerMockSpawner)),
          Layer.provide(NodeHttpClient.layerUndici),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );
});

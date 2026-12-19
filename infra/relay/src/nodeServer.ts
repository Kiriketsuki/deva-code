// oxlint-disable effecttsgo/node-builtin-import -- Node self-hosted relay entrypoint boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as AccountEmails from "./accounts/AccountEmails.ts";
import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as ApnsDeliveryQueue from "./agentActivity/ApnsDeliveryQueue.ts";
import * as FcmDeliveryQueueSender from "./agentActivity/FcmDeliveryQueueSender.ts";
import {
  layerSelfHosted,
  mintSelfHostedRelayToken,
  type SelfHostedStaticTokenEntry,
} from "./auth/SelfHostedIdentityProvider.ts";
import * as RelayConfiguration from "./Config.ts";
import * as CloudflareApiPause from "./environments/CloudflareApiPause.ts";
import * as CloudflareRestClients from "./environments/CloudflareRestClients.ts";
import * as HostRequests from "./environments/HostRequests.ts";
import * as ManagedEndpointReleaseQueue from "./environments/ManagedEndpointReleaseQueue.ts";
import * as HookForwarder from "./hooks/HookForwarder.ts";
import * as NodeHookInbox from "./hooks/NodeHookInbox.ts";
import * as MobileTelemetry from "./mobileTelemetry/MobileTelemetry.ts";
import * as NodeRelayDb from "./persistence/NodeRelayDb.ts";
import * as RelayRuntime from "./runtime.ts";

const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 8787;
const DEFAULT_AUDIENCE = "deva-relay";
const DEFAULT_MAX_TUNNELS = 10;
const CRON_INTERVAL = Duration.minutes(5);

const MintKeyPairSchema = Schema.Struct({
  privateKeyPem: Schema.NonEmptyString,
  publicKeyPem: Schema.NonEmptyString,
});
const decodeMintKeyPair = Schema.decodeUnknownOption(Schema.fromJsonString(MintKeyPairSchema));
const encodeMintKeyPair = Schema.encodeSync(Schema.fromJsonString(MintKeyPairSchema));

export interface NodeRelaySecrets {
  readonly authSecret: string;
  readonly cloudMintPrivateKey: string;
  readonly cloudMintPublicKey: string;
}

export interface SelfHostedCloudflareOptions {
  readonly apiToken: string;
  readonly accountId: string;
  readonly zoneId: string;
  readonly baseDomain: string;
  readonly namespace: string;
}

export interface SelfHostedRelayOptions {
  readonly dataDir: string;
  readonly host?: string;
  readonly port?: number;
  readonly relayIssuer?: string;
  readonly authSecret?: string;
  readonly audience?: string;
  readonly staticTokens?: ReadonlyArray<SelfHostedStaticTokenEntry>;
  readonly databaseUrl?: string;
  readonly defaultMaxTunnels?: number;
  readonly cloudflare?: SelfHostedCloudflareOptions;
  readonly enableCron?: boolean;
}

export interface StartedSelfHostedRelay {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly dataDir: string;
  readonly authSecret: string;
  readonly cloudMintPublicKey: string;
}

export const loadOrCreateNodeSecrets = Effect.fn("nodeServer.loadOrCreateNodeSecrets")(function* (
  dataDir: string,
  authSecretOverride?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(dataDir, { recursive: true });

  const mintKeyPath = path.join(dataDir, "mint-key.json");
  const authSecretPath = path.join(dataDir, "auth-secret");

  let mintKeys: typeof MintKeyPairSchema.Type | undefined;
  const existingMintText = yield* fs
    .readFileString(mintKeyPath)
    .pipe(Effect.orElseSucceed(() => ""));
  if (existingMintText.trim().length > 0) {
    mintKeys = Option.getOrUndefined(decodeMintKeyPair(existingMintText));
  }
  if (!mintKeys) {
    const generated = NodeCrypto.generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    mintKeys = {
      privateKeyPem: generated.privateKey,
      publicKeyPem: generated.publicKey,
    };
    yield* fs.writeFileString(mintKeyPath, encodeMintKeyPair(mintKeys));
    yield* fs.chmod(mintKeyPath, 0o600).pipe(Effect.ignore);
  }

  let authSecret = authSecretOverride?.trim() ?? "";
  if (authSecret.length === 0) {
    const existingAuthSecret = yield* fs
      .readFileString(authSecretPath)
      .pipe(Effect.orElseSucceed(() => ""));
    authSecret = existingAuthSecret.trim();
  }
  if (authSecret.length === 0) {
    authSecret = NodeCrypto.randomBytes(32).toString("hex");
    yield* fs.writeFileString(authSecretPath, `${authSecret}\n`);
    yield* fs.chmod(authSecretPath, 0o600).pipe(Effect.ignore);
  }

  return {
    authSecret,
    cloudMintPrivateKey: mintKeys.privateKeyPem,
    cloudMintPublicKey: mintKeys.publicKeyPem,
  } satisfies NodeRelaySecrets;
});

/**
 * Parse comma-separated `userId:token` or `userId:email:token` entries.
 */
export function parseStaticTokensEnv(
  raw: string | undefined,
): ReadonlyArray<SelfHostedStaticTokenEntry> {
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  const entries: Array<SelfHostedStaticTokenEntry> = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const segments = trimmed.split(":");
    if (segments.length === 2) {
      const [userId, token] = segments;
      if (userId && token) {
        entries.push({ userId: userId.trim(), token: token.trim() });
      }
      continue;
    }
    if (segments.length >= 3) {
      const userId = segments[0]?.trim();
      const email = segments[1]?.trim();
      const token = segments.slice(2).join(":").trim();
      if (userId && token) {
        entries.push({ userId, email: email || null, token });
      }
    }
  }
  return entries;
}

export const startSelfHostedRelay = Effect.fn("nodeServer.startSelfHostedRelay")(function* (
  options: SelfHostedRelayOptions,
) {
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;
  const audience = options.audience ?? DEFAULT_AUDIENCE;
  const secrets = yield* loadOrCreateNodeSecrets(options.dataDir, options.authSecret);

  const server = yield* NodeHttpServer.make(() => NodeHttp.createServer(), {
    host,
    port: requestedPort,
  });
  const boundPort = "port" in server.address ? server.address.port : requestedPort;
  const advertiseHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const resolvedUrl = `http://${advertiseHost}:${boundPort}`;
  const relayIssuer = (options.relayIssuer?.trim() || resolvedUrl).replace(/\/+$/u, "");

  const path = yield* Path.Path;
  const layerConfig = Layer.succeed(RelayConfiguration.RelayConfiguration, {
    relayIssuer,
    apns: null,
    clerkSecretKey: Redacted.make("self-hosted-disabled"),
    clerkPublishableKey: "",
    clerkJwtAudience: audience,
    apnsDeliveryJobSigningSecret: Redacted.make(secrets.authSecret),
    cloudMintPrivateKey: Redacted.make(secrets.cloudMintPrivateKey),
    cloudMintPublicKey: secrets.cloudMintPublicKey,
    managedEndpointBaseDomain: options.cloudflare?.baseDomain,
    managedEndpointNamespace: options.cloudflare?.namespace,
    managedEndpointCleanupMode: options.cloudflare ? "enabled" : "off",
    legacyManagedEndpointCleanupMode: "off",
    defaultMaxTunnels: options.defaultMaxTunnels ?? DEFAULT_MAX_TUNNELS,
  });

  const layerDb = options.databaseUrl
    ? NodeRelayDb.layerPostgres(options.databaseUrl)
    : NodeRelayDb.layerFilePglite(options.dataDir);

  const layerCloudflare = options.cloudflare
    ? CloudflareRestClients.layerCloudflareRestClients({
        apiToken: Redacted.make(options.cloudflare.apiToken),
        accountId: options.cloudflare.accountId,
        zoneId: options.cloudflare.zoneId,
      }).pipe(Layer.provide(CloudflareApiPause.layer), Layer.provide(RelayRuntime.layerWebcrypto))
    : CloudflareRestClients.layerDisabledCloudflareClients;

  const layerNoopQueues = Layer.mergeAll(
    Layer.succeed(
      ApnsDeliveryQueue.ApnsDeliveryQueueSender,
      ApnsDeliveryQueue.ApnsDeliveryQueueSender.of({
        send: Effect.fn("nodeServer.noopApnsSend")(() => Effect.void),
      }),
    ),
    Layer.succeed(
      FcmDeliveryQueueSender.FcmDeliveryQueueSender,
      FcmDeliveryQueueSender.FcmDeliveryQueueSender.of({
        send: Effect.fn("nodeServer.noopFcmSend")(() => Effect.void),
      }),
    ),
    Layer.succeed(
      ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender,
      ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender.of({
        sendBatch: Effect.fn("nodeServer.noopManagedEndpointReleaseSendBatch")(() => Effect.void),
      }),
    ),
  );

  const layerAccountEmails = AccountEmails.layer({
    from: "relay@localhost",
    send: () => Effect.void,
  });

  const layerRateLimiters = Layer.mergeAll(
    Layer.succeed(HostRequests.HostRequestRateLimiter, {
      allowCreate: Effect.fn("nodeServer.allowHostRequestCreate")(() => Effect.succeed(true)),
    }),
    Layer.succeed(AgentActivityPublisher.AgentActivityPublishRateLimiter, {
      allow: Effect.fn("nodeServer.allowAgentActivityPublish")(() => Effect.succeed(true)),
    }),
    Layer.succeed(HookForwarder.HookRateLimiter, {
      allowHook: Effect.fn("nodeServer.allowHook")(() => Effect.succeed(true)),
      allowEndpoint: Effect.fn("nodeServer.allowEndpoint")(() => Effect.succeed(true)),
    }),
  );

  const layerMobileTelemetry = Layer.succeed(
    MobileTelemetry.MobileTelemetry,
    MobileTelemetry.MobileTelemetry.of({
      handle: Effect.fn("nodeServer.noopMobileTelemetry")(() =>
        Effect.succeed(HttpServerResponse.empty({ status: 204 })),
      ),
    }),
  );

  const layerRuntime = RelayRuntime.layerRelayRuntime.pipe(
    Layer.provideMerge(layerCloudflare),
    Layer.provideMerge(
      Layer.mergeAll(
        NodeHookInbox.layerNodeHookInbox({
          stateFilePath: path.join(options.dataDir, "hook-inbox.json"),
        }),
        layerAccountEmails,
        layerNoopQueues,
      ),
    ),
    Layer.provideMerge(
      layerSelfHosted({
        hmacSecret: Redacted.make(secrets.authSecret),
        audience,
        ...(options.staticTokens ? { staticTokens: options.staticTokens } : {}),
      }),
    ),
    Layer.provideMerge(layerDb),
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(NodeServices.layer),
  );

  const runtimeContext = yield* Layer.build(layerRuntime);
  const layerApp = RelayRuntime.layerRelayHttpApp.pipe(
    Layer.provide(Layer.mergeAll(layerRateLimiters, layerMobileTelemetry)),
    Layer.provide(Layer.succeedContext(runtimeContext)),
  );
  const httpEffect = yield* RelayRuntime.makeRelayHttpEffect(layerApp).pipe(
    Effect.provide(NodeHttpServer.layerHttpServices),
  );
  yield* server.serve(Effect.provide(httpEffect, runtimeContext));

  if (options.enableCron ?? true) {
    const cronOnce = Effect.all(
      [
        RelayRuntime.runRelayCronPrune,
        RelayRuntime.runRelayCronAccountDeletions,
        RelayRuntime.runRelayCronTunnelReaper,
        RelayRuntime.runRelayCronIdleLiveActivities,
      ],
      { concurrency: 4, discard: true },
    ).pipe(
      Effect.provide(runtimeContext),
      Effect.catchCause((cause) =>
        Effect.logWarning("Self-hosted relay cron tick failed", { cause: Cause.pretty(cause) }),
      ),
    );
    yield* Effect.repeat(cronOnce, Schedule.spaced(CRON_INTERVAL)).pipe(Effect.forkScoped);
  }

  return {
    host,
    port: boundPort,
    url: resolvedUrl,
    dataDir: options.dataDir,
    authSecret: secrets.authSecret,
    cloudMintPublicKey: secrets.cloudMintPublicKey,
  } satisfies StartedSelfHostedRelay;
});

function readFlagValue(args: ReadonlyArray<string>, flag: string): string | undefined {
  const eqPrefix = `${flag}=`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith(eqPrefix)) {
      return arg.slice(eqPrefix.length);
    }
    if (arg === flag && i + 1 < args.length) {
      return args[i + 1];
    }
  }
  return undefined;
}

function readCloudflareEnvConfig(): SelfHostedCloudflareOptions | undefined {
  const apiToken = process.env.CF_API_TOKEN?.trim();
  const accountId = process.env.CF_ACCOUNT_ID?.trim();
  const zoneId = process.env.CF_ZONE_ID?.trim();
  const baseDomain = process.env.CF_BASE_DOMAIN?.trim();
  const namespace = process.env.CF_NAMESPACE?.trim();
  if (!apiToken || !accountId || !zoneId || !baseDomain || !namespace) {
    return undefined;
  }
  return { apiToken, accountId, zoneId, baseDomain, namespace };
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (!raw || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

async function runCli(argv: ReadonlyArray<string>): Promise<void> {
  const dataDir =
    readFlagValue(argv, "--data-dir") ??
    process.env.RELAY_DATA_DIR?.trim() ??
    NodePath.resolve(process.cwd(), "data");
  const audience =
    readFlagValue(argv, "--audience") ?? process.env.RELAY_AUDIENCE?.trim() ?? DEFAULT_AUDIENCE;
  const authSecretOverride = process.env.RELAY_AUTH_SECRET?.trim() || undefined;

  if (argv.includes("--mint-token")) {
    const sub = readFlagValue(argv, "--sub");
    if (!sub || sub.trim().length === 0) {
      process.stderr.write(
        "Usage: node src/nodeServer.ts --mint-token --sub <userId> [--email <email>] [--ttl <seconds>] [--data-dir <dir>]\n",
      );
      process.exitCode = 1;
      return;
    }
    const email = readFlagValue(argv, "--email")?.trim() || undefined;
    const ttlSeconds = parseOptionalInt(readFlagValue(argv, "--ttl"));
    const secrets = await Effect.runPromise(
      loadOrCreateNodeSecrets(dataDir, authSecretOverride).pipe(Effect.provide(NodeServices.layer)),
    );
    const token = mintSelfHostedRelayToken({
      secret: secrets.authSecret,
      sub: sub.trim(),
      audience,
      ...(email ? { email } : {}),
      ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
    });
    process.stdout.write(`${token}\n`);
    return;
  }

  const host = process.env.HOST?.trim() || DEFAULT_HOST;
  const port = parseOptionalInt(process.env.PORT) ?? DEFAULT_PORT;
  const relayIssuer = process.env.RELAY_ISSUER?.trim() || undefined;
  const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;
  const defaultMaxTunnels = parseOptionalInt(process.env.DEFAULT_MAX_TUNNELS);
  const staticTokens = parseStaticTokensEnv(process.env.RELAY_STATIC_TOKENS);
  const cloudflare = readCloudflareEnvConfig();

  const program = Effect.gen(function* () {
    const started = yield* startSelfHostedRelay({
      dataDir,
      host,
      port,
      ...(relayIssuer ? { relayIssuer } : {}),
      ...(authSecretOverride ? { authSecret: authSecretOverride } : {}),
      audience,
      staticTokens,
      ...(databaseUrl ? { databaseUrl } : {}),
      ...(defaultMaxTunnels !== undefined ? { defaultMaxTunnels } : {}),
      ...(cloudflare ? { cloudflare } : {}),
    });
    yield* Effect.logInfo(
      `Deva Connect relay listening at ${started.url} (health: ${started.url}/health, dataDir: ${started.dataDir})`,
    );
    yield* Effect.callback<void>((resume) => {
      const shutdown = () => {
        process.off("SIGINT", shutdown);
        process.off("SIGTERM", shutdown);
        resume(Effect.void);
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

  await Effect.runPromise(program);
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  NodePath.resolve(process.argv[1]) === NodePath.resolve(NodeURL.fileURLToPath(import.meta.url));

if (isEntrypoint) {
  void runCli(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`Failed to start Deva Connect relay: ${String(error)}\n`);
    process.exitCode = 1;
  });
}

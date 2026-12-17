import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as CloudflareApiPause from "./CloudflareApiPause.ts";
import {
  cloudflareRetryAfterMillis,
  layerDnsClient,
  layerTunnelClient,
  ManagedEndpointDnsClientError,
  ManagedEndpointTunnelClientError,
  type ManagedEndpointTunnel,
} from "./ManagedEndpointProvider.ts";

const CLOUDFLARE_API_BASE_URL = "https://api.cloudflare.com/client/v4";
const DEFAULT_REQUEST_TIMEOUT = Duration.seconds(8);
const DEFAULT_RATE_LIMIT_PAUSE_MS = 30_000;
const MAX_RATE_LIMIT_PAUSE_MS = 120_000;

const CloudflareErrorItemSchema = Schema.Struct({
  code: Schema.optionalKey(Schema.Number),
  message: Schema.optionalKey(Schema.String),
});

const CloudflareEnvelopeSchema = Schema.Struct({
  success: Schema.Boolean,
  errors: Schema.optionalKey(Schema.Array(CloudflareErrorItemSchema)),
  result: Schema.optionalKey(Schema.Unknown),
  result_info: Schema.optionalKey(
    Schema.Struct({
      page: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      per_page: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      total_count: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
  ),
});

const CloudflareTunnelDtoSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  created_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  conns_inactive_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  deleted_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const CloudflareTunnelListDtoSchema = Schema.Array(CloudflareTunnelDtoSchema);

const CloudflareTunnelConfigDtoSchema = Schema.Struct({
  config: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        ingress: Schema.optionalKey(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                hostname: Schema.optionalKey(Schema.NullOr(Schema.String)),
                path: Schema.optionalKey(Schema.NullOr(Schema.String)),
                service: Schema.String,
              }),
            ),
          ),
        ),
      }),
    ),
  ),
});

const CloudflareDnsRecordDtoSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const CloudflareDnsRecordListDtoSchema = Schema.Array(CloudflareDnsRecordDtoSchema);

const UnknownFromJsonString = Schema.fromJsonString(Schema.Unknown);
const decodeUnknownJson = Schema.decodeUnknownOption(UnknownFromJsonString);
const decodeEnvelope = Schema.decodeUnknownOption(CloudflareEnvelopeSchema);
const decodeTunnel = Schema.decodeUnknownOption(CloudflareTunnelDtoSchema);
const decodeTunnelList = Schema.decodeUnknownOption(CloudflareTunnelListDtoSchema);
const decodeTunnelConfig = Schema.decodeUnknownOption(CloudflareTunnelConfigDtoSchema);
const decodeDnsRecord = Schema.decodeUnknownOption(CloudflareDnsRecordDtoSchema);
const decodeDnsRecordList = Schema.decodeUnknownOption(CloudflareDnsRecordListDtoSchema);
const decodeStringResult = Schema.decodeUnknownOption(Schema.String);

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/\.$/u, "")
    .replace(/^\[(.*)\]$/u, "$1");
}

function mapTunnelDto(dto: typeof CloudflareTunnelDtoSchema.Type): ManagedEndpointTunnel {
  return {
    id: dto.id,
    name: dto.name,
    status: dto.status,
    createdAt: dto.created_at,
    connsInactiveAt: dto.conns_inactive_at,
    deletedAt: dto.deleted_at,
  };
}

function parseRetryAfterMillis(header: string | undefined): number {
  if (!header) {
    return DEFAULT_RATE_LIMIT_PAUSE_MS;
  }
  const seconds = Number.parseFloat(header.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return DEFAULT_RATE_LIMIT_PAUSE_MS;
  }
  return Math.min(Math.round(seconds * 1_000), MAX_RATE_LIMIT_PAUSE_MS);
}

class CloudflareApiPausedError extends Schema.TaggedError<CloudflareApiPausedError>()(
  "CloudflareApiPaused",
  {
    retryAfterMillis: Schema.Number,
  },
) {}

class CloudflareNotFoundError extends Schema.TaggedError<CloudflareNotFoundError>()("NotFound", {
  status: Schema.Number,
  code: Schema.optionalKey(Schema.Number),
  message: Schema.String,
}) {}

class CloudflareRateLimitedError extends Schema.TaggedError<CloudflareRateLimitedError>()(
  "CloudflareRateLimited",
  {
    status: Schema.Number,
    code: Schema.optionalKey(Schema.Number),
    message: Schema.String,
    retryAfter: Schema.optionalKey(Schema.Duration),
  },
) {}

class CloudflareApiRequestError extends Schema.TaggedError<CloudflareApiRequestError>()(
  "CloudflareApiError",
  {
    status: Schema.Number,
    code: Schema.optionalKey(Schema.Number),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

const isCloudflareApiRequestError = Schema.is(CloudflareApiRequestError);
const isCloudflareNotFoundError = Schema.is(CloudflareNotFoundError);

type CloudflareFailure =
  | CloudflareApiPausedError
  | CloudflareNotFoundError
  | CloudflareRateLimitedError
  | CloudflareApiRequestError;

function classifyCloudflareFailure(
  status: number,
  errors: ReadonlyArray<typeof CloudflareErrorItemSchema.Type> | undefined,
  retryAfterMs?: number,
): CloudflareNotFoundError | CloudflareRateLimitedError | CloudflareApiRequestError {
  const firstError = errors?.[0];
  const code = firstError?.code;
  const message = firstError?.message ?? `Cloudflare API returned HTTP ${status}`;
  if (status === 429) {
    return new CloudflareRateLimitedError({
      status,
      message,
      ...(code === undefined ? {} : { code }),
      ...(retryAfterMs === undefined ? {} : { retryAfter: Duration.millis(retryAfterMs) }),
    });
  }
  if (status === 404 || code === 1003 || code === 81044) {
    return new CloudflareNotFoundError({
      status,
      message,
      ...(code === undefined ? {} : { code }),
    });
  }
  return new CloudflareApiRequestError({
    status,
    message,
    ...(code === undefined ? {} : { code }),
  });
}

export interface CloudflareRestClientOptions {
  readonly apiToken: Redacted.Redacted<string>;
  readonly accountId: string;
  readonly zoneId: string;
  readonly apiBaseUrl?: string;
}

const DISABLED_MESSAGE =
  "Managed Cloudflare endpoints require CF_API_TOKEN, CF_ACCOUNT_ID, and CF_ZONE_ID on the self-hosted relay.";

export const layerDisabledCloudflareClients = Layer.mergeAll(
  layerTunnelClient({
    get: Effect.fn("CloudflareRest.disabled.get")((tunnelId) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "get",
          tunnelId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    list: Effect.fn("CloudflareRest.disabled.list")((request) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "list",
          ...(request.name === undefined ? {} : { tunnelName: request.name }),
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    create: Effect.fn("CloudflareRest.disabled.create")((request) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "create",
          tunnelName: request.name,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    putConfiguration: Effect.fn("CloudflareRest.disabled.putConfiguration")((tunnelId) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "put-configuration",
          tunnelId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    getConfiguration: Effect.fn("CloudflareRest.disabled.getConfiguration")((tunnelId) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "get-configuration",
          tunnelId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    getToken: Effect.fn("CloudflareRest.disabled.getToken")((tunnelId) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "get-token",
          tunnelId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    delete: Effect.fn("CloudflareRest.disabled.delete")((tunnelId) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "delete",
          tunnelId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    disconnect: Effect.fn("CloudflareRest.disabled.disconnect")((tunnelId) =>
      Effect.fail(
        new ManagedEndpointTunnelClientError({
          operation: "disconnect",
          tunnelId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
  }),
  layerDnsClient({
    listRecords: Effect.fn("CloudflareRest.disabled.listRecords")((hostname) =>
      Effect.fail(
        new ManagedEndpointDnsClientError({
          operation: "list-records",
          hostname,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    createRecord: Effect.fn("CloudflareRest.disabled.createRecord")((request) =>
      Effect.fail(
        new ManagedEndpointDnsClientError({
          operation: "create-record",
          hostname: request.name,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    updateRecord: Effect.fn("CloudflareRest.disabled.updateRecord")((dnsRecordId, request) =>
      Effect.fail(
        new ManagedEndpointDnsClientError({
          operation: "update-record",
          hostname: request.name,
          dnsRecordId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
    deleteRecord: Effect.fn("CloudflareRest.disabled.deleteRecord")((dnsRecordId) =>
      Effect.fail(
        new ManagedEndpointDnsClientError({
          operation: "delete-record",
          dnsRecordId,
          cause: new Error(DISABLED_MESSAGE),
        }),
      ),
    ),
  }),
);

/** Direct Cloudflare v4 REST implementation for Node self-hosted relays without Alchemy bindings. */
export const layerCloudflareRestClients = (options: CloudflareRestClientOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const pause = yield* CloudflareApiPause.CloudflareApiPause;
      const random = yield* SecureRandom.SecureRandom;
      const baseUrl = (options.apiBaseUrl ?? CLOUDFLARE_API_BASE_URL).replace(/\/+$/u, "");
      let pausedUntilMillis = 0;

      const requestJson = Effect.fn("CloudflareRest.request")(function* (input: {
        readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
        readonly path: string;
        readonly query?: Record<string, string | undefined>;
        readonly body?: unknown;
        readonly timeout?: Duration.Input;
      }): Effect.fn.Return<typeof CloudflareEnvelopeSchema.Type, CloudflareFailure> {
        const now = yield* Clock.currentTimeMillis;
        if (now >= pausedUntilMillis) {
          pausedUntilMillis = Math.max(pausedUntilMillis, yield* pause.pausedUntilMillis);
        }
        if (now < pausedUntilMillis) {
          return yield* new CloudflareApiPausedError({
            retryAfterMillis: pausedUntilMillis - now,
          });
        }

        const url = new URL(`${baseUrl}${input.path}`);
        if (input.query) {
          for (const [key, value] of Object.entries(input.query)) {
            if (value !== undefined) {
              url.searchParams.set(key, value);
            }
          }
        }

        let req = HttpClientRequest.make(input.method)(url.toString()).pipe(
          HttpClientRequest.bearerToken(Redacted.value(options.apiToken)),
          HttpClientRequest.acceptJson,
        );
        if (input.body !== undefined) {
          req = HttpClientRequest.bodyJsonUnsafe(req, input.body);
        }

        const response = yield* http.execute(req).pipe(
          Effect.timeout(input.timeout ?? DEFAULT_REQUEST_TIMEOUT),
          Effect.mapError(
            (cause) =>
              new CloudflareApiRequestError({
                status: 502,
                message: `Cloudflare request failed for ${input.method} ${input.path}`,
                cause,
              }),
          ),
        );
        const rawText = yield* response.text.pipe(
          Effect.mapError(
            (cause) =>
              new CloudflareApiRequestError({
                status: response.status,
                message: `Cloudflare response body unreadable for ${input.method} ${input.path}`,
                cause,
              }),
          ),
        );
        const parsedJson = Option.getOrUndefined(decodeUnknownJson(rawText));
        const envelope =
          parsedJson !== undefined ? Option.getOrUndefined(decodeEnvelope(parsedJson)) : undefined;

        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMillis(response.headers["retry-after"]);
          const until = (yield* Clock.currentTimeMillis) + retryAfterMs;
          pausedUntilMillis = Math.max(pausedUntilMillis, until);
          yield* pause.pauseUntil(until);
          return yield* classifyCloudflareFailure(response.status, envelope?.errors, retryAfterMs);
        }

        if (response.status >= 400 || !envelope?.success) {
          const failure = classifyCloudflareFailure(response.status, envelope?.errors);
          const maybePauseMs = cloudflareRetryAfterMillis(failure);
          if (maybePauseMs !== undefined) {
            const until = (yield* Clock.currentTimeMillis) + maybePauseMs;
            pausedUntilMillis = Math.max(pausedUntilMillis, until);
            yield* pause.pauseUntil(until);
          }
          return yield* failure;
        }

        return envelope;
      });

      const decodeOrFail = <A>(
        option: Option.Option<A>,
        operation: string,
        raw: unknown,
      ): Effect.Effect<A, CloudflareApiRequestError> =>
        Effect.fromOption(option).pipe(
          Effect.mapError(
            (cause) =>
              new CloudflareApiRequestError({
                status: 502,
                message: `Unexpected Cloudflare response payload for '${operation}': ${String(raw)}`,
                cause,
              }),
          ),
        );

      const tunnelBase = `/accounts/${encodeURIComponent(options.accountId)}/cfd_tunnel`;
      const dnsBase = `/zones/${encodeURIComponent(options.zoneId)}/dns_records`;

      return Layer.mergeAll(
        layerTunnelClient({
          get: (tunnelId) =>
            requestJson({
              method: "GET",
              path: `${tunnelBase}/${encodeURIComponent(tunnelId)}`,
            }).pipe(
              Effect.flatMap((env) => decodeOrFail(decodeTunnel(env.result), "get", env.result)),
              Effect.map(mapTunnelDto),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "get",
                    tunnelId,
                    cause,
                  }),
              ),
            ),
          list: (request, callOptions) =>
            requestJson({
              method: "GET",
              path: tunnelBase,
              ...(callOptions?.timeout === undefined ? {} : { timeout: callOptions.timeout }),
              query: {
                is_deleted: String(request.isDeleted),
                name: request.name,
                include_prefix: request.includePrefix,
                status: request.status,
                existed_at: request.existedAt,
                was_inactive_at: request.wasInactiveAt,
                page: request.page !== undefined ? String(request.page) : undefined,
                per_page: request.perPage !== undefined ? String(request.perPage) : undefined,
              },
            }).pipe(
              Effect.flatMap((env) =>
                decodeOrFail(decodeTunnelList(env.result), "list", env.result).pipe(
                  Effect.map((result) => ({
                    result: result.map(mapTunnelDto),
                    resultInfo: env.result_info
                      ? {
                          page: env.result_info.page,
                          perPage: env.result_info.per_page,
                          totalCount: env.result_info.total_count,
                        }
                      : null,
                  })),
                ),
              ),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "list",
                    ...(request.name === undefined ? {} : { tunnelName: request.name }),
                    cause,
                  }),
              ),
            ),
          create: (request) =>
            requestJson({
              method: "POST",
              path: tunnelBase,
              body: {
                name: request.name,
                config_src: request.configSrc,
              },
            }).pipe(
              Effect.flatMap((env) => decodeOrFail(decodeTunnel(env.result), "create", env.result)),
              Effect.map(mapTunnelDto),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "create",
                    tunnelName: request.name,
                    cause,
                  }),
              ),
            ),
          putConfiguration: (tunnelId, config) =>
            requestJson({
              method: "PUT",
              path: `${tunnelBase}/${encodeURIComponent(tunnelId)}/configurations`,
              body: { config },
            }).pipe(
              Effect.map((env) => env.result),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "put-configuration",
                    tunnelId,
                    cause,
                  }),
              ),
            ),
          getConfiguration: (tunnelId) =>
            requestJson({
              method: "GET",
              path: `${tunnelBase}/${encodeURIComponent(tunnelId)}/configurations`,
            }).pipe(
              Effect.flatMap((env) =>
                decodeOrFail(decodeTunnelConfig(env.result), "get-configuration", env.result),
              ),
              Effect.map(({ config }) => ({ ingress: config?.ingress ?? [] })),
              Effect.catchIf(
                (cause) =>
                  (isCloudflareApiRequestError(cause) && cause.code === 1055) ||
                  isCloudflareNotFoundError(cause),
                () => Effect.succeed({ ingress: [] }),
              ),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "get-configuration",
                    tunnelId,
                    cause,
                  }),
              ),
            ),
          getToken: (tunnelId) =>
            requestJson({
              method: "GET",
              path: `${tunnelBase}/${encodeURIComponent(tunnelId)}/token`,
            }).pipe(
              Effect.flatMap((env) =>
                decodeOrFail(decodeStringResult(env.result), "get-token", env.result),
              ),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "get-token",
                    tunnelId,
                    cause,
                  }),
              ),
            ),
          delete: (tunnelId) =>
            requestJson({
              method: "DELETE",
              path: `${tunnelBase}/${encodeURIComponent(tunnelId)}`,
            }).pipe(
              Effect.map((env) => env.result),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "delete",
                    tunnelId,
                    cause,
                  }),
              ),
            ),
          disconnect: (tunnelId) =>
            random.randomBytes(32).pipe(
              Effect.flatMap((secret) =>
                requestJson({
                  method: "PATCH",
                  path: `${tunnelBase}/${encodeURIComponent(tunnelId)}`,
                  body: { tunnel_secret: Base64.encode(secret) },
                }),
              ),
              Effect.flatMap(() =>
                requestJson({
                  method: "DELETE",
                  path: `${tunnelBase}/${encodeURIComponent(tunnelId)}/connections`,
                }),
              ),
              Effect.asVoid,
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointTunnelClientError({
                    operation: "disconnect",
                    tunnelId,
                    cause,
                  }),
              ),
            ),
        }),
        layerDnsClient({
          listRecords: (hostname) =>
            requestJson({
              method: "GET",
              path: dnsBase,
              query: { search: hostname },
            }).pipe(
              Effect.flatMap((env) =>
                decodeOrFail(decodeDnsRecordList(env.result), "list-records", env.result),
              ),
              Effect.map((records) =>
                records.flatMap((record) =>
                  typeof record.id === "string" &&
                  typeof record.name === "string" &&
                  normalizeHostname(record.name) === normalizeHostname(hostname)
                    ? [{ id: record.id }]
                    : [],
                ),
              ),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointDnsClientError({
                    operation: "list-records",
                    hostname,
                    cause,
                  }),
              ),
            ),
          createRecord: (request) =>
            requestJson({
              method: "POST",
              path: dnsBase,
              body: request,
            }).pipe(
              Effect.flatMap((env) =>
                decodeOrFail(decodeDnsRecord(env.result), "create-record", env.result),
              ),
              Effect.flatMap((record) =>
                typeof record.id === "string"
                  ? Effect.succeed({ id: record.id })
                  : Effect.fail(
                      new CloudflareApiRequestError({
                        status: 502,
                        message: "Cloudflare createRecord returned no record id",
                      }),
                    ),
              ),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointDnsClientError({
                    operation: "create-record",
                    hostname: request.name,
                    cause,
                  }),
              ),
            ),
          updateRecord: (dnsRecordId, request) =>
            requestJson({
              method: "PUT",
              path: `${dnsBase}/${encodeURIComponent(dnsRecordId)}`,
              body: request,
            }).pipe(
              Effect.map((env) => env.result),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointDnsClientError({
                    operation: "update-record",
                    hostname: request.name,
                    dnsRecordId,
                    cause,
                  }),
              ),
            ),
          deleteRecord: (dnsRecordId) =>
            requestJson({
              method: "DELETE",
              path: `${dnsBase}/${encodeURIComponent(dnsRecordId)}`,
            }).pipe(
              Effect.map((env) => env.result),
              Effect.mapError(
                (cause) =>
                  new ManagedEndpointDnsClientError({
                    operation: "delete-record",
                    dnsRecordId,
                    cause,
                  }),
              ),
            ),
        }),
      );
    }),
  );

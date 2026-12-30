import type {
  SourceControlAppAccess,
  SourceControlProviderKind,
  SourceControlSignInError,
  SourceControlSignInPrompt,
  SourceControlSignInResult,
} from "@deva/contracts";
import type * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as FeatureFlags from "@deva/shared/FeatureFlags";

import type { SourceControlDefinition } from "../shared/definition.ts";

import type { SourceControlProviderDiscoverySpec } from "./discovery.ts";
import type { IssueTrackerApi } from "./IssueTracker.ts";
import type { PullRequestProviderApi } from "./PullRequestProvider.ts";
import type * as SourceControlHost from "./SourceControlHost.ts";
import type * as SourceControlProvider from "./SourceControlProvider.ts";
import type * as SourceControlRateLimit from "./SourceControlRateLimit.ts";

export interface SourceControlMediaRequest {
  /** A `fetchUrl` this host's definition returned from `mediaUrl`. */
  readonly url: string;
  /** Request headers to forward, such as `range`. */
  readonly headers: Readonly<Record<string, string>>;
  /** `owner/name` of the change request the media is in, else of the checkout it was shown in. */
  readonly repository?: string;
}

/** The server side of a definition's `credentials.appSignIn`. */
export interface SourceControlSignIn {
  /** Replaces any sign-in already pending for `host`; the driver finishes it on its own. */
  readonly start: (
    host: string,
  ) => Effect.Effect<SourceControlSignInPrompt, SourceControlSignInError>;
  /** The outcome of the latest sign-in `start` began for `host`, waiting for it if pending. */
  readonly wait: (
    host: string,
  ) => Effect.Effect<SourceControlSignInResult, SourceControlSignInError>;
  /** Ends the sign-in pending for `host`; its `wait` fails as cancelled. */
  readonly cancel: (host: string) => Effect.Effect<void>;
  /** Whether the sign-in reaches `owner/name`, so clients can suggest installing the app there. */
  readonly access: (
    host: string,
    repository: string,
  ) => Effect.Effect<SourceControlAppAccess["status"]>;
}

export class SourceControlCliCredentialError extends Schema.TaggedError<SourceControlCliCredentialError>()(
  "SourceControlCliCredentialError",
  { detail: Schema.String },
) {}

/** Outcome of probing each CLI login on one host for read access to one repository. */
export type SourceControlAccountProbeResult =
  | { readonly status: "found"; readonly account: string }
  | { readonly status: "not-found"; readonly signOnRequired: boolean }
  | { readonly status: "token-override" }
  | { readonly status: "host-disabled" }
  | { readonly status: "incomplete" };

export interface SourceControlDriverInstance {
  readonly sourceControl: SourceControlProvider.SourceControlProvider["Service"];
  readonly discovery: SourceControlProviderDiscoverySpec;
  /** Null for a host whose pull requests this build cannot read. */
  readonly pullRequests: PullRequestProviderApi | null;
  /** Absent for a host whose issues this build cannot read. */
  readonly issues?: IssueTrackerApi;
  /**
   * Fetches media the definition's `mediaUrl` claimed, with the credential the host serves it
   * to. Null when the fetch went nowhere a response could come from, such as a redirect loop.
   */
  readonly fetchMedia?: (
    request: SourceControlMediaRequest,
  ) => Effect.Effect<
    HttpClientResponse.HttpClientResponse | null,
    HttpClientError.HttpClientError,
    Scope.Scope
  >;
  readonly signIn?: SourceControlSignIn;
  /** Whether the server's account on `host` starred `repository` (`owner/name`). */
  readonly isRepositoryStarred?: (host: string, repository: string) => Effect.Effect<boolean>;
  /** Stars `repository` as the server's account on `host`; false when the forge refused. */
  readonly starRepository?: (host: string, repository: string) => Effect.Effect<boolean>;
  /**
   * Checks each CLI login the host holds against `repository` (`owner/name`) once and returns
   * the login that can read it, without changing Settings. Absent for hosts without account rules.
   */
  readonly probeAccountForRepository?: (
    host: string,
    repository: string,
  ) => Effect.Effect<SourceControlAccountProbeResult>;
  /** Only for server CLI calls pinned to this host. Saved secrets must never reach agent shells. */
  readonly serverCliCredentials?: (
    host: string,
    repository: string,
  ) => Effect.Effect<
    {
      readonly env: Readonly<Record<string, Redacted.Redacted<string>>>;
      readonly account?: string;
      readonly source?: "settings" | "app" | "env" | "gh";
      readonly accessHint?: string;
    } | null,
    SourceControlCliCredentialError
  >;
  /**
   * Variables an agent working in the checkout at `cwd` gets, so the host's CLI acts as the
   * account Settings chose for the repository there. Empty when nothing was chosen. A chosen
   * account whose login the driver cannot read is `unreadable`, never empty: the CLI would then
   * act as the active account of the machine.
   */
  readonly agentEnvironment?: (cwd: string) => Effect.Effect<AgentEnvironment>;
}

export type AgentEnvironment = Readonly<Record<string, Redacted.Redacted<string>>> | "unreadable";

/** What the server gives every driver. A driver builds anything else it needs itself. */
export type SourceControlDriverServices =
  | SourceControlHost.SourceControlHost
  | SourceControlRateLimit.SourceControlRateLimit
  | HttpClient.HttpClient
  | FileSystem.FileSystem
  | Digest.Digest
  | FeatureFlags.FeatureFlags;

export interface SourceControlDriver {
  readonly kind: SourceControlProviderKind;
  readonly definition: SourceControlDefinition;
  /**
   * Run once per server, in a scope that lasts as long as the server. State a host shares across
   * everything that talks to it, such as GitHub's quota reserve and rate-limit pause, lives in
   * what this builds, so building it twice would split that state.
   */
  readonly make: Effect.Effect<
    SourceControlDriverInstance,
    never,
    SourceControlDriverServices | Scope.Scope
  >;
}

export const defineSourceControlDriver = (driver: SourceControlDriver): SourceControlDriver =>
  driver;

/**
 * `make` over a host's own `services`, built into the caller's scope so they live as long as the
 * instance that holds them.
 */
export const withOwnServices = <A, R, ROut, RIn>(
  make: Effect.Effect<A, never, R>,
  services: Layer.Layer<ROut, never, RIn>,
): Effect.Effect<A, never, Exclude<R, ROut> | RIn | Scope.Scope> =>
  Layer.build(services).pipe(Effect.flatMap((context) => make.pipe(Effect.provide(context))));

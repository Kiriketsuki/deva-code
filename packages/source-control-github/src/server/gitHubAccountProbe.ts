import type { SourceControlAccountProbeResult } from "@deva/source-control-core/server/driver";
import { normalizeHost } from "@deva/source-control-core/server/pullRequestUtils";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;

const decodePermissions = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      permissions: Schema.optional(Schema.Struct({ push: Schema.optional(Schema.Boolean) })),
    }),
  ),
);

type ProbeAccess =
  | { readonly _tag: "Read"; readonly push: boolean | undefined }
  | { readonly _tag: "Refused"; readonly signOnRequired: boolean }
  | { readonly _tag: "Unknown" };

const unquote = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, "$2");

/**
 * Reads only login names configured for `host` from gh's local `hosts.yml` (never `oauth_token`),
 * avoiding `gh auth status` which makes extra GitHub API calls across every configured host.
 */
export function parseGhHostsLogins(content: string, host: string): ReadonlyArray<string> {
  const target = normalizeHost(host);
  const logins: Array<string> = [];
  let activeUser: string | null = null;
  let inHost = false;
  let fieldIndent: number | null = null;
  let usersIndent: number | null = null;
  let childIndent: number | null = null;

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const indent = line.length - line.trimStart().length;
    const key = unquote(trimmed.slice(0, colon));
    const value = unquote(trimmed.slice(colon + 1));

    if (indent === 0) {
      inHost = normalizeHost(key) === target;
      fieldIndent = usersIndent = childIndent = null;
      continue;
    }
    if (!inHost) continue;
    if (usersIndent !== null) {
      if (indent > usersIndent) {
        childIndent ??= indent;
        if (indent === childIndent && LOGIN.test(key)) logins.push(key);
        continue;
      }
      usersIndent = childIndent = null;
    }
    fieldIndent ??= indent;
    if (indent !== fieldIndent) continue;
    if (key === "users" && value === "") usersIndent = indent;
    else if (key === "user" && LOGIN.test(value)) activeUser = value;
  }

  return [...new Set([...(activeUser === null ? [] : [activeUser]), ...logins])];
}

function ghHostsFilePath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string,
): string | null {
  const clean = (dir: string | undefined) => dir?.trim().replace(/[\\/]+$/, "") || null;
  const ghDir = clean(env.GH_CONFIG_DIR);
  if (ghDir !== null) return `${ghDir}/hosts.yml`;
  const xdg = clean(env.XDG_CONFIG_HOME);
  if (xdg !== null) return `${xdg}/gh/hosts.yml`;
  if (platform === "win32") {
    const appData = clean(env.APPDATA);
    return appData === null ? null : `${appData}/GitHub CLI/hosts.yml`;
  }
  const base = clean(env.HOME) ?? clean(home);
  return base === null ? null : `${base}/.config/gh/hosts.yml`;
}

/**
 * Checks each local gh login for `host` against one `owner/name` repository, making at most one
 * API read per login. Never calls `gh auth status`, never sends a token to another host, never
 * logs a token, and never writes Settings.
 */
export const makeProbeAccountForRepository = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const fileSystem = yield* FileSystem.FileSystem;
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const homeDirectory = yield* HostProcess.HomeDirectory;

  const probeWithCredential = (
    host: string,
    owner: string,
    name: string,
    credential: GitHubCredentials.GitHubCredential,
  ): Effect.Effect<ProbeAccess> =>
    api
      .rest({
        host,
        operation: "findAccount",
        path: `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      })
      .pipe(
        Effect.map((response): ProbeAccess => ({
          _tag: "Read",
          push: Option.getOrUndefined(decodePermissions(response.body))?.permissions?.push,
        })),
        Effect.catch((error): Effect.Effect<ProbeAccess> => {
          if (
            error._tag === "GitHubApiNotFoundError" ||
            error._tag === "GitHubApiAuthenticationError"
          ) {
            return Effect.succeed({ _tag: "Refused", signOnRequired: false });
          }
          if (
            error._tag === "GitHubApiResponseError" &&
            (error.signOnRequired === true || GitHubRequestPolicy.isForbiddenResponse(error))
          ) {
            return Effect.succeed({
              _tag: "Refused",
              signOnRequired: error.signOnRequired === true,
            });
          }
          return Effect.succeed({ _tag: "Unknown" });
        }),
        Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
          host,
          token: credential.token,
          credentialFingerprint: credential.fingerprint,
          source: credential.source,
          ...(credential.account === undefined ? {} : { account: credential.account }),
        }),
        Effect.provideService(SourceControlRateLimit.CredentialScope, credential.fingerprint),
        Effect.provideService(SourceControlRateLimit.Interactive, true),
      );

  return Effect.fn("GitHubDriver.probeAccountForRepository")(function* (
    rawHost: string,
    rawRepository: string,
  ): Effect.fn.Return<SourceControlAccountProbeResult> {
    const host = normalizeHost(rawHost);
    const repository = rawRepository.trim();
    if (
      !GitHubCredentials.isGitHubHost(host) ||
      !REPOSITORY.test(repository) ||
      repository.endsWith("/.") ||
      repository.endsWith("/..")
    ) {
      return { status: "incomplete" };
    }

    const saved = yield* Effect.result(credentials.saved(host));
    if (Result.isFailure(saved)) {
      if (saved.failure._tag === "GitHubHostDisabledError") return { status: "host-disabled" };
      if (saved.failure._tag === "SettingsSecretUnresolvedError")
        return { status: "token-override" };
      return { status: "incomplete" };
    }
    if (
      Option.isSome(saved.success) ||
      GitHubCredentials.environmentToken(host, environment) !== null
    ) {
      return { status: "token-override" };
    }

    const hostsPath = ghHostsFilePath(environment, platform, homeDirectory);
    const hostsContent =
      hostsPath === null
        ? Option.none()
        : yield* fileSystem.readFileString(hostsPath).pipe(Effect.option);
    const logins = Option.isSome(hostsContent) ? parseGhHostsLogins(hostsContent.value, host) : [];
    if (logins.length === 0) return { status: "not-found", signOnRequired: false };

    let hadTokenError = false;
    const seen = new Set<string>();
    const resolved: Array<{
      readonly login: string;
      readonly credential: GitHubCredentials.GitHubCredential;
    }> = [];
    for (const login of logins) {
      const outcome = yield* Effect.result(credentials.get(host, repository, [login]));
      if (Result.isFailure(outcome)) {
        if (outcome.failure._tag === "GitHubHostDisabledError") return { status: "host-disabled" };
        if (outcome.failure._tag !== "GitHubNotSignedInError") hadTokenError = true;
        continue;
      }
      const credential = outcome.success;
      if (credential.source === "settings" || credential.source === "env")
        return { status: "token-override" };
      if (
        credential.source !== "gh" ||
        credential.account !== login ||
        seen.has(credential.fingerprint)
      )
        continue;
      seen.add(credential.fingerprint);
      resolved.push({ login, credential });
    }
    if (resolved.length === 0) {
      return hadTokenError
        ? { status: "incomplete" }
        : { status: "not-found", signOnRequired: false };
    }

    const [owner = "", name = ""] = repository.split("/");
    const answers = yield* Effect.forEach(
      resolved,
      ({ login, credential }) =>
        probeWithCredential(host, owner, name, credential).pipe(
          Effect.map((access) => ({ login, access })),
        ),
      { concurrency: GitHubCredentials.GH_PROCESS_CONCURRENCY.limit },
    );

    const readers = answers.flatMap(({ login, access }) =>
      access._tag === "Read" ? [{ login, push: access.push }] : [],
    );
    const winner = readers.find(({ push }) => push === true) ?? readers[0];
    if (winner !== undefined) return { status: "found", account: winner.login };
    if (hadTokenError || answers.some(({ access }) => access._tag === "Unknown")) {
      return { status: "incomplete" };
    }
    return {
      status: "not-found",
      signOnRequired: answers.some(
        ({ access }) => access._tag === "Refused" && access.signOnRequired,
      ),
    };
  });
});

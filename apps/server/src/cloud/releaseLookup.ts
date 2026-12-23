import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@deva/contracts";
import {
  cliReleaseIndexPageUrl,
  cliReleaseTagUrl,
  newestCliReleaseVersion,
} from "@deva/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optionalKey(Schema.Boolean),
});
const decodeRelease = Schema.decodeEffect(Schema.fromJsonString(Release));
const decodeReleases = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Release)));
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const REQUEST_TIMEOUT = Duration.seconds(15);

/**
 * Finds a published release of this repository. Deva Code has no npm package: `deva` and `t3` on
 * npm belong to other projects. The RPC keeps its npm name for clients of an older version.
 */
export class ReleaseLookup extends Context.Service<
  ReleaseLookup,
  {
    /** The newest release of a track, or one exact version. Null when it is not published. */
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("deva/cloud/releaseLookup") {}

const unreachable = () => new ServerNpmReleaseError({ reason: "GitHub could not be reached." });
const unreadable = () =>
  new ServerNpmReleaseError({ reason: "GitHub returned an unexpected release list." });

export const make = Effect.fn("ReleaseLookup.make")(function* () {
  const http = yield* HttpClient.HttpClient;

  /** The response body, or null for a 404. */
  const read = Effect.fn("ReleaseLookup.read")(
    function* (url: string) {
      const response = yield* http
        .execute(
          HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
          ),
        )
        .pipe(Effect.mapError(unreachable));
      if (response.status === 404) return null;
      if (response.status === 403 || response.status === 429) {
        return yield* new ServerNpmReleaseError({
          reason: "GitHub refused the request. Its hourly limit can be the cause. Try again later.",
        });
      }
      if (response.status < 200 || response.status >= 300) return yield* unreachable();
      return yield* response.text.pipe(Effect.mapError(unreachable));
    },
    Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: () => Effect.fail(unreachable()) }),
  );

  const findExact = Effect.fn("ReleaseLookup.findExact")(function* (version: string) {
    const body = yield* read(cliReleaseTagUrl(version));
    if (body === null) return null;
    const release = yield* decodeRelease(body).pipe(Effect.mapError(unreadable));
    if (release.tag_name !== `v${version}`) return yield* unreadable();
    return release.draft === true ? null : { version };
  });

  const findNewest = Effect.fn("ReleaseLookup.findNewest")(function* (
    channel: "stable" | "nightly",
  ) {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const body = yield* read(cliReleaseIndexPageUrl(page, PAGE_SIZE));
      if (body === null) return null;
      const releases = yield* decodeReleases(body).pipe(Effect.mapError(unreadable));
      const version = newestCliReleaseVersion(releases, channel);
      if (version !== undefined) return { version };
      if (releases.length < PAGE_SIZE) return null;
    }
    return null;
  });

  const cache = yield* Cache.make({
    capacity: 32,
    timeToLive: Duration.minutes(1),
    lookup: (spec: string) =>
      spec === "latest"
        ? findNewest("stable")
        : spec === "nightly"
          ? findNewest("nightly")
          : findExact(spec),
  });
  return ReleaseLookup.of({
    get: Effect.fn("ReleaseLookup.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          // oxlint-disable-next-line deva/require-error-cause -- RPC wire error with no cause field; the reason already names the invalid input
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(ReleaseLookup, make());

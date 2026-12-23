import { ServerNpmReleaseError } from "@deva/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import * as ReleaseLookup from "./releaseLookup.ts";

const API = "https://api.github.com/repos/Kiriketsuki/deva-code/releases";

const makeService = Effect.fnUntraced(function* (respond: (url: URL) => Response) {
  const urls: Array<string> = [];
  const service = yield* ReleaseLookup.make().pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request, url) => {
        urls.push(url.toString());
        return Effect.succeed(HttpClientResponse.fromWeb(request, respond(url)));
      }),
    ),
  );
  return { service, urls };
});

const releases = [
  { tag_name: "v0.37.0", draft: true },
  { tag_name: "v0.37.0-nightly.20261223.1", draft: false },
  { tag_name: "v0.36.38", draft: false },
  { tag_name: "v0.36.37", draft: false },
];

it.effect.each([
  { spec: "latest", version: "0.36.38" },
  { spec: "nightly", version: "0.37.0-nightly.20261223.1" },
])("reads the $spec track from the releases of this repository", ({ spec, version }) =>
  Effect.gen(function* () {
    const { service, urls } = yield* makeService(() => Response.json(releases));
    expect(yield* service.get({ spec })).toEqual({ version });
    expect(yield* service.get({ spec })).toEqual({ version });
    expect(urls).toEqual([`${API}?per_page=100&page=1`]);
    yield* TestClock.adjust("1 minute");
    yield* service.get({ spec });
    expect(urls).toHaveLength(2);
  }),
);

it.effect("reads further pages until the track has a release", () =>
  Effect.gen(function* () {
    const { service, urls } = yield* makeService((url) =>
      Response.json(
        url.searchParams.get("page") === "1"
          ? Array.from({ length: 100 }, (_, index) => ({ tag_name: `v0.36.${index}` }))
          : releases,
      ),
    );
    expect(yield* service.get({ spec: "nightly" })).toEqual({
      version: "0.37.0-nightly.20261223.1",
    });
    expect(urls).toHaveLength(2);
  }),
);

it.effect("reads past a short page, and stops at an empty one", () =>
  Effect.gen(function* () {
    const { service, urls } = yield* makeService((url) =>
      Response.json(url.searchParams.get("page") === "3" ? [] : [{ tag_name: "v0.36.1" }]),
    );
    expect(yield* service.get({ spec: "nightly" })).toBeNull();
    expect(urls).toHaveLength(3);
  }),
);

it.effect("finds one exact version, and reports an unpublished one as missing", () =>
  Effect.gen(function* () {
    const { service, urls } = yield* makeService((url) =>
      url.pathname.endsWith("/v0.36.38")
        ? Response.json({ tag_name: "v0.36.38" })
        : new Response("{}", { status: 404 }),
    );
    expect(yield* service.get({ spec: "0.36.38" })).toEqual({ version: "0.36.38" });
    expect(yield* service.get({ spec: "9.9.9" })).toBeNull();
    expect(urls).toEqual([`${API}/tags/v0.36.38`, `${API}/tags/v9.9.9`]);
  }),
);

it.effect.each([
  { name: "a rate limit", response: () => new Response("sensitive", { status: 403 }) },
  { name: "a server error", response: () => new Response("sensitive", { status: 502 }) },
  { name: "a body with another shape", response: () => new Response('{"sensitive":true}') },
])("fails on $name, and does not report the release as missing", ({ response }) =>
  Effect.gen(function* () {
    const { service } = yield* makeService(response);
    const failure = yield* Effect.flip(service.get({ spec: "latest" }));
    expect(failure).toBeInstanceOf(ServerNpmReleaseError);
    expect(failure.message).not.toContain("sensitive");
  }),
);

it.effect("fails when GitHub does not end its answer", () =>
  Effect.gen(function* () {
    const { service } = yield* makeService(() => new Response(new ReadableStream()));
    const stalled = yield* service.get({ spec: "latest" }).pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("15 seconds");
    expect(yield* Fiber.join(stalled)).toBeInstanceOf(ServerNpmReleaseError);
  }),
);

it.effect("rejects an invalid spec with no request", () =>
  Effect.gen(function* () {
    const { service, urls } = yield* makeService(() => Response.json(releases));
    yield* Effect.flip(service.get({ spec: "../../other/repo" }));
    expect(urls).toEqual([]);
  }),
);

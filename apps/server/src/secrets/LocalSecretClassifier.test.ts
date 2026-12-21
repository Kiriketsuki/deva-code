import * as HostProcess from "@deva/shared/HostProcess";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";

import { loadUndici } from "../outboundHttp.ts";
import * as LocalSecretClassifier from "./LocalSecretClassifier.ts";

const undici = loadUndici();
const { Response } = undici;
const candidate = "unlabelled-test-value-123!";
const local = "http://127.0.0.1:8080";
const classify = (url: string | undefined, text = candidate) =>
  Effect.gen(function* () {
    const service = yield* LocalSecretClassifier.LocalSecretClassifier;
    return yield* service.classify(text);
  }).pipe(
    Effect.provide(LocalSecretClassifier.layer),
    Effect.provideService(HostProcess.Environment, { DEVA_DEKIDE_URL: url }),
  );

const reply = (content: string) => Response.json({ choices: [{ message: { content } }] });

it.effect("does not fetch when disabled, outside loopback, or over the input limit", () =>
  Effect.gen(function* () {
    using fetch = vi.spyOn(undici, "fetch").mockRejectedValue(new Error("unexpected"));
    for (const url of [
      undefined,
      "",
      "bad",
      "https://localhost",
      "http://127.0.0.2",
      "http://127.1",
      "http://0.0.0.0",
      "http://192.168.0.1",
      "http://localhost.example.org",
      "http://[::2]",
      "http://localhost@remote.example",
      "http://user:pass@localhost",
      "http://127.0.0.1:1234@remote.example",
      "http://localhost:99999",
    ])
      expect(yield* classify(url)).toEqual({ status: "unavailable" });
    expect(yield* classify(local, "x".repeat(4097))).toEqual({ status: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
  }),
);

it.effect("pins localhost, bypasses proxy dispatchers and refuses redirects", () =>
  Effect.gen(function* () {
    using fetch = vi
      .spyOn(undici, "fetch")
      .mockResolvedValueOnce(reply('{"secret":true,"name":"TOKEN"}'))
      .mockResolvedValueOnce(Response.redirect("https://example.org/"));
    expect(yield* classify("http://localhost:8080")).toEqual({
      status: "classified",
      secret: true,
      name: "TOKEN",
    });
    expect(yield* classify("http://[::1]:8080/v1/chat/completions")).toEqual({
      status: "unavailable",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [index, host] of ["127.0.0.1", "[::1]"].entries()) {
      expect(fetch).toHaveBeenNthCalledWith(
        index + 1,
        `http://${host}:8080/v1/chat/completions`,
        expect.objectContaining({
          redirect: "error",
          dispatcher: expect.any(undici.Agent),
          method: "POST",
        }),
      );
    }
  }),
);

it.effect("discards failures and malformed answers without logging the input or reply", () =>
  Effect.gen(function* () {
    const logs: unknown[] = [];
    const answer = "private-model-reply";
    using fetch = vi
      .spyOn(undici, "fetch")
      .mockRejectedValueOnce(new Error(candidate))
      .mockResolvedValueOnce(new Response(candidate, { status: 503 }))
      .mockResolvedValueOnce(reply(answer))
      .mockResolvedValueOnce(reply('{"secret":"true"}'))
      .mockResolvedValueOnce(reply(JSON.stringify({ secret: true, name: candidate })));
    for (let index = 0; index < 5; index++) {
      expect(
        yield* classify(local).pipe(
          Effect.provide(
            Logger.layer([Logger.make(({ message, cause }) => logs.push({ message, cause }))]),
          ),
        ),
      ).toEqual({ status: "unavailable" });
    }
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(logs).toEqual([]);
  }),
);

it.effect("aborts an unresponsive endpoint after the local deadline", () =>
  Effect.gen(function* () {
    using fetch = vi
      .spyOn(undici, "fetch")
      .mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
          ),
      );
    const fiber = yield* classify(local).pipe(Effect.forkChild);
    yield* TestClock.adjust("1500 millis");
    expect(yield* Fiber.join(fiber)).toEqual({ status: "unavailable" });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  }),
);

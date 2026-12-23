import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CoordinatorNeedsYouId, RunId } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as PayloadSigner from "../auth/PayloadSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as AlertEventIds from "./AlertEventIds.ts";

const run = (ordinal: number) => RunId.make(`run:thread:thread-a:ordinal:${ordinal}`);

/** An in-memory store that records each secret name it creates. */
const makeStore = (secrets = new Map<string, Uint8Array>()) => {
  let created = 0;
  const service = {
    get: (name: string) => Effect.sync(() => Option.fromNullishOr(secrets.get(name))),
    getOrCreateRandom: (name: string, bytes: number) =>
      Effect.sync(() => {
        const existing = secrets.get(name);
        if (existing) return existing;
        created += 1;
        const value = globalThis.crypto.getRandomValues(new Uint8Array(bytes));
        secrets.set(name, value);
        return value;
      }),
  } as unknown as ServerSecretStore.ServerSecretStore["Service"];
  return { secrets, service, created: () => created };
};

/** Each call builds a new service, as a server start does. */
const start = (store: ServerSecretStore.ServerSecretStore["Service"]) =>
  Layer.build(
    AlertEventIds.layer.pipe(
      Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, store)),
    ),
  ).pipe(Effect.map((context) => Context.get(context, AlertEventIds.AlertEventIds)));

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AlertEventIds", (it) => {
  it.effect("gives each failure and each request revision its own opaque id", () =>
    Effect.gen(function* () {
      const ids = yield* start(makeStore().service);
      const card = { id: CoordinatorNeedsYouId.make("needs-you:card") };
      const all = [
        yield* ids.forFailedRun(run(1)),
        yield* ids.forFailedRun(run(2)),
        yield* ids.forNeedsYou(card),
        yield* ids.forNeedsYou({ ...card, revision: 2 }),
      ];
      assert.strictEqual(new Set(all).size, all.length);
      // 16 base64url characters are 96 bits.
      for (const id of all) assert.match(id ?? "", /^[A-Za-z0-9_-]{16}$/);
      assert.strictEqual(yield* ids.forNeedsYou({ ...card, revision: 1 }), all[2]);
    }),
  );

  it.effect("keeps the id across a restart with the same stored secret", () =>
    Effect.gen(function* () {
      const { service } = makeStore();
      const before = yield* (yield* start(service)).forFailedRun(run(1));
      const after = yield* (yield* start(service)).forFailedRun(run(1));
      assert.isDefined(before);
      assert.strictEqual(after, before);
    }),
  );

  it.effect("gives different ids for one run id on two servers", () =>
    Effect.gen(function* () {
      const first = yield* (yield* start(makeStore().service)).forFailedRun(run(1));
      const second = yield* (yield* start(makeStore().service)).forFailedRun(run(1));
      assert.notStrictEqual(first, second);
    }),
  );

  it.effect("derives its key from the server signing secret and stores no other secret", () =>
    Effect.gen(function* () {
      const { secrets, service, created } = makeStore();
      const id = yield* (yield* start(service)).forFailedRun(run(1));
      assert.deepStrictEqual([...secrets.keys()], ["server-signing-key"]);
      assert.strictEqual(created(), 1);
      // The session signing key itself must not make these ids.
      const session = yield* PayloadSigner.fromSecret(secrets.get("server-signing-key")!);
      const direct = yield* session.sign(JSON.stringify(["failure", run(1)]));
      assert.notStrictEqual(id, direct.slice(0, 16));
    }),
  );

  it.effect("returns no id while the store cannot be read, then recovers", () =>
    Effect.gen(function* () {
      const { service } = makeStore();
      let fail = true;
      const ids = yield* start({
        ...service,
        getOrCreateRandom: (name, bytes) =>
          Effect.suspend(() =>
            fail
              ? Effect.fail(
                  new ServerSecretStore.SecretStoreSecureError({
                    resource: "secret",
                    cause: "unreadable",
                  }),
                )
              : service.getOrCreateRandom(name, bytes),
          ),
      });
      assert.isUndefined(yield* ids.forFailedRun(run(1)));
      fail = false;
      assert.isDefined(yield* ids.forFailedRun(run(1)));
    }),
  );
});

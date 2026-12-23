import type { CoordinatorNeedsYouItem, RunId } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PayloadSigner from "../auth/PayloadSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { SERVER_SIGNING_SECRET_NAME } from "../auth/SessionStore.ts";

const KEY_LABEL = "deva/alert-event-id/v1";
// 16 base64url characters hold 96 bits. FCM limits the data of a push to 4 KB.
const ID_LENGTH = 16;

/**
 * Opaque ids that let a phone match the live alert and the push of one event. An id only says
 * "same event". Never accept it as proof of anything. See docs/internals/17_push-data.md.
 */
export class AlertEventIds extends Context.Service<
  AlertEventIds,
  {
    readonly forFailedRun: (runId: RunId) => Effect.Effect<string | undefined>;
    readonly forNeedsYou: (
      card: Pick<CoordinatorNeedsYouItem, "id" | "revision">,
    ) => Effect.Effect<string | undefined>;
  }
>()("deva/notifications/AlertEventIds") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const mac = yield* Mac.Mac;
  let signer: PayloadSigner.PayloadSigner | undefined;
  // A run id holds its thread id and run number, so a hash without a key would show the run count.
  const loadSigner = Effect.gen(function* () {
    if (signer !== undefined) return signer;
    const root = yield* PayloadSigner.fromSecret(
      yield* secrets.getOrCreateRandom(SERVER_SIGNING_SECRET_NAME, 32),
    );
    signer = yield* PayloadSigner.fromSecret(new TextEncoder().encode(yield* root.sign(KEY_LABEL)));
    return signer;
  }).pipe(Effect.provideService(Mac.Mac, mac));
  // Read the key now, so that no alert waits on a file read. A failed read runs again on use.
  yield* Effect.ignore(loadSigner);
  const idFor = (parts: ReadonlyArray<string | number>) =>
    loadSigner.pipe(
      Effect.flatMap((loaded) => loaded.sign(JSON.stringify(parts))),
      Effect.map((tag): string | undefined => tag.slice(0, ID_LENGTH)),
      // An alert without an id still shows. A failed key read must not lose it.
      Effect.catch((error) =>
        Effect.logWarning("Could not make an alert event id", { error }).pipe(Effect.as(undefined)),
      ),
    );
  return AlertEventIds.of({
    forFailedRun: Effect.fn("AlertEventIds.forFailedRun")((runId) => idFor(["failure", runId])),
    forNeedsYou: Effect.fn("AlertEventIds.forNeedsYou")((card) =>
      idFor(["needs-you", card.id, card.revision ?? 1]),
    ),
  });
});

export const layer = Layer.effect(AlertEventIds, make);

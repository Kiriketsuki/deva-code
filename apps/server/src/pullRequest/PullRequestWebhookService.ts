import { IsoDateTime } from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Mac from "effect/crypto/Mac";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as PullRequestWatchReactor from "../orchestration-v2/PullRequestWatchReactor.ts";
import * as PullRequestWatchStateStore from "../orchestration-v2/PullRequestWatchStateStore.ts";
import {
  constantTimeEquals,
  verifyWebhookSignature,
} from "../scheduledTasks/webhookVerification.ts";

export const HOOK_PREFIX = "prw-";

const SUPPORTED_GITHUB_EVENTS: ReadonlySet<string> = new Set([
  "check_suite",
  "check_run",
  "status",
  "pull_request",
  "pull_request_review",
]);

const GITHUB_SIGNATURE_SPEC = {
  header: "x-hub-signature-256",
  algorithm: "hmac-sha256" as const,
  encoding: "hex" as const,
  prefix: "sha256=",
} as const;

const utf8 = (value: string) => new TextEncoder().encode(value);
const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isoFromMillis = (ms: number): IsoDateTime =>
  IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));

export class PullRequestWebhookError extends Schema.TaggedError<PullRequestWebhookError>()(
  "PullRequestWebhookError",
  {
    operation: Schema.Literals(["register-hook", "deliver"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Pull request webhook ${this.operation} failed.`;
  }
}

export interface PullRequestWebhookDeliverInput {
  readonly hookId: string;
  readonly token: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly relayDeliveryId?: string | undefined;
}

export type PullRequestWebhookDeliverResult =
  | {
      readonly _tag: "accepted";
      readonly deliveryId: string;
      readonly outcome: "accepted" | "duplicate" | "ping" | "ignored";
    }
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rejected_signature" }
  | { readonly _tag: "disabled" };

export interface PullRequestWebhookRegisterInput {
  readonly host: string;
  readonly repository: string;
  readonly secret?: string | undefined;
}

export interface PullRequestWebhookRegistered {
  readonly hookId: string;
  readonly token: string;
  readonly secret: string;
  readonly host: string;
  readonly repository: string;
}

export class PullRequestWebhookService extends Context.Service<
  PullRequestWebhookService,
  {
    readonly registerHook: (
      input: PullRequestWebhookRegisterInput,
    ) => Effect.Effect<PullRequestWebhookRegistered, PullRequestWebhookError>;
    readonly deliver: (
      input: PullRequestWebhookDeliverInput,
    ) => Effect.Effect<PullRequestWebhookDeliverResult, PullRequestWebhookError>;
  }
>()("deva/pullRequest/PullRequestWebhookService") {}

const make = Effect.gen(function* () {
  const stateStore = yield* PullRequestWatchStateStore.PullRequestWatchStateStore;
  const reactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const mac = yield* Mac.Mac;
  const random = yield* SecureRandom.SecureRandom;

  const sha256Hex = (value: string | Uint8Array) =>
    digest
      .digest(Digest.sha256, typeof value === "string" ? utf8(value) : value)
      .pipe(Effect.map(Hex.encode));

  const registerHook: PullRequestWebhookService["Service"]["registerHook"] = Effect.fn(
    "PullRequestWebhookService.registerHook",
  )(function* (input) {
    const nowIso = isoFromMillis(yield* Clock.currentTimeMillis);
    const idBytes = yield* random
      .randomBytes(12)
      .pipe(
        Effect.mapError(
          (cause) => new PullRequestWebhookError({ operation: "register-hook", cause }),
        ),
      );
    const tokenBytes = yield* random
      .randomBytes(24)
      .pipe(
        Effect.mapError(
          (cause) => new PullRequestWebhookError({ operation: "register-hook", cause }),
        ),
      );
    const secretBytes =
      input.secret === undefined
        ? yield* random
            .randomBytes(32)
            .pipe(
              Effect.mapError(
                (cause) => new PullRequestWebhookError({ operation: "register-hook", cause }),
              ),
            )
        : null;
    const hookId = `${HOOK_PREFIX}${Hex.encode(idBytes)}`;
    const token = Hex.encode(tokenBytes);
    const secret = input.secret ?? Hex.encode(secretBytes!);
    const secretRef = `pr-watch-hook-secret-${hookId}`;
    const tokenHash = yield* sha256Hex(token).pipe(
      Effect.mapError(
        (cause) => new PullRequestWebhookError({ operation: "register-hook", cause }),
      ),
    );
    const host = input.host.trim().toLowerCase();
    const repository = input.repository.trim();

    yield* secrets
      .set(secretRef, utf8(secret))
      .pipe(
        Effect.mapError(
          (cause) => new PullRequestWebhookError({ operation: "register-hook", cause }),
        ),
      );
    yield* stateStore
      .upsertHook({
        hookId,
        host,
        repository,
        tokenHash,
        secretRef,
        enabled: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .pipe(
        Effect.mapError(
          (cause) => new PullRequestWebhookError({ operation: "register-hook", cause }),
        ),
      );
    return { hookId, token, secret, host, repository };
  });

  const deliver: PullRequestWebhookService["Service"]["deliver"] = Effect.fn(
    "PullRequestWebhookService.deliver",
  )(function* (input) {
    const hookOption = yield* stateStore
      .getHook(input.hookId)
      .pipe(
        Effect.mapError((cause) => new PullRequestWebhookError({ operation: "deliver", cause })),
      );
    if (Option.isNone(hookOption)) {
      return { _tag: "not_found" as const };
    }
    const hook = hookOption.value;

    const incomingTokenHash = yield* sha256Hex(input.token).pipe(
      Effect.mapError((cause) => new PullRequestWebhookError({ operation: "deliver", cause })),
    );
    const tokenMatches = yield* constantTimeEquals(incomingTokenHash, hook.tokenHash).pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.mapError((cause) => new PullRequestWebhookError({ operation: "deliver", cause })),
    );
    if (!tokenMatches) {
      return { _tag: "not_found" as const };
    }
    if (!hook.enabled) {
      return { _tag: "disabled" as const };
    }

    const secretOption = yield* secrets
      .get(hook.secretRef)
      .pipe(
        Effect.mapError((cause) => new PullRequestWebhookError({ operation: "deliver", cause })),
      );
    if (Option.isNone(secretOption)) {
      return { _tag: "rejected_signature" as const };
    }

    const validSignature = yield* verifyWebhookSignature({
      signature: GITHUB_SIGNATURE_SPEC,
      secret: new TextDecoder().decode(secretOption.value),
      headers: input.headers,
      body: input.body,
    }).pipe(
      Effect.provideService(Mac.Mac, mac),
      Effect.mapError((cause) => new PullRequestWebhookError({ operation: "deliver", cause })),
    );
    if (!validSignature) {
      return { _tag: "rejected_signature" as const };
    }

    const eventName = (input.headers["x-github-event"] ?? "").trim().toLowerCase();
    const githubDelivery = input.headers["x-github-delivery"]?.trim();
    const deliveryKey =
      githubDelivery && githubDelivery.length > 0
        ? `gh:${githubDelivery}`
        : input.relayDeliveryId
          ? `relay:${input.relayDeliveryId}`
          : `body:${yield* sha256Hex(input.body).pipe(
              Effect.mapError(
                (cause) => new PullRequestWebhookError({ operation: "deliver", cause }),
              ),
            )}`;

    if (eventName === "ping") {
      return { _tag: "accepted" as const, deliveryId: deliveryKey, outcome: "ping" as const };
    }

    if (!SUPPORTED_GITHUB_EVENTS.has(eventName)) {
      return { _tag: "accepted" as const, deliveryId: deliveryKey, outcome: "ignored" as const };
    }

    const payload = Option.getOrElse(
      decodeUnknownJson(new TextDecoder().decode(input.body)),
      () => null,
    );

    const ingested = yield* reactor.ingestGitHubWebhook({
      host: hook.host,
      repository: hook.repository,
      eventName,
      deliveryKey,
      payload,
    });
    return {
      _tag: "accepted" as const,
      deliveryId: deliveryKey,
      outcome: ingested.duplicate ? ("duplicate" as const) : ("accepted" as const),
    };
  });

  return PullRequestWebhookService.of({
    registerHook,
    deliver,
  });
});

export const layer = Layer.effect(PullRequestWebhookService, make);

import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";

const FRAMED_BODY =
  /(<deva_envelope id="([^"]+)">\n[^<]*<\/deva_envelope>\n<deva_body id="\2">\n)([\s\S]*?)\n<\/deva_body>/g;
const TRAILING_ENVELOPE = /\n<deva_envelope id="[^"]+">\n[^<]*<\/deva_envelope>$/;

/** The text a turn carried before the server added its provenance envelope. */
export const messageBody = (text: string): string =>
  text.replace(FRAMED_BODY, "$3").replace(TRAILING_ENVELOPE, "");

type FramedTurn = Pick<
  ProviderAdapter.ProviderAdapterTurnInput,
  "message" | "inlineContextLength"
>;

function withoutEnvelope<Turn extends FramedTurn>(turn: Turn): Turn {
  const text = messageBody(turn.message.text);
  if (text === turn.message.text) return turn;
  const { inlineContextLength, ...rest } = turn;
  // A leading envelope counts as inline context. One after a handoff does not.
  const leading = [...turn.message.text.matchAll(FRAMED_BODY)].find(({ index }) => index === 0);
  const contextLength = (inlineContextLength ?? 0) - (leading?.[1]?.length ?? 0);
  return {
    ...rest,
    message: { ...turn.message, text },
    ...(contextLength > 0 ? { inlineContextLength: contextLength } : {}),
  } as Turn;
}

/**
 * Recordings hold prompts without the envelope, whose id and presence line change on each run.
 * `EnvelopePromptFraming.test.ts` covers the envelope itself.
 */
export const layerWithoutTurnEnvelopes = <E, R>(
  registryLayer: Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2, E, R>,
) =>
  Layer.effect(
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Effect.map(ProviderAdapterRegistry.ProviderAdapterRegistryV2, (registry) => ({
      ...registry,
      get: (instanceId) =>
        registry.get(instanceId).pipe(
          Effect.map((adapter) => ({
            ...adapter,
            openSession: (input) =>
              adapter.openSession(input).pipe(
                Effect.map((session) => ({
                  ...session,
                  startTurn: (turn) => session.startTurn(withoutEnvelope(turn)),
                  steerTurn: (turn) => session.steerTurn(withoutEnvelope(turn)),
                })),
              ),
          })),
        ),
    })),
  ).pipe(Layer.provide(registryLayer));

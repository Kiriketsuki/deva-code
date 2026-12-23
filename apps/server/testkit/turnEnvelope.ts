import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";

// The two forms that `formatTurnMessageWithEnvelope` writes. A slash command keeps offset 0, so its
// envelope follows it.
const ENVELOPE = String.raw`<deva_envelope id="([^"]+)">\n[^<]*</deva_envelope>`;
const FRAMED_BODY = new RegExp(
  String.raw`(${ENVELOPE}\n<deva_body id="\2">\n)([\s\S]*?)\n</deva_body>`,
  "g",
);
const TRAILING_ENVELOPE = new RegExp(String.raw`\n${ENVELOPE}$`);

/** The text of a turn without its provenance envelope. Throws when the text has no envelope. */
export function withoutTurnEnvelope(text: string): string {
  const body = text.replace(FRAMED_BODY, "$3").replace(TRAILING_ENVELOPE, "");
  if (body === text) {
    throw new Error(`Expected a turn message with a deva_envelope, got: ${text.slice(0, 200)}`);
  }
  return body;
}

type FramedTurn = Pick<ProviderAdapter.ProviderAdapterTurnInput, "message" | "inlineContextLength">;

function unframed<Turn extends FramedTurn>(turn: Turn): Turn {
  const text = withoutTurnEnvelope(turn.message.text);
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
 * `ProviderTurnStart.story.ts` proves that the provider gets the envelope.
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
                  startTurn: (turn) => session.startTurn(unframed(turn)),
                  steerTurn: (turn) => session.steerTurn(unframed(turn)),
                })),
              ),
          })),
        ),
    })),
  ).pipe(Layer.provide(registryLayer));

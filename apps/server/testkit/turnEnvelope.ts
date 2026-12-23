import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";

// The two forms that `formatTurnMessageWithEnvelope` writes. A slash command keeps offset 0, so its
// envelope follows it.
const ENVELOPE = String.raw`<deva_envelope id="([^"]+)">\n[^<]*</deva_envelope>`;
const BODY_START = String.raw`${ENVELOPE}\n<deva_body id="\1">\n`;
const FRAMED_BODY = new RegExp(String.raw`${BODY_START}([\s\S]*?)\n</deva_body>`, "g");
const OPEN_FRAME = new RegExp(`${BODY_START}$`);
const TRAILING_ENVELOPE = new RegExp(String.raw`\n${ENVELOPE}$`);

const withoutFrames = (text: string) => text.replace(FRAMED_BODY, "$2");

/**
 * The text of a turn without its provenance envelopes. The current message is the last one in the
 * text. Throws when that message has no envelope, also when an older message has one.
 */
export function withoutTurnEnvelope(text: string): string {
  const lastFrame = [...text.matchAll(FRAMED_BODY)].at(-1);
  const framed = lastFrame !== undefined && lastFrame.index + lastFrame[0].length === text.length;
  if (!framed && !TRAILING_ENVELOPE.test(text)) {
    throw new Error(
      `Expected a deva_envelope on the last message of a turn, got: ${text.slice(-200)}`,
    );
  }
  return withoutFrames(text.replace(TRAILING_ENVELOPE, ""));
}

type FramedTurn = {
  readonly message: { readonly text: string };
  readonly inlineContextLength?: number;
};

/** The turn without its envelopes. Its inline context still ends where the user's words start. */
export function withoutTurnEnvelopes<Turn extends FramedTurn>(turn: Turn): Turn {
  const { inlineContextLength, ...rest } = turn;
  const context = turn.message.text.slice(0, inlineContextLength ?? 0).replace(OPEN_FRAME, "");
  const contextLength = withoutFrames(context).length;
  return {
    ...rest,
    message: { ...turn.message, text: withoutTurnEnvelope(turn.message.text) },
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
                  startTurn: (turn) => session.startTurn(withoutTurnEnvelopes(turn)),
                  steerTurn: (turn) => session.steerTurn(withoutTurnEnvelopes(turn)),
                })),
              ),
          })),
        ),
    })),
  ).pipe(Layer.provide(registryLayer));

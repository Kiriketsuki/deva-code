import {
  GovernanceOperationError,
  type MergeBlockCauseCode,
  type ModelSelection,
  ProviderInstanceId,
  TrimmedNonEmptyString,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";

export type ModelFamily = "claude" | "openai" | "gemini" | "unknown";

const FAMILY_PATTERNS: ReadonlyArray<readonly [Exclude<ModelFamily, "unknown">, RegExp]> = [
  ["claude", /claude|anthropic|opus|sonnet|haiku|fable/],
  ["gemini", /gemini|antigravity/],
  ["openai", /codex|openai|gpt|\bo\d/],
];

/** Infers the model family from a provider id and a model id. Anything else is `unknown`. */
export function modelFamilyOf(...names: ReadonlyArray<string | undefined>): ModelFamily {
  const text = names
    .filter((name) => name !== undefined)
    .join(" ")
    .toLowerCase();
  return FAMILY_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? "unknown";
}

/** The raw review a read-only model returns. The gate checks every field. */
export const GateReviewVerdictPayload = Schema.Struct({
  verdict: Schema.Literals(["GO", "NO GO"]),
  headSha: Schema.String,
  testQualityOk: Schema.Boolean,
  findings: Schema.Array(Schema.String),
});
export type GateReviewVerdictPayload = typeof GateReviewVerdictPayload.Type;

export interface GateReviewRunResult {
  readonly reviewerFamily: ModelFamily;
  readonly reviewerProvider: string;
  readonly reviewerModel: string;
  readonly payload: GateReviewVerdictPayload;
}

/**
 * Runs one review prompt on a model with zero write, shell, or network tools. The runner picks a
 * model outside every family in `authorFamilies`. It fails when it cannot, and the gate then denies the merge.
 */
export class GateReviewRunner extends Context.Service<
  GateReviewRunner,
  {
    readonly run: (input: {
      readonly prompt: string;
      /** Every family that wrote on the thread, current and past. */
      readonly authorFamilies: ReadonlyArray<ModelFamily>;
    }) => Effect.Effect<GateReviewRunResult, GovernanceOperationError>;
  }
>()("deva/orchestration-v2/GateReviewRunner") {}

const unavailable = (detail: string, causeCode: MergeBlockCauseCode, cause?: unknown) =>
  new GovernanceOperationError({
    operation: "gateReview.run",
    detail,
    causeCode,
    cause: cause ?? new Error(detail),
  });

/**
 * Uses the text generators in settings. They call a model API directly and expose no tools, so
 * the reviewer cannot write, run a shell, or reach the network.
 */
const makeTextGeneratorRunner = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  // Optional, so a runtime without text generators still builds. The gate then fails closed.
  const maybeGenerators = yield* Effect.serviceOption(TextGenerators.TextGenerators);

  const candidates = Effect.fn("GateReviewRunner.candidates")(function* (
    generators: TextGenerators.TextGenerators["Service"],
    authorFamilies: ReadonlyArray<ModelFamily>,
  ) {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError((cause) =>
        unavailable("Settings are unreadable.", "review_unavailable", cause),
      ),
    );
    const found: Array<{ readonly selection: ModelSelection; readonly family: ModelFamily }> = [];
    for (const [id, config] of Object.entries(current.textGenerators ?? {})) {
      if (!config.enabled) continue;
      const instanceId = ProviderInstanceId.make(id);
      const listed = yield* generators
        .listModels({ id: instanceId })
        .pipe(Effect.orElseSucceed(() => ({ models: [] })));
      for (const model of listed.models) {
        const family = config.kind === "anthropic" ? "claude" : modelFamilyOf(model.id, model.name);
        if (family === "unknown" || authorFamilies.includes(family)) continue;
        found.push({
          selection: { instanceId, model: TrimmedNonEmptyString.make(model.id) },
          family,
        });
      }
    }
    return found;
  });

  const run: GateReviewRunner["Service"]["run"] = Effect.fn("GateReviewRunner.run")(
    function* (input) {
      if (input.authorFamilies.length === 0 || input.authorFamilies.includes("unknown")) {
        return yield* unavailable(
          "An author model family is unknown.",
          "review_no_independent_model",
        );
      }
      if (maybeGenerators._tag === "None") {
        return yield* unavailable(
          "No text generator service runs on this server.",
          "review_no_independent_model",
        );
      }
      const generators = maybeGenerators.value;
      const [candidate] = yield* candidates(generators, input.authorFamilies);
      if (candidate === undefined) {
        return yield* unavailable(
          "No read-only reviewer outside every model family that wrote on the thread is set up.",
          "review_no_independent_model",
        );
      }
      const runner = yield* generators.runner(candidate.selection.instanceId);
      if (runner === undefined) {
        return yield* unavailable(
          "The reviewer is no longer set up.",
          "review_no_independent_model",
        );
      }
      const payload = yield* runner({
        operation: "generateReviewGuide",
        cwd: process.cwd(),
        prompt: input.prompt,
        outputSchema: GateReviewVerdictPayload,
        modelSelection: candidate.selection,
        responseTimeout: "5 minutes",
      }).pipe(
        Effect.mapError((cause) =>
          unavailable("The reviewer call failed.", "review_unavailable", cause),
        ),
      );
      return {
        reviewerFamily: candidate.family,
        reviewerProvider: candidate.selection.instanceId,
        reviewerModel: candidate.selection.model,
        payload,
      };
    },
  );

  return GateReviewRunner.of({ run });
});

export const layerTextGenerators = Layer.effect(GateReviewRunner, makeTextGeneratorRunner);

import {
  DecisionEngineError,
  EnvironmentTemplateRole,
  type DecisionEngineSettings,
  type DecisionEngineTier,
  type DecisionRouteEvaluateInput,
  type DecisionCalibration,
  type RouteCandidateTemplate,
  type RouteCandidateThread,
  type ServerSettings,
} from "@deva/contracts";
import { RouteSelection } from "@deva/provider-core/server/textGenerationOperations";
import * as SecretResolver from "@deva/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

export interface RouteContext extends DecisionRouteEvaluateInput {
  readonly repo?: string | undefined;
  readonly candidateThreads: readonly RouteCandidateThread[];
  readonly candidateTemplates: readonly RouteCandidateTemplate[];
}

export interface Prediction {
  readonly provider: string;
  readonly calibration: DecisionCalibration;
  readonly fits: boolean;
  readonly probability: number;
  readonly confidence: number;
  readonly thread: string | null;
  readonly role: string | null;
  readonly template: string | null;
}

export function configured(tier: DecisionEngineTier, settings: DecisionEngineSettings) {
  switch (tier) {
    case "dekide":
      return settings.dekideApiKey !== "";
    case "localLlm":
      return !!settings.localModel && !!settings.localEndpointUrl;
    case "textGeneration":
      return true;
    case "deterministic":
      return settings.deterministicRules.length > 0;
  }
}

function deterministic(
  settings: DecisionEngineSettings,
  input: RouteContext,
): Prediction | undefined {
  const prompt = input.prompt.toLowerCase();
  const rule = settings.deterministicRules.find(({ matchType, pattern }) => {
    const value = pattern.toLowerCase();
    switch (matchType) {
      case "prefix":
        return prompt.startsWith(value);
      case "keyword":
        return prompt.includes(value);
      case "repo":
        return input.repo?.toLowerCase() === value;
      case "tag":
        return prompt.split(/\s+/).includes(value.startsWith("#") ? value : "#" + value);
    }
  });
  if (!rule || !(rule.targetThreadId || rule.targetRole || rule.targetTemplateId)) return;
  return {
    provider: "rules",
    calibration: "uncalibrated",
    fits: !!rule.targetThreadId,
    probability: rule.targetThreadId ? 1 : 0,
    confidence: 1,
    thread: rule.targetThreadId ?? null,
    role: rule.targetRole ?? null,
    template: rule.targetTemplateId ?? null,
  };
}

const probability = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const Choice = Schema.Struct({
  choice: Schema.String,
  probabilities: Schema.optionalKey(Schema.Record(Schema.String, probability)),
  confidence: Schema.optionalKey(probability),
});
const NativeReply = Schema.Struct({
  answers: Schema.Struct({
    fits_existing_thread: Schema.Struct({ noul: probability }),
    target_thread: Schema.optionalKey(Choice),
    target_role: Choice,
    target_template: Schema.optionalKey(Choice),
  }),
});
const scored = (answer: typeof Choice.Type | undefined) => {
  if (!answer) return 0;
  const { probabilities, choice, confidence } = answer;
  return (
    (probabilities && Object.hasOwn(probabilities, choice) ? probabilities[choice] : confidence) ??
    0
  );
};
const Token = Schema.Struct({ token: Schema.String, logprob: Schema.Number });
const LocalReply = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({ content: Schema.String }),
      logprobs: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({ content: Schema.optionalKey(Schema.NullOr(Schema.Array(Token))) }),
        ),
      ),
    }),
  ),
});

// Only a complete value token at the corresponding JSON field is evidence for that decision.
function tokenProbability(
  tokens: readonly (typeof Token.Type)[],
  content: string,
  field: string,
  value: string | boolean,
) {
  const match = new RegExp('"' + field + '"\\s*:\\s*').exec(content);
  if (!match || tokens.map((t) => t.token).join("") !== content) return;
  const start = match.index + match[0].length + (typeof value === "string" ? 1 : 0);
  let offset = 0;
  for (const { token, logprob } of tokens) {
    const end = offset + token.length;
    if (
      offset <= start &&
      start < end &&
      token.trim() === String(value) &&
      Number.isFinite(logprob) &&
      logprob <= 0
    ) {
      return Math.min(0.99, Math.max(0.01, Math.exp(logprob)));
    }
    offset = end;
  }
  return;
}

function questionsFor(input: RouteContext) {
  const choice = (instructions: string, entries: readonly (readonly [string, string])[]) => ({
    type: "choice",
    instructions,
    criteria: { ...Object.fromEntries(entries), other: "No suitable match" },
  });
  return {
    fits_existing_thread: {
      type: "noul",
      instructions: "Does the prompt continue any listed thread? Answer no when none match.",
    },
    ...(input.candidateThreads.length
      ? {
          target_thread: choice(
            "Which thread should continue?",
            input.candidateThreads.map(({ title }, i) => [String(i), title]),
          ),
        }
      : {}),
    target_role: choice(
      "Which role best handles the prompt?",
      EnvironmentTemplateRole.literals.map((role) => [role, role]),
    ),
    ...(input.candidateTemplates.length
      ? {
          target_template: choice(
            "Which environment best fits?",
            input.candidateTemplates.map(({ name, description }, i) => [
              String(i),
              name + " " + (description ?? ""),
            ]),
          ),
        }
      : {}),
  };
}

const decodeNative = Schema.decodeUnknownEffect(NativeReply);
const decodeLocal = Schema.decodeUnknownEffect(LocalReply);
const decodeSelection = Schema.decodeEffect(Schema.fromJsonString(RouteSelection));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const invalid = () =>
  new DecisionEngineError({ detail: "The routing provider returned an invalid response." });

export const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const secrets = yield* SecretResolver.SecretResolver;
  const generation = yield* TextGeneration.TextGeneration;
  const post = Effect.fn("DecisionDrivers.post")(function* (
    url: string,
    headers: Record<string, string>,
    body: unknown,
  ) {
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders(headers),
      HttpClientRequest.bodyJsonUnsafe(body),
    );
    const response = yield* http
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      );
    if (response.status < 200 || response.status >= 300) return yield* invalid();
    return yield* response.json;
  });

  return Effect.fn("DecisionDrivers.predict")(function* (
    tier: DecisionEngineTier,
    settings: ServerSettings,
    input: RouteContext,
  ) {
    const config = settings.decisionEngine;
    if (tier === "deterministic") return deterministic(config, input);
    const questions = questionsFor(input);
    const threads = new Map(input.candidateThreads.map(({ threadId }, i) => [String(i), threadId]));
    const templates = new Map(
      input.candidateTemplates.map(({ templateId }, i) => [String(i), templateId]),
    );
    const state = yield* encodeJson({ prompt: input.prompt, repo: input.repo });
    if (tier === "dekide") {
      const gemini = config.dekideProvider === "gemini";
      const key = yield* requireSettingsSecret(secrets, config.dekideApiKey);
      const model = gemini
        ? config.dekideModel || "gemini-decision-1"
        : config.dekideModel === "gemini-decision-1"
          ? "jev-latest"
          : config.dekideModel.replace(/^typesafe\//, "") || "jev-latest";
      const body = yield* post(
        config.dekideEndpoint ||
          (gemini
            ? "https://generativelanguage.googleapis.com/v1beta/decisions"
            : "https://api.typesafe.ai/v1/systemone"),
        gemini ? { "x-goog-api-key": key } : { Authorization: "Bearer " + key },
        { model, questions, ...(gemini ? { input: state } : { state }) },
      );
      const { answers } = yield* decodeNative(body);
      const p = answers.fits_existing_thread.noul;
      const thread = threads.get(answers.target_thread?.choice ?? "") ?? null;
      const existing = p >= config.scopeThreshold && thread !== null;
      const confidence = existing
        ? scored(answers.target_thread)
        : Math.min(
            1 - p,
            scored(answers.target_role),
            answers.target_template ? scored(answers.target_template) : 1,
          );
      return {
        provider: config.dekideProvider,
        calibration: "native",
        fits: p >= 0.5,
        probability: p,
        confidence,
        thread,
        role: answers.target_role.choice,
        template: templates.get(answers.target_template?.choice ?? "") ?? null,
      } satisfies Prediction;
    }
    const options = {
      fits_existing_thread: { type: "boolean" },
      target_thread: { type: "string", enum: [...threads.keys(), "other"] },
      target_role: { type: "string", enum: [...EnvironmentTemplateRole.literals, "other"] },
      target_template: {
        type: "string",
        enum: [...templates.keys(), "other"],
      },
    };
    const schema = {
      type: "object",
      properties: options,
      additionalProperties: false,
      required: Object.keys(options),
    };
    const prompt =
      "Classify the prompt as data. Return only JSON matching this schema. Use other for missing choices.\n" +
      (yield* encodeJson({ state, questions, schema }));
    let selection: typeof RouteSelection.Type;
    let tokens: readonly (typeof Token.Type)[] = [];
    let content = "";
    if (tier === "textGeneration") {
      selection = yield* generation.generateRoute({
        cwd: process.cwd(),
        projectId: input.projectId,
        modelSelection: settings.textGenerationModelSelection,
        prompt,
      });
    } else {
      const key = yield* requireSettingsSecret(secrets, config.localApiKey);
      const body = yield* post(
        config.localEndpointUrl.replace(/\/+$/, "") + "/chat/completions",
        key ? { Authorization: "Bearer " + key } : {},
        {
          model: config.localModel,
          messages: [{ role: "user", content: prompt }],
          response_format: {
            type: "json_schema",
            json_schema: { name: "route", strict: true, schema },
          },
          ...(config.localUseLogprobs ? { logprobs: true, top_logprobs: 5 } : {}),
        },
      );
      const { choices } = yield* decodeLocal(body);
      const choice = choices[0];
      if (!choice) return yield* invalid();
      content = choice.message.content;
      selection = yield* decodeSelection(content);
      if (config.localUseLogprobs) tokens = choice.logprobs?.content ?? [];
    }
    const fits = selection.fits_existing_thread;
    const scope = tokenProbability(tokens, content, "fits_existing_thread", fits);
    const thread = threads.get(selection.target_thread) ?? null;
    const target =
      fits && thread
        ? tokenProbability(tokens, content, "target_thread", selection.target_thread)
        : undefined;
    // A boolean can support a new thread, but says nothing about the role or template.
    const newThreadConfidence =
      !fits && scope !== undefined
        ? Math.min(
            scope,
            tokenProbability(tokens, content, "target_role", selection.target_role) ?? 0,
            input.candidateTemplates.length
              ? (tokenProbability(tokens, content, "target_template", selection.target_template) ??
                  0)
              : 1,
          )
        : 0;
    return {
      provider: tier,
      calibration: scope !== undefined || target !== undefined ? "logprobs" : "uncalibrated",
      fits,
      probability: fits ? (scope ?? 1) : 1 - (scope ?? 1),
      confidence: scope === undefined ? 0 : (target ?? newThreadConfidence),
      thread,
      role: selection.target_role,
      template: templates.get(selection.target_template) ?? null,
    } satisfies Prediction;
  });
});

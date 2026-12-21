import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ProjectId, ThreadId, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { EnvironmentTemplateId, EnvironmentTemplateRole } from "./environmentTemplates.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

export const DecisionRoutingMode = Schema.Literals(["off", "suggest", "auto"]);
export type DecisionRoutingMode = typeof DecisionRoutingMode.Type;

export const DecisionEngineTier = Schema.Literals([
  "dekide",
  "localLlm",
  "textGeneration",
  "deterministic",
]);
export type DecisionEngineTier = typeof DecisionEngineTier.Type;

export const DecisionCalibration = Schema.Literals(["native", "logprobs", "uncalibrated"]);
export type DecisionCalibration = typeof DecisionCalibration.Type;

export const DekideProviderKind = Schema.Literals(["gemini", "typesafe"]);
export type DekideProviderKind = typeof DekideProviderKind.Type;

export const DecisionRouteRepoVisibility = Schema.Literals(["public", "private", "unknown"]);
export type DecisionRouteRepoVisibility = typeof DecisionRouteRepoVisibility.Type;

export const DecisionRouteFeedbackOutcome = Schema.Literals([
  "accepted",
  "overridden",
  "dismissed",
  "undone",
]);
export type DecisionRouteFeedbackOutcome = typeof DecisionRouteFeedbackOutcome.Type;

export const DeterministicRouteRule = Schema.Struct({
  id: TrimmedNonEmptyString,
  matchType: Schema.Literals(["prefix", "tag", "keyword", "repo"]),
  pattern: TrimmedNonEmptyString,
  targetRole: Schema.optionalKey(EnvironmentTemplateRole),
  targetTemplateId: Schema.optionalKey(EnvironmentTemplateId),
  targetThreadId: Schema.optionalKey(ThreadId),
});
export type DeterministicRouteRule = typeof DeterministicRouteRule.Type;

const threshold = Schema.Number.check(Schema.isBetween({ minimum: 0.5, maximum: 0.99 }));
const probability = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
export const DecisionEngineSettings = Schema.Struct({
  mode: DecisionRoutingMode.pipe(Schema.withDecodingDefault(Effect.succeed("off"))),
  cascadeOrder: Schema.Array(DecisionEngineTier).pipe(
    Schema.withDecodingDefault(Effect.succeed(DecisionEngineTier.literals)),
  ),
  dekideProvider: DekideProviderKind.pipe(Schema.withDecodingDefault(Effect.succeed("gemini"))),
  dekideModel: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("gemini-decision-1"))),
  dekideApiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true, settingsSecretReference: true }),
  ),
  dekidePaidTier: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  dekideEndpoint: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  localEndpointUrl: TrimmedString.pipe(
    Schema.withDecodingDefault(Effect.succeed("http://localhost:11434/v1")),
  ),
  localModel: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  localApiKey: SettingsSecretValue.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true, settingsSecretReference: true }),
  ),
  localUseLogprobs: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  confidenceThreshold: threshold.pipe(Schema.withDecodingDefault(Effect.succeed(0.8))),
  scopeThreshold: threshold.pipe(Schema.withDecodingDefault(Effect.succeed(0.65))),
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 5000 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(1200)),
  ),
  cooldownSeconds: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 600 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(60)),
  ),
  deterministicRules: Schema.Array(DeterministicRouteRule).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type DecisionEngineSettings = typeof DecisionEngineSettings.Type;

export const DecisionEngineSettingsPatch = Schema.Struct({
  mode: Schema.optionalKey(DecisionRoutingMode),
  cascadeOrder: Schema.optionalKey(Schema.Array(DecisionEngineTier)),
  dekideProvider: Schema.optionalKey(DekideProviderKind),
  dekideModel: Schema.optionalKey(TrimmedString),
  dekideApiKey: Schema.optionalKey(SettingsSecretValue),
  dekidePaidTier: Schema.optionalKey(Schema.Boolean),
  dekideEndpoint: Schema.optionalKey(TrimmedString),
  localEndpointUrl: Schema.optionalKey(TrimmedString),
  localModel: Schema.optionalKey(TrimmedString),
  localApiKey: Schema.optionalKey(SettingsSecretValue),
  localUseLogprobs: Schema.optionalKey(Schema.Boolean),
  confidenceThreshold: Schema.optionalKey(threshold),
  scopeThreshold: Schema.optionalKey(threshold),
  timeoutMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 5000 })),
  ),
  cooldownSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 600 })),
  ),
  deterministicRules: Schema.optionalKey(Schema.Array(DeterministicRouteRule)),
});
export type DecisionEngineSettingsPatch = typeof DecisionEngineSettingsPatch.Type;

export const RouteCandidateThread = Schema.Struct({ threadId: ThreadId, title: Schema.String });
export type RouteCandidateThread = typeof RouteCandidateThread.Type;

export const RouteCandidateTemplate = Schema.Struct({
  templateId: EnvironmentTemplateId,
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
});
export type RouteCandidateTemplate = typeof RouteCandidateTemplate.Type;

export const DecisionRouteEvaluateInput = Schema.Struct({
  prompt: TrimmedNonEmptyString,
  projectId: Schema.optionalKey(ProjectId),
  sourceThreadId: Schema.optionalKey(ThreadId),
  candidateThreads: Schema.optionalKey(Schema.Array(RouteCandidateThread)),
  candidateTemplates: Schema.optionalKey(Schema.Array(RouteCandidateTemplate)),
  allowAutoRoute: Schema.optionalKey(Schema.Boolean),
});
export type DecisionRouteEvaluateInput = typeof DecisionRouteEvaluateInput.Type;

export const DecisionRouteAnswer = Schema.Struct({
  decisionId: TrimmedNonEmptyString,
  tier: Schema.Union([DecisionEngineTier, Schema.Literal("fail_open")]),
  provider: Schema.String,
  calibration: DecisionCalibration,
  action: Schema.Literals(["none", "new_thread", "route_existing"]),
  fitsExistingThread: Schema.Boolean,
  fitsExistingThreadConfidence: probability,
  targetThreadId: Schema.NullOr(ThreadId),
  targetRole: Schema.NullOr(EnvironmentTemplateRole),
  targetTemplateId: Schema.NullOr(EnvironmentTemplateId),
  confidence: probability,
  autoRouteEligible: Schema.Boolean,
  privacyDowngraded: Schema.Boolean,
  privacyReason: Schema.NullOr(Schema.String),
  timedOut: Schema.Boolean,
  latencyMs: Schema.Int,
});
export type DecisionRouteAnswer = typeof DecisionRouteAnswer.Type;

export const DecisionRouteFeedbackInput = Schema.Struct({
  decisionId: TrimmedNonEmptyString,
  outcome: DecisionRouteFeedbackOutcome,
  autoRouted: Schema.optionalKey(Schema.Boolean),
  chosenThreadId: Schema.optionalKey(ThreadId),
  chosenRole: Schema.optionalKey(EnvironmentTemplateRole),
  chosenTemplateId: Schema.optionalKey(EnvironmentTemplateId),
});
export type DecisionRouteFeedbackInput = typeof DecisionRouteFeedbackInput.Type;

export const DecisionRouteFeedbackResult = Schema.Struct({ recorded: Schema.Boolean });
export type DecisionRouteFeedbackResult = typeof DecisionRouteFeedbackResult.Type;

export const DecisionEngineTierStatus = Schema.Struct({
  tier: DecisionEngineTier,
  configured: Schema.Boolean,
  cooldownRemainingMs: Schema.Int,
});
export type DecisionEngineTierStatus = typeof DecisionEngineTierStatus.Type;

export const DecisionEngineCalibrationStats = Schema.Struct({
  total: Schema.Int,
  accepted: Schema.Int,
  overridden: Schema.Int,
  dismissed: Schema.Int,
  undone: Schema.Int,
  acceptRate: probability,
});
export type DecisionEngineCalibrationStats = typeof DecisionEngineCalibrationStats.Type;

export const DecisionEngineStatusResult = Schema.Struct({
  mode: DecisionRoutingMode,
  tiers: Schema.Array(DecisionEngineTierStatus),
  stats: DecisionEngineCalibrationStats,
});
export type DecisionEngineStatusResult = typeof DecisionEngineStatusResult.Type;

export const DecisionEngineTestInput = Schema.Struct({ tier: DecisionEngineTier });
export type DecisionEngineTestInput = typeof DecisionEngineTestInput.Type;

export const DecisionEngineTestResult = Schema.Struct({
  tier: DecisionEngineTier,
  ok: Schema.Boolean,
  latencyMs: Schema.Int,
  message: Schema.String,
});
export type DecisionEngineTestResult = typeof DecisionEngineTestResult.Type;

export class DecisionEngineError extends Schema.TaggedError<DecisionEngineError>()(
  "DecisionEngineError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

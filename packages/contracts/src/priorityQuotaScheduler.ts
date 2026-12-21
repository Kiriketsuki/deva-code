import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { EnvironmentTemplateId } from "./environmentTemplates.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { ThreadGroupId } from "./threadTopology.ts";

export const ThreadPriority = Schema.Literals(["P0", "P1", "P2", "P3", "hold"]);
export type ThreadPriority = typeof ThreadPriority.Type;

export const PrioritySource = Schema.Literals([
  "explicit",
  "subgroup",
  "group",
  "parent",
  "default",
]);
export type PrioritySource = typeof PrioritySource.Type;

export const QuotaFailureKind = Schema.Literals([
  "quota_window_exhausted",
  "credits_exhausted",
  "pool_saturated",
  "transient_overload",
]);
export type QuotaFailureKind = typeof QuotaFailureKind.Type;

export const ProviderQuotaStatus = Schema.Literals([
  "healthy",
  "low",
  "exhausted",
  "credits_empty",
  "unknown",
]);
export type ProviderQuotaStatus = typeof ProviderQuotaStatus.Type;

const quotaFields = {
  quotaStatus: ProviderQuotaStatus,
  remainingPct: Schema.NullOr(Schema.Number),
  resetsAt: Schema.NullOr(IsoDateTime),
  healthyPoolAccounts: NonNegativeInt,
  totalPoolAccounts: NonNegativeInt,
};
export const ProviderQuotaGroupSnapshot = Schema.Struct({
  group: TrimmedNonEmptyString,
  ...quotaFields,
});
export type ProviderQuotaGroupSnapshot = typeof ProviderQuotaGroupSnapshot.Type;

export const ProviderQuotaSnapshot = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  driverKind: ProviderDriverKind,
  displayName: Schema.NullOr(Schema.String),
  ...quotaFields,
  source: Schema.Literals(["direct", "cliproxy", "combined", "unknown"]),
  crunchActive: Schema.Boolean,
  groups: Schema.Array(ProviderQuotaGroupSnapshot),
  checkedAt: IsoDateTime,
});
export type ProviderQuotaSnapshot = typeof ProviderQuotaSnapshot.Type;

export const QuotaCrunchPolicy = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  thresholdPct: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(25)),
  ),
  allowedPriorities: Schema.Array(ThreadPriority).pipe(
    Schema.withDecodingDefault(Effect.succeed(["P0", "P1"] as const)),
  ),
  maxParallelResumesPerTick: PositiveInt.pipe(Schema.withDecodingDefault(Effect.succeed(1))),
});
export type QuotaCrunchPolicy = typeof QuotaCrunchPolicy.Type;

export const DEFAULT_QUOTA_CRUNCH_POLICY: QuotaCrunchPolicy = Schema.decodeSync(QuotaCrunchPolicy)(
  {},
);

export const ProviderFallbackHop = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  model: Schema.optional(TrimmedNonEmptyString),
});
export type ProviderFallbackHop = typeof ProviderFallbackHop.Type;

export const ProviderFallbackMode = Schema.Literals(["auto", "suggest", "off"]);
export type ProviderFallbackMode = typeof ProviderFallbackMode.Type;

export const ProviderFallbackChain = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  role: Schema.optional(
    Schema.Literals([
      "default",
      "implementation",
      "research",
      "review",
      "design",
      "test",
      "general",
    ]),
  ),
  templateId: Schema.optional(EnvironmentTemplateId),
  mode: ProviderFallbackMode,
  maxWaitMinutes: PositiveInt.pipe(Schema.withDecodingDefault(Effect.succeed(30))),
  hops: Schema.Array(ProviderFallbackHop),
});
export type ProviderFallbackChain = typeof ProviderFallbackChain.Type;

export const PriorityQuotaGroupScopeKind = Schema.Literals(["group", "subgroup"]);
export type PriorityQuotaGroupScopeKind = typeof PriorityQuotaGroupScopeKind.Type;

export const GroupPriorityEntry = Schema.Struct({
  scopeKind: PriorityQuotaGroupScopeKind,
  scopeId: TrimmedNonEmptyString,
  parentGroupId: Schema.NullOr(TrimmedNonEmptyString),
  priority: ThreadPriority,
  updatedAt: IsoDateTime,
});
export type GroupPriorityEntry = typeof GroupPriorityEntry.Type;

export const FallbackRerouteEvent = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  fromProviderInstanceId: ProviderInstanceId,
  fromModel: Schema.NullOr(Schema.String),
  toProviderInstanceId: ProviderInstanceId,
  toModel: Schema.NullOr(Schema.String),
  quotaKind: QuotaFailureKind,
  mode: Schema.Literals(["auto", "suggest"]),
  status: Schema.Literals(["applied", "suggested", "dismissed"]),
  reason: Schema.String,
  decisionId: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
export type FallbackRerouteEvent = typeof FallbackRerouteEvent.Type;

export const PriorityQuotaStateSnapshot = Schema.Struct({
  providers: Schema.Array(ProviderQuotaSnapshot),
  crunchActive: Schema.Boolean,
  crunchPolicy: QuotaCrunchPolicy,
  groupPriorities: Schema.Array(GroupPriorityEntry),
  recentReroutes: Schema.Array(FallbackRerouteEvent),
  updatedAt: IsoDateTime,
});
export type PriorityQuotaStateSnapshot = typeof PriorityQuotaStateSnapshot.Type;

export const PriorityQuotaGetStateInput = Schema.Struct({});
export type PriorityQuotaGetStateInput = typeof PriorityQuotaGetStateInput.Type;

export const PriorityQuotaSetGroupPriorityInput = Schema.Struct({
  scopeKind: PriorityQuotaGroupScopeKind,
  scopeId: ThreadGroupId,
  parentGroupId: Schema.optional(Schema.NullOr(ThreadGroupId)),
  priority: Schema.NullOr(ThreadPriority),
});
export type PriorityQuotaSetGroupPriorityInput = typeof PriorityQuotaSetGroupPriorityInput.Type;

export const PriorityQuotaApplyRerouteInput = Schema.Struct({ eventId: TrimmedNonEmptyString });
export type PriorityQuotaApplyRerouteInput = typeof PriorityQuotaApplyRerouteInput.Type;

export const PriorityQuotaDismissRerouteInput = PriorityQuotaApplyRerouteInput;
export type PriorityQuotaDismissRerouteInput = typeof PriorityQuotaDismissRerouteInput.Type;

export class PriorityQuotaError extends Schema.TaggedError<PriorityQuotaError>()(
  "PriorityQuotaError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return `Could not complete priority quota operation ${this.operation}.`;
  }
}

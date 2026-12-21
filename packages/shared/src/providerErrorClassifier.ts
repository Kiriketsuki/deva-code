import type { OrchestrationV2ProviderFailureClass, QuotaFailureKind } from "@deva/contracts";

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export interface ClassifiedQuotaError {
  readonly kind: QuotaFailureKind;
  readonly model?: string;
  readonly resetAt: string | null;
  readonly supportsAutoResume: boolean;
  readonly supportsFallbackReroute: boolean;
  readonly retryable: boolean;
}

interface QuotaErrorInput {
  readonly message?: string | null;
  readonly code?: string | null;
  readonly status?: number | null;
  readonly failureClass?: OrchestrationV2ProviderFailureClass | null;
  readonly resetAt?: string | null;
  readonly nowMs?: number;
}

function classifyKind(
  input: QuotaErrorInput,
  poolModel: string | undefined,
): QuotaFailureKind | null {
  const text = [input.code, input.message].join(" ").toLowerCase().replace(/[_-]+/g, " ");
  const status =
    input.message?.match(
      /(?:^\s*|\b(?:http(?:\/\d(?:\.\d)?)?|status(?: code)?|error|code)["':=\s]+)(402|429|503|529)\b/i,
    )?.[1] ?? input.message?.match(/\((402|429|503|529)\)/)?.[1];
  const hasStatus = (value: number) =>
    input.status === value || input.code === String(value) || status === String(value);
  // A gateway can wrap a billing or pool error in a generic 429.
  if (
    hasStatus(402) ||
    /\b(?:credit balance (?:is )?too low|insufficient (?:quota|credits?)|billing hard limit|payment required|out of credits|zero spend cap|exceeded your current quota,? please check your plan and billing)\b/.test(
      text,
    )
  )
    return "credits_exhausted";
  if (
    poolModel ||
    /\b(?:all accounts (?:are )?exhausted|no (?:healthy|available) accounts|pool (?:exhausted|saturated)|all credentials (?:are )?rate limited|upstream pool)\b/.test(
      text,
    )
  )
    return "pool_saturated";
  if (
    hasStatus(503) ||
    hasStatus(529) ||
    /\b(?:overloaded|service unavailable|high demand|capacity exceeded|try again in a few seconds)\b/.test(
      text,
    )
  )
    return "transient_overload";
  if (
    hasStatus(429) ||
    input.failureClass === "usage_limit" ||
    /\b(?:too many requests|third party quota reached|rate limit(?:ed)?|resource exhausted|quota (?:exhausted|exceeded)|usage limit)\b/.test(
      text,
    )
  )
    return "quota_window_exhausted";
  return null;
}

function resetTime({ message, resetAt, nowMs }: QuotaErrorInput): string | null {
  const iso =
    resetAt ??
    message?.match(/\b\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)\b/i)?.[0];
  if (iso) {
    const time = Date.parse(iso);
    return Number.isFinite(time) ? DateTime.formatIso(DateTime.makeUnsafe(time)) : null;
  }
  const duration = message?.match(
    /\b(?:resets? in|retry[ -]after|try again in)\s*:?\s*((?:\d+(?:\.\d+)?\s*(?:days?|hours?|minutes?|seconds?|mins?|secs?|[dhms])\s*)+)(?![a-z])/i,
  )?.[1];
  if (!duration) return null;
  let seconds = 0;
  for (const [, value, unit] of duration.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)) {
    seconds += Number(value) * (unit === "d" ? 86400 : unit === "h" ? 3600 : unit === "m" ? 60 : 1);
  }
  const time = DateTime.make(
    (nowMs ?? DateTime.toEpochMillis(DateTime.nowUnsafe())) + seconds * 1000,
  );
  return Option.isSome(time) ? DateTime.formatIso(time.value) : null;
}

export function classifyProviderQuotaError(input: QuotaErrorInput): ClassifiedQuotaError | null {
  const poolModel = input.message?.match(
    /\ball credentials for model (\S+) are cooling down\b/i,
  )?.[1];
  const kind = classifyKind(input, poolModel);
  if (kind === null) return null;
  return {
    kind,
    ...(kind === "pool_saturated" && poolModel ? { model: poolModel } : {}),
    resetAt: resetTime(input),
    supportsAutoResume: kind !== "credits_exhausted",
    supportsFallbackReroute: kind !== "transient_overload",
    retryable: kind !== "credits_exhausted",
  };
}

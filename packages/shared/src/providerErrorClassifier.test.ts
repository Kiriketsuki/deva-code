import { expect, it } from "@effect/vitest";
import { classifyProviderQuotaError as classify } from "./providerErrorClassifier.ts";
import { threadErrorSummary } from "./orchestrationV2ThreadError.ts";

const messages = {
  credits_exhausted: [
    "credit balance too low",
    "Your credit balance is too low",
    "insufficient_quota",
    "insufficient credits",
    "billing hard limit",
    "Payment required",
    "Out of credits",
    "zero spend cap",
    "You exceeded your current quota, please check your plan and billing details.",
  ],
  pool_saturated: [
    "CLIProxyAPI: all accounts exhausted",
    "no healthy accounts",
    "pool exhausted",
    "pool saturated",
    "no available accounts",
    "all credentials rate limited",
    "upstream pool",
  ],
  transient_overload: [
    "overloaded",
    "overloaded_error",
    "529",
    "503",
    "service unavailable",
    "temporarily overloaded",
    "high demand",
    "capacity exceeded",
    "try again in a few seconds",
  ],
  quota_window_exhausted: [
    "Third-party quota reached",
    "rate_limit_exceeded",
    "RESOURCE_EXHAUSTED",
    "QUOTA_EXHAUSTED",
    "usage limit",
    "quota exceeded",
    "subscription_sharing_usage_limit_exceeded",
  ],
};

for (const [kind, examples] of Object.entries(messages)) {
  it.each(examples)("classifies %s even inside a 429", (message) => {
    expect(classify({ message, status: 429 })).toEqual({
      kind,
      resetAt: null,
      supportsAutoResume: kind !== "credits_exhausted",
      supportsFallbackReroute: kind !== "transient_overload",
      retryable: kind !== "credits_exhausted",
    });
  });
}

it.each([
  "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down (last error: rate_limit_error: This request would exceed your account's rate limit. Please try again later.) (retry after 2h8m26s)",
  "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down via provider anthropic (retry after 1m) (last error: rate_limit_error (retry after 1h))",
  "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down (last error: rate_limit_error (retry after 1h))",
  "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down (reset after 1m) (last error: All credentials for model upstream are cooling down (reset after 1h))",
  "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down (reset after 1h2m3s)",
  "API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down",
])("classifies CLIProxyAPI pool cooldowns before nested rate limits: %s", (message) => {
  expect(classify({ message, nowMs: 0 })).toMatchObject({
    kind: "pool_saturated",
    model: "claude-opus-5-5",
  });
});

it.each([
  [402, "credits_exhausted"],
  [429, "quota_window_exhausted"],
  [503, "transient_overload"],
  [529, "transient_overload"],
] as const)("reads parenthesized status %s", (status, kind) => {
  expect(classify({ message: `API Error: Request rejected (${status})` })?.kind).toBe(kind);
});

it("uses structured status and codes and ignores unrelated errors", () => {
  expect(classify({ status: 402 })?.kind).toBe("credits_exhausted");
  expect(classify({ status: 429 })?.kind).toBe("quota_window_exhausted");
  expect(classify({ status: 503 })?.kind).toBe("transient_overload");
  expect(classify({ status: 529 })?.kind).toBe("transient_overload");
  expect(classify({ code: "insufficient_quota", failureClass: "usage_limit" })?.kind).toBe(
    "credits_exhausted",
  );
  expect(classify({ failureClass: "usage_limit" })).toMatchObject({
    kind: "quota_window_exhausted",
    resetAt: null,
  });
  expect(classify({ message: "connection failed", status: 500 })).toBeNull();
  expect(classify({ message: "input exceeded 402 tokens" })).toBeNull();
  expect(classify({ message: "API Error: 429" })?.kind).toBe("quota_window_exhausted");
});

it("normalizes resets and prefers explicit timestamps", () => {
  const nowMs = 0;
  expect(classify({ nowMs, message: "Third-party quota reached. Resets in 4m42s" })?.resetAt).toBe(
    "1970-01-01T00:04:42.000Z",
  );
  expect(classify({ nowMs, message: "429, retry after 120s" })?.resetAt).toBe(
    "1970-01-01T00:02:00.000Z",
  );
  expect(classify({ message: "Usage limit until 2030-01-01T01:00:00+01:00" })?.resetAt).toBe(
    "2030-01-01T00:00:00.000Z",
  );
  expect(classify({ message: "429, resets in 1h", resetAt: "2030-01-01T00:00:00Z" })?.resetAt).toBe(
    "2030-01-01T00:00:00.000Z",
  );
  expect(classify({ message: "429 resets in a while" })?.resetAt).toBeNull();
});

it("reports typed and legacy failures without carrying stale errors forward", () => {
  const failure = {
    message: "quota exceeded",
    class: "usage_limit" as const,
    code: null,
    retryable: null,
  };
  expect(threadErrorSummary(failure, null).lastErrorQuotaKind).toBe("quota_window_exhausted");
  expect(
    threadErrorSummary({ ...failure, quotaKind: "pool_saturated" }, null).lastErrorQuotaKind,
  ).toBe("pool_saturated");
  expect(threadErrorSummary(failure, "unrelated error").lastErrorQuotaKind).toBeNull();
});

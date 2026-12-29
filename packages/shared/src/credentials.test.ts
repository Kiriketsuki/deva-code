import { describe, expect, it } from "vite-plus/test";

import { findCredentialKinds, githubTokenChecksum, redactCredentialTokens } from "./credentials.ts";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const URL_SAFE = `${BASE62}-_`;
const HEX = "0123456789abcdef";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

let calls = 0;
/** Made-up random text, the same in each run. A complete value never stands in this file. */
const random = (length: number, alphabet = BASE62) => {
  let state = 366 + 7919 * calls++;
  return Array.from({ length }, () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return alphabet[(state >>> 16) % alphabet.length];
  }).join("");
};
const withChecksum = (prefix: string, body = random(30)) =>
  prefix + body + githubTokenChecksum(body);
const wrongChecksum = (prefix: string, body = random(30)) =>
  prefix + body + (githubTokenChecksum(body) === "000000" ? "111111" : "000000");

const jwtLike = `eyJ${random(24, URL_SAFE)}.eyJ${random(180, URL_SAFE)}.${random(342, URL_SAFE)}`;

describe("findCredentialKinds", () => {
  it("computes the checksum of a published and revoked GitHub token", () => {
    expect(githubTokenChecksum("zQWBuTSOoRi4A9spHcVY5ncnsDkxkJ")).toBe("0mLq17");
  });

  it.each([
    ["ghp_ with its checksum", withChecksum("ghp_"), "GitHub token"],
    ["gho_ with its checksum", withChecksum("gho_"), "GitHub token"],
    ["ghu_ with its checksum", withChecksum("ghu_"), "GitHub token"],
    ["ghs_ with its checksum", withChecksum("ghs_"), "GitHub token"],
    ["ghr_ with its checksum", withChecksum("ghr_"), "GitHub token"],
    // The checksum of these forms has no proof, so random text is enough.
    ["gho_ without a checksum", wrongChecksum("gho_"), "GitHub token"],
    ["ghu_ without a checksum", wrongChecksum("ghu_"), "GitHub token"],
    ["ghs_ without a checksum", wrongChecksum("ghs_"), "GitHub token"],
    ["a long ghr_", `ghr_${random(76)}`, "GitHub token"],
    ["the new installation token", `ghs_123456_${jwtLike}`, "GitHub token"],
    ["github_pat_", `github_pat_${random(22)}_${random(59)}`, "GitHub token"],
    ["Anthropic", `sk-ant-api03-${random(93, URL_SAFE)}AA`, "Anthropic key"],
    ["a Claude login", `sk-ant-oat01-${random(95, URL_SAFE)}`, "Claude login token"],
    [
      "an OpenAI project key",
      `sk-proj-${random(74, URL_SAFE)}T3BlbkFJ${random(74, URL_SAFE)}`,
      "OpenAI key",
    ],
    ["an old OpenAI key", `sk-${random(20)}T3BlbkFJ${random(20)}`, "OpenAI key"],
    ["OpenRouter", `sk-or-v1-${random(64, HEX)}`, "OpenRouter key"],
    ["an AWS key id", `AKIA${random(16, BASE32)}`, "AWS access key"],
    ["a temporary AWS key id", `ASIA${random(16, BASE32)}`, "AWS access key"],
    [
      "an AWS secret key by its name",
      `aws_secret_access_key = ${random(40)}`,
      "AWS secret access key",
    ],
    [
      "an AWS secret key in a command",
      `aws configure set aws_secret_access_key ${random(40)}`,
      "AWS secret access key",
    ],
    [
      "an AWS secret key in JSON",
      JSON.stringify({ SecretAccessKey: random(40) }),
      "AWS secret access key",
    ],
    [
      "a Slack bot token",
      `xoxb-${random(12, "123456789")}-${random(13, "123456789")}-${random(24)}`,
      "Slack token",
    ],
    [
      "a Slack user token",
      `xoxp-${random(12, "123456789")}-${random(12, "123456789")}-${random(13, "123456789")}-${random(32, HEX)}`,
      "Slack token",
    ],
    ["Groq", `gsk_${random(52)}`, "Groq key"],
    ["xAI", `xai-${random(80)}`, "xAI key"],
    ["Hugging Face", `hf_${random(34, BASE62.slice(10))}`, "Hugging Face token"],
    ["Perplexity", `pplx-${random(48)}`, "Perplexity key"],
    ["Replicate", `r8_${random(37)}`, "Replicate token"],
    ["Stripe", `sk_live_${random(24)}`, "Stripe key"],
    ["npm", withChecksum("npm_"), "npm token"],
    ["Linear", `lin_api_${random(40)}`, "Linear key"],
    ["SendGrid", `SG.${random(22, URL_SAFE)}.${random(43, URL_SAFE)}`, "SendGrid key"],
  ])("finds %s", (_name, value, kind) => {
    expect(findCredentialKinds(`Use ${value}\nfor the push.`)).toEqual([kind]);
  });

  it.each([
    ["a remote URL", (token: string) => `https://x-access-token:${token}@github.com/acme/app.git`],
    ["an assignment", (token: string) => `export GH_TOKEN="${token}"`],
    ["escaped text", (token: string) => JSON.stringify(`first\n${token}\nlast`)],
    ["a coloured terminal line", (token: string) => `\u001b[32m${token}\u001b[0m`],
    ["Markdown", (token: string) => `_${token}_`],
  ])("finds a token inside %s", (_name, wrap) => {
    expect(findCredentialKinds(wrap(withChecksum("ghp_")))).toEqual(["GitHub token"]);
  });

  it("names each kind once and never a value", () => {
    const token = withChecksum("ghp_");
    expect(findCredentialKinds(`${token} ${token} AKIA${random(16, BASE32)}`)).toEqual([
      "GitHub token",
      "AWS access key",
    ]);
  });

  it.each([
    ["a ghp_ sample with a wrong checksum", wrongChecksum("ghp_")],
    ["the GitHub documentation sample", "gho_16C7e42F292c6912E7710c838347Ae178B4a"],
    ["a masked token", `ghp_${"x".repeat(36)} and gho_${"*".repeat(36)}`],
    ["a cut token", `${withChecksum("ghp_").slice(0, 12)}...`],
    ["prefixes in prose", "The forms are ghp_, gho_, github_pat_, sk-ant-api03-, AKIA and xoxb-."],
    ["a pattern", "/^(gh[pousr]_)[A-Za-z0-9]{36}$/ and /AKIA[A-Z0-9]{16}/"],
    ["the alphabet as a body", "gho_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a repeated body", `gho_${"aB3dE6".repeat(6)}`],
    [
      "letters and digits in turn",
      `sk-ant-api03-${"a1b2c3d4e5f6g7h8i9j0".repeat(5).slice(0, 93)}AA`,
    ],
    ["words as a body", `sk-ant-api03-${"your-anthropic-key-goes-here-".repeat(4).slice(0, 93)}AA`],
    ["an identifier", `hf_${"loadPretrainedModelFromHubDirectory".slice(0, 34)}`],
    ["the AWS documentation key id", "AKIAIOSFODNN7EXAMPLE"],
    [
      "the AWS documentation secret key",
      "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    ],
    ["a Slack sample", `xoxb-${"123456789012-".repeat(2)}abcdefghijklmnopqrstuvwx`],
    ["a commit id after the AWS name", `aws_secret_access_key ${random(40, HEX)}`],
    // Forms that are often public or expired.
    ["a Google key", `AIza${random(35, URL_SAFE)}`],
    ["a JWT", jwtLike],
    ["a Stripe test key", `sk_test_${random(24)}`],
    ["a commit id", "98ea2abe7f5d3c1b0a9f8e7d6c5b4a3928170655"],
  ])("passes %s", (_name, text) => {
    expect(findCredentialKinds(text)).toEqual([]);
  });
});

describe("redactCredentialTokens", () => {
  const pair = (prefix: string, body: string) => `${prefix}${body}`;

  it.each([
    ["ghp_", pair("ghp_", random(36))],
    ["gho_", pair("gho_", random(36))],
    ["ghu_", pair("ghu_", random(36))],
    ["ghs_ classic", pair("ghs_", random(36))],
    ["ghs_ installation JWT", pair("ghs_123456_", jwtLike)],
    ["ghr_ 36-char", pair("ghr_", random(36))],
    ["ghr_ 76-char", pair("ghr_", random(76))],
    ["github_pat_", pair("github_pat_", `${random(22)}_${random(59)}`)],
    ["AWS AKIA", pair("AKIA", random(16, BASE32))],
    ["AWS ASIA", pair("ASIA", random(16, BASE32))],
    ["OpenAI sk-", pair("sk-proj-", random(32, URL_SAFE))],
    ["Slack xoxb-", pair("xoxb-", `${random(10, "123456789")}-${random(16)}`)],
  ])("redacts complete %s tokens", (_name, token) => {
    expect(redactCredentialTokens(`Failed with ${token}.`)).toBe("Failed with [redacted].");
  });

  it.each([
    ["cut ghp_", pair("ghp_", random(8))],
    ["cut gho_", pair("gho_", random(8))],
    ["cut ghu_", pair("ghu_", random(8))],
    ["cut ghs_ JWT", pair("ghs_123456_", `eyJ${random(12, URL_SAFE)}.eyJ${random(6, URL_SAFE)}`)],
    ["cut ghr_", pair("ghr_", random(8))],
    ["cut github_pat_ before underscore", pair("github_pat_", random(10))],
    ["cut github_pat_ after underscore", pair("github_pat_", `${random(22)}_${random(10)}`)],
    ["cut AWS AKIA 1 char", pair("AKIA", "7")],
    ["cut AWS AKIA 3 chars", pair("AKIA", "7B4")],
    ["cut AWS AKIA", pair("AKIA", random(6, BASE32))],
    ["cut AWS ASIA 2 chars with digit", pair("ASIA", "2M")],
    ["cut AWS ASIA", pair("ASIA", random(6, BASE32))],
  ])("redacts %s tokens", (_name, token) => {
    expect(redactCredentialTokens(`tail: ${token}...`)).toBe("tail: [redacted]...");
  });

  it("redacts tokens after letters, digits, underscores, escapes, and ANSI codes", () => {
    const token = pair("gho_", random(36));
    const ghs = pair("ghs_", random(36));
    const awsKey = pair("AKIA", random(16, BASE32));
    expect(
      redactCredentialTokens(`https://x-access-token:${token}@github.com/sample-org/app.git`),
    ).toBe("https://x-access-token:[redacted]@github.com/sample-org/app.git");
    expect(redactCredentialTokens(`token${token}`)).toBe("token[redacted]");
    expect(redactCredentialTokens(`1${token} 1${awsKey}`)).toBe("1[redacted] 1[redacted]");
    expect(redactCredentialTokens(`x_${token}`)).toBe("x_[redacted]");
    expect(redactCredentialTokens(`_${token}_`)).toBe("_[redacted]");
    expect(redactCredentialTokens(`token${ghs}`)).toBe("token[redacted]");
    expect(redactCredentialTokens(JSON.stringify(`first\n${token}\nlast`))).toBe(
      JSON.stringify("first\n[redacted]\nlast"),
    );
    expect(redactCredentialTokens(`\u001b[K${token} \u001b[K${awsKey}`)).toBe(
      "\u001b[K[redacted] \u001b[K[redacted]",
    );
    expect(redactCredentialTokens(`\u001b[31m${token}\u001b[0m \u001b[32m${awsKey}\u001b[0m`)).toBe(
      "\u001b[31m[redacted]\u001b[0m \u001b[32m[redacted]\u001b[0m",
    );
    expect(redactCredentialTokens(JSON.stringify(`\u001b[31m${token}\u001b[0m`))).toBe(
      JSON.stringify("\u001b[31m[redacted]\u001b[0m"),
    );
  });

  it("redacts complete and cut AWS secret access keys", () => {
    const secret = pair(random(20), `/${random(19)}`);
    const cutSecret = secret.slice(0, 16);
    expect(redactCredentialTokens(`aws_secret_access_key = ${secret}`)).toBe(
      "aws_secret_access_key = [redacted]",
    );
    expect(redactCredentialTokens(`AWS_SECRET_ACCESS_KEY=${secret}`)).toBe(
      "AWS_SECRET_ACCESS_KEY=[redacted]",
    );
    expect(redactCredentialTokens(`AWS_SECRET_ACCESS_KEY=${cutSecret}...`)).toBe(
      "AWS_SECRET_ACCESS_KEY=[redacted]...",
    );
    expect(redactCredentialTokens(`AWS_SECRET_ACCESS_KEY=${secret.slice(0, 3)}...`)).toBe(
      "AWS_SECRET_ACCESS_KEY=[redacted]...",
    );
    expect(redactCredentialTokens(JSON.stringify({ SecretAccessKey: secret }))).toBe(
      JSON.stringify({ SecretAccessKey: "[redacted]" }),
    );
    expect(redactCredentialTokens(`{"SecretAccessKey":"${secret.replaceAll("/", "\\/")}"}`)).toBe(
      '{"SecretAccessKey":"[redacted]"}',
    );
    const embeddedPrefixSecret = pair(pair("wJalr", "AKIA7B4C9D2E"), pair("+", random(20)));
    expect(redactCredentialTokens(`AWS_SECRET_ACCESS_KEY=${embeddedPrefixSecret}`)).toBe(
      "AWS_SECRET_ACCESS_KEY=[redacted]",
    );
    expect(redactCredentialTokens(`aws configure set aws_secret_access_key ${secret}`)).toBe(
      "aws configure set aws_secret_access_key [redacted]",
    );
    expect(redactCredentialTokens(`aws configure set aws_secret_access_key "${cutSecret}"`)).toBe(
      'aws configure set aws_secret_access_key "[redacted]"',
    );
  });

  it.each([
    "npm_config_registry=https://registry.npmjs.org/",
    "npm_lifecycle_event=test",
    "highs_count=12 weighs_kg=70",
    "missing GH_TOKEN and GITHUB_TOKEN",
    "GITHUB_PAT_FILE=/etc/pat",
    "AWS_SECRET_ACCESS_KEY is not set",
    "Missing aws_secret_access_key in profile",
    "region SLOVAKIA ASIA_PACIFIC Asia/Tokyo ASIAN ASIANS ASIATIC EURASIA12345",
    "task-12345678 disk-space-warning sk-SK hf_hub_cache",
    "Known prefixes: ghp_, gho_, github_pat_, AKIA, ASIA, xoxb-.",
  ])("keeps normal error text readable: %s", (line) => {
    expect(redactCredentialTokens(line)).toBe(line);
  });
});

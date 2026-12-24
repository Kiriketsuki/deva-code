// oxlint-disable effecttsgo/node-builtin-import -- makes real private keys, synchronously, for the test table
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "vite-plus/test";

import { findCredentialKinds, githubTokenChecksum } from "./credentials.ts";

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
const pem = String(
  NodeCrypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }),
);
const rsaPem = String(
  NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    type: "pkcs1",
    format: "pem",
  }),
);
const ed448Pem = String(
  NodeCrypto.generateKeyPairSync("ed448").privateKey.export({ type: "pkcs8", format: "pem" }),
);
const encryptedPem = String(
  NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    type: "pkcs1",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "made up",
  }),
);
const maskedBundle = [
  "-----BEGIN PRIVATE KEY-----\n[REDACTED]\n-----END PRIVATE KEY-----",
  `-----BEGIN CERTIFICATE-----\n${random(64)}\n${random(64)}\n-----END CERTIFICATE-----`,
].join("\n");
const numbered = (text: string, before: string, after: string) =>
  text
    .split("\n")
    .map((line, index) => `${before}${index + 1}${after}${line}`)
    .join("\n");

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
    ["a short private key", pem, "private key"],
    ["an RSA private key", rsaPem, "private key"],
    ["a private key in JSON", JSON.stringify({ key: rsaPem }), "private key"],
    ["a private key in a diff", rsaPem.replace(/^/gm, "+   "), "private key"],
    ["a private key in a removed diff", rsaPem.replace(/^/gm, "-"), "private key"],
    ["a private key with line numbers", numbered(rsaPem, "     ", "\t"), "private key"],
    ["a private key from grep", numbered(rsaPem, "certs/key.pem:", ":"), "private key"],
    ["a private key in a comment", rsaPem.replace(/^/gm, "// "), "private key"],
    ["a private key in a log", rsaPem.replace(/^/gm, "[12:00:01] "), "private key"],
    ["an Ed448 private key", ed448Pem, "private key"],
    ["an encrypted private key in JSON", JSON.stringify({ key: encryptedPem }), "private key"],
    ["an encrypted private key in a diff", encryptedPem.replace(/^/gm, "-"), "private key"],
    ["a private key without its end", rsaPem.slice(0, 200), "private key"],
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
    [
      "a private key header in prose",
      "It begins with -----BEGIN PRIVATE KEY----- and a real body.",
    ],
    [
      "a private key with a cut body",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----",
    ],
    [
      "a private key with a filler body",
      `-----BEGIN PRIVATE KEY-----\n${`${"abc123".repeat(11).slice(0, 64)}\n`.repeat(4)}-----END PRIVATE KEY-----`,
    ],
    [
      "a public key",
      `-----BEGIN PUBLIC KEY-----\n${random(64)}\n${random(64)}\n-----END PUBLIC KEY-----`,
    ],
    [
      "a private key header above hashes",
      `-----BEGIN PRIVATE KEY-----\nsha256: ${random(64, HEX)}\nsha256: ${random(64, HEX)}`,
    ],
    ["a masked private key above a certificate", maskedBundle],
    ["the same in a removed diff", maskedBundle.replace(/^/gm, "-")],
    [
      "a private key header above a constant",
      `const HEADER = "-----BEGIN PRIVATE KEY-----";\nconst icon = "${random(64)}";`,
    ],
    [
      "a private key header above a lock file",
      `Find -----BEGIN PRIVATE KEY-----\n  integrity: sha512-${random(86)}==`,
    ],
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

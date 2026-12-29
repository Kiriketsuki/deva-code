import { describe, expect, it } from "vite-plus/test";

import { appendAcpStderrTail, sanitizeAcpStderrExcerpt } from "./stderr.ts";

describe("AcpStderr", () => {
  it("redacts home paths, pairing URLs, and tokens from stderr excerpts", () => {
    const excerpt = sanitizeAcpStderrExcerpt(
      [
        "Invalid project config at /Users/ada/.cursor/cli.json",
        "Authorization: Bearer secret-token-value",
        "Sign in: https://accounts.google.com/o/oauth2/v2/auth?state=oauth-state-value",
        "Visit http://localhost:5733/pair#token=ABCDEF for pairing",
        "key=sk-abcdefghijklmnopqrstuv",
      ].join("\n"),
      "/home/server",
      { HOME: "/Users/ada" },
    );

    expect(excerpt).toContain("Invalid project config at ~/.cursor/cli.json");
    expect(excerpt).toContain("Bearer [redacted]");
    expect(excerpt).toContain("[pairing-url]");
    expect(excerpt).toContain("[redacted]");
    expect(excerpt).not.toContain("secret-token-value");
    expect(excerpt).not.toContain("ABCDEF");
    expect(excerpt).toContain("[sign-in-url]");
    expect(excerpt).not.toContain("oauth-state-value");
    expect(excerpt).not.toContain("sk-abcdefghijklmnopqrstuv");
  });

  it("redacts hyphenated OpenAI project keys and header credentials", () => {
    const excerpt = sanitizeAcpStderrExcerpt(
      [
        "openai=sk-proj-abcdefghijklmnopqrstuvwxyz012345",
        "svc=sk-svcacct-abcdefghijklmnopqrstuvwxyz012345",
        "anthropic=sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345",
        "Authorization: Basic dXNlcjpwYXNz",
        "x-api-key: ant-api-key-value",
      ].join("\n"),
      "/Users/ada",
      {},
    );

    expect(excerpt).toContain("[redacted]");
    expect(excerpt).toContain("Authorization: Basic [redacted]");
    expect(excerpt).toContain("x-api-key: [redacted]");
    expect(excerpt).not.toContain("sk-proj-");
    expect(excerpt).not.toContain("sk-svcacct-");
    expect(excerpt).not.toContain("sk-ant-api03-");
    expect(excerpt).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(excerpt).not.toContain("dXNlcjpwYXNz");
    expect(excerpt).not.toContain("ant-api-key-value");
  });

  it("redacts the whole key when its body contains underscores", () => {
    const excerpt = sanitizeAcpStderrExcerpt(
      [
        "anthropic=sk-ant-api03-AbCdEf_GhIjKlMnOpQr-StUvWx_yz0123456789-AA",
        "openai=sk-proj-AbCdEfGhIj_KlMnOpQrStUv-WxYz_0123456789",
      ].join("\n"),
      "/Users/ada",
      {},
    );

    expect(excerpt).toBe("anthropic=[redacted]\nopenai=[redacted]");
  });

  it("redacts all GitHub token forms and AWS keys, including cut tokens", () => {
    const join = (prefix: string, body: string) => `${prefix}${body}`;
    const ghp = join("ghp_", "AbCdEf1234567890GhIjKl1234567890MnOp");
    const gho = join("gho_", "QrStUv1234567890WxYzAb1234567890CdEf");
    const ghu = join("ghu_", "GhIjKl1234567890MnOpQr1234567890StUv");
    const ghs = join("ghs_", "12345_eyJhbGciOiJ.eyJzdWIiOiIx.Sig_Part-99");
    const ghr = join("ghr_", "WxYzAb1234567890CdEfGh1234567890IjKl");
    const pat = join("github_pat_", "AbCdEf1234567890123456_GhIjKlMnOpQrStUvWxYz");
    const akia = join("AKIA", "7B4C9D2E3F5G6H7J");
    const asia = join("ASIA", "2M3N4P5Q6R7S2T3U");
    const awsSecret = join("wJalrXUtnFEMI/K7MDENG", "+bPxRfiCYzzzzKEY1234");
    const cutGho = gho.slice(0, 12);
    const cutPat = pat.slice(0, 20);
    const cutAkia = akia.slice(0, 10);
    const cutAsia = asia.slice(0, 10);
    const cutAwsSecret = awsSecret.slice(0, 16);

    const excerpt = sanitizeAcpStderrExcerpt(
      [
        `push failed for https://x-access-token:${gho}@github.com/sample-org/app.git`,
        `ghp=${ghp} ghu=${ghu} ghs=${ghs} ghr=${ghr}`,
        `pat=${pat}`,
        `aws=${akia} sts=${asia}`,
        `aws_secret_access_key = ${awsSecret}`,
        `AWS_SECRET_ACCESS_KEY=${cutAwsSecret}...`,
        `wrapped: {"m":"failed\\n${gho}"} \u001b[K${gho} token${gho} 1${gho} x_${gho}`,
        `cut=${cutGho}... ${cutPat} ${cutAkia}... ${cutAsia}`,
      ].join("\n"),
      "/Users/ada",
      {},
    );

    expect(excerpt).toBe(
      [
        "push failed for https://x-access-token:[redacted]@github.com/sample-org/app.git",
        "ghp=[redacted] ghu=[redacted] ghs=[redacted] ghr=[redacted]",
        "pat=[redacted]",
        "aws=[redacted] sts=[redacted]",
        "aws_secret_access_key = [redacted]",
        "AWS_SECRET_ACCESS_KEY=[redacted]...",
        'wrapped: {"m":"failed\\n[redacted]"} \u001b[K[redacted] token[redacted] 1[redacted] x_[redacted]',
        "cut=[redacted]... [redacted] [redacted]... [redacted]",
      ].join("\n"),
    );
  });

  it("keeps ordinary error words readable", () => {
    const line = [
      "npm ERR! npm_config_registry=https://registry.npmjs.org/",
      "Metric highs_count=4 in ASIA_PACIFIC (Asia/Tokyo, ASIAN)",
      "Missing GH_TOKEN and AWS_SECRET_ACCESS_KEY is not set for task-12345678",
    ].join("\n");

    expect(sanitizeAcpStderrExcerpt(line, "/Users/ada", {})).toBe(line);
  });

  it("drops the trailing half when the stderr tail buffer cuts a credential in two", () => {
    const join = (prefix: string, body: string) => `${prefix}${body}`;
    const samples = [
      join("ghp_", "AbCdEf1234567890GhIjKl1234567890MnOp"),
      join("gho_", "QrStUv1234567890WxYzAb1234567890CdEf"),
      join("ghu_", "GhIjKl1234567890MnOpQr1234567890StUv"),
      join("ghs_", "12345_eyJhbGciOiJ.eyJzdWIiOiIx.Sig_Part-99"),
      join("ghr_", "WxYzAb1234567890CdEfGh1234567890IjKl"),
      join("github_pat_", "AbCdEf1234567890123456_GhIjKlMnOpQrStUvWxYz"),
      join("AKIA", "7B4C9D2E3F5G6H7J"),
      join("ASIA", "2M3N4P5Q6R7S2T3U"),
      join("sk-proj-", "AbCdEf1234567890GhIjKlMnOpQrStUv"),
      join("xoxb-", "123456789012-AbCdEfGhIjKlMnOpQr"),
    ];

    for (const token of samples) {
      const half = Math.floor(token.length / 2);
      const trailing = token.slice(half);
      const filler = "x".repeat(4_096 - trailing.length - 1);
      // Place the token so a raw 4096-char tail slice would cut right in the middle of it.
      const tail = appendAcpStderrTail(`prefix ${token.slice(0, half)}`, `${trailing}\n${filler}`);
      const excerpt = sanitizeAcpStderrExcerpt(tail, "/Users/ada", {});
      expect(tail.length).toBeLessThanOrEqual(4_096);
      expect(excerpt).not.toContain(trailing);
      expect(excerpt).toBe(filler);
    }

    const awsSecret = join("wJalrXUtnFEMI/K7MDENG", "+bPxRfiCYzzzzKEY1234");
    const awsTrailing = awsSecret.slice(20);
    const awsFiller = "z".repeat(4_096 - awsTrailing.length - 1);
    const awsTail = appendAcpStderrTail(`aws_secret_access_key = ${awsSecret}\n`, awsFiller);
    expect(sanitizeAcpStderrExcerpt(awsTail, "/Users/ada", {})).toBe(awsFiller);

    const bearerValue = join("secret", "BearerTailValue12345");
    const bearerFiller = "y".repeat(4_096 - 10);
    const bearerTail = appendAcpStderrTail(`Authorization: Bearer ${bearerValue}\n`, bearerFiller);
    expect(sanitizeAcpStderrExcerpt(bearerTail, "/Users/ada", {})).toBe(bearerFiller);

    // An unlisted secret format on a cut line is also dropped with the partial first line.
    const customTail = appendAcpStderrTail(
      `custom_key=${join("secretPrefix", "CustomSecretTail98765")}\n`,
      "w".repeat(4_096 - 15),
    );
    expect(sanitizeAcpStderrExcerpt(customTail, "/Users/ada", {})).toBe("w".repeat(4_096 - 15));

    // A single line longer than the buffer reports omission until a complete line follows.
    const long1 = appendAcpStderrTail("", `${"a".repeat(4_100)}secretHead`);
    const long2 = appendAcpStderrTail(long1, "secretMiddle");
    const longEnded = appendAcpStderrTail(long2, "secretEnd\n");
    const longEndedWithBlank = appendAcpStderrTail(longEnded, "\n");
    const longSingleWithNewline = appendAcpStderrTail("", `${"b".repeat(4_200)}\n`);
    const longSingleWithManyBlanks = appendAcpStderrTail(
      "",
      `${"c".repeat(4_200)}\n${"\n".repeat(4_096)}`,
    );
    const long3 = appendAcpStderrTail(long2, "secretEnd\nreal error line\n");
    const long4 = appendAcpStderrTail(longEnded, "real error line\n");
    expect(sanitizeAcpStderrExcerpt(long1, "/Users/ada", {})).toBe(
      "[stderr line omitted: exceeded 4096 chars]",
    );
    expect(sanitizeAcpStderrExcerpt(longEnded, "/Users/ada", {})).toBe(
      "[stderr line omitted: exceeded 4096 chars]",
    );
    expect(sanitizeAcpStderrExcerpt(longEndedWithBlank, "/Users/ada", {})).toBe(
      "[stderr line omitted: exceeded 4096 chars]",
    );
    expect(sanitizeAcpStderrExcerpt(longSingleWithNewline, "/Users/ada", {})).toBe(
      "[stderr line omitted: exceeded 4096 chars]",
    );
    expect(sanitizeAcpStderrExcerpt(longSingleWithManyBlanks, "/Users/ada", {})).toBe(
      "[stderr line omitted: exceeded 4096 chars]",
    );
    expect(sanitizeAcpStderrExcerpt(long3, "/Users/ada", {})).toBe("real error line");
    expect(sanitizeAcpStderrExcerpt(long4, "/Users/ada", {})).toBe("real error line");
  });
});

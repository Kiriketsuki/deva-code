import {
  SecretProviderId,
  SecretProviderKind,
  SecretRequestError,
  ThreadId,
  TurnItemId,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  classifiedPaste,
  detectPastedSecret,
  detectPastedSecrets,
  isSuspiciousPaste,
  pastedSecretsInEdit,
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestLink,
  secretRequestPrivacyNote,
  secretRequestReasonParts,
  configuredSecretSources,
} from "./secretRequest.ts";

describe("secretRequestDisplay", () => {
  it("never offers the form for a request inherited from another thread", () => {
    expect(secretRequestDisplay({ secretStatus: "pending" }, "inherited")).toEqual({
      kind: "pending-elsewhere",
      label: "Waiting for an answer in the original thread",
    });
    expect(secretRequestDisplay({ secretStatus: "saved" }, "inherited")).toMatchObject({
      outcome: "saved",
    });
  });
});

describe("secretRequestAnswerInput", () => {
  const single = { id: "item", threadId: "thread", label: "Token" } as const;
  const login = {
    ...single,
    delivery: "file",
    fields: [
      { name: "email", label: "Email", secret: false },
      { name: "password", label: "Password" },
      { name: "host", label: "Host", optional: true },
    ],
  } as const;
  const ids = { threadId: "thread", turnItemId: "item" };

  it("answers a single request with its trimmed secret", () => {
    expect(
      secretRequestAnswerInput(single as never, { type: "save", values: { "": " t " } }),
    ).toEqual({ ...ids, answer: { type: "save", secret: "t" } });
    expect(secretRequestAnswerInput(single as never, { type: "save", values: { "": " " } })).toBe(
      null,
    );
  });

  it("answers a fields request once every required field has a value, keyed by name", () => {
    expect(
      secretRequestAnswerInput(login as never, {
        type: "save",
        values: { email: "a@acme.dev ", password: "pw" },
      }),
    ).toEqual({
      ...ids,
      answer: { type: "save", values: { email: "a@acme.dev", password: "pw" } },
    });
    expect(
      secretRequestAnswerInput(login as never, { type: "save", values: { email: "a@acme.dev" } }),
    ).toBe(null);
    expect(
      secretRequestAnswerInput(login as never, {
        type: "save",
        values: { email: "a", password: "pw", host: "h:1" },
      })?.answer,
    ).toEqual({ type: "save", values: { email: "a", password: "pw", host: "h:1" } });
    // An unset field named like an Object.prototype member is empty, not that member.
    const named = { ...single, fields: [{ name: "constructor", label: "Key" }] } as const;
    expect(secretRequestAnswerInput(named as never, { type: "save", values: {} })).toBe(null);
  });
});

describe("secretRequestPrivacyNote", () => {
  it("does not promise to hide a value that the agent's commands can read", () => {
    expect(secretRequestPrivacyNote({})).toBe("Stored securely, never shown to the agent");
    expect(secretRequestPrivacyNote({ delivery: "file" })).not.toContain("never shown");
  });
});

describe("secretRequestLink", () => {
  it.each([
    [
      "Open this link and sign in: https://a.dev/x?s=1. Then paste the code.",
      "https://a.dev/x?s=1",
    ],
    ["Open [https://a.dev/x?s=1](https://a.dev/x?s=1) and sign in.", "https://a.dev/x?s=1"],
    ["Open **https://a.dev/x?s=1** and sign in.", "https://a.dev/x?s=1"],
    ["Open https://a.dev or https://b.dev.", undefined],
    ["Open [https://a.dev](https://b.dev).", undefined],
    ["Paste the code the CLI printed.", undefined],
  ])("finds the one link in a reason: %s", (reason, href) => {
    expect(secretRequestLink({ reason })?.href).toBe(href);
  });
});

describe("secretRequestReasonParts", () => {
  it("keeps balanced parentheses in the link and the trailing punctuation in the reason", () => {
    const url = "https://a.dev/page_(keys)";
    const after = ")".repeat(32_000) + ".";
    expect(secretRequestReasonParts({ url, reason: "Open " + url + after })).toEqual({
      before: "Open ",
      link: { href: url, host: "a.dev" },
      after,
    });
  });

  it("uses the original span when the host or root path normalizes", () => {
    expect(secretRequestReasonParts({ reason: "Go to https://A.dev?state=abc." })).toEqual({
      before: "Go to ",
      link: { href: "https://a.dev/?state=abc", host: "a.dev" },
      after: ".",
    });
    expect(
      secretRequestReasonParts({
        url: "https://a.dev/keys",
        reason:
          "Skip https://a.dev/keys_ and https://a.dev/keys/ for [https://a.dev/keys](https://a.dev/keys).",
      }),
    ).toMatchObject({
      before: "Skip https://a.dev/keys_ and https://a.dev/keys/ for ",
      after: ".",
    });
  });

  it("shows a link once: in place when the reason has it, else after the reason", () => {
    expect(
      secretRequestReasonParts({ reason: "Sign in at https://a.dev/login. Then paste it." }),
    ).toEqual({
      before: "Sign in at ",
      link: { href: "https://a.dev/login", host: "a.dev" },
      after: ". Then paste it.",
    });
    expect(
      secretRequestReasonParts({ url: "https://a.dev", reason: "Open https://a.dev to sign in" }),
    ).toMatchObject({ before: "Open ", after: " to sign in" });
    expect(
      secretRequestReasonParts({ url: "https://a.dev/keys", reason: "to create checkouts " }),
    ).toMatchObject({
      before: "to create checkouts ",
      link: { href: "https://a.dev/keys" },
      after: "",
    });
    expect(
      secretRequestReasonParts({
        url: "https://a.dev",
        reason: "Not https://a.dev-old or https://a.dev.io: open https://a.dev, then paste.",
      }),
    ).toMatchObject({
      before: "Not https://a.dev-old or https://a.dev.io: open ",
      after: ", then paste.",
    });
    expect(
      secretRequestReasonParts({ reason: "Did you open https://a.dev? Paste it." }),
    ).toMatchObject({ before: "Did you open ", after: "? Paste it." });
    expect(
      secretRequestReasonParts({ reason: "Open [keys](https://a.dev/keys) and copy one." }),
    ).toMatchObject({ before: "Open keys (", after: ") and copy one." });
    expect(
      secretRequestReasonParts({
        url: "https://a.dev",
        reason: "Use https://b.dev/?next=https://a.dev",
      }),
    ).toMatchObject({ before: "Use https://b.dev/?next=https://a.dev ", after: "" });
    expect(secretRequestReasonParts({ reason: "Paste the code." })).toEqual({
      before: "Paste the code.",
      link: null,
      after: "",
    });
  });
});

describe("secretRequestFailureMessage", () => {
  it("passes through server errors but hides anything that could echo the payload", () => {
    expect(
      secretRequestFailureMessage(new SecretRequestError({ reason: "already_answered" })),
    ).toBe("This secret request was already answered.");
    expect(secretRequestFailureMessage(new Error('Expected string, got "whsec_1"'))).toBe(
      "Could not answer the request. Try again.",
    );
    expect(secretRequestFailureMessage(undefined)).toBe("Could not answer the request. Try again.");
  });
});

describe("configuredSecretSources", () => {
  const onePassword = SecretProviderId.make("1password");
  const providers = {
    [SecretProviderId.make("later")]: {
      kind: SecretProviderKind.make("from_a_newer_build"),
      label: "Later",
      config: {},
    },
  };

  it("hides providers with no registered driver", () => {
    expect(configuredSecretSources(providers)).toEqual([]);
  });

  it("answers with a reference only in the provider's syntax", () => {
    const source = {
      id: onePassword,
      label: "Test vault",
      isReference: (text: string) => /^op:\/\/[^/]+\/[^/]+\/[^/]+$/.test(text),
      referencePlaceholder: "op://vault/item/field",
      invalidReferenceMessage: "Expected a vault reference.",
    };
    const item = {
      id: TurnItemId.make("item-1"),
      threadId: ThreadId.make("thread-1"),
      label: "Deploy token",
    };
    expect(
      secretRequestAnswerInput(item, {
        type: "reference",
        source,
        reference: " op://vault/item/field ",
      })?.answer,
    ).toEqual({
      type: "reference",
      reference: { provider: onePassword, reference: "op://vault/item/field" },
    });
    expect(
      secretRequestAnswerInput(item, { type: "reference", source, reference: "vault/item" }),
    ).toBeNull();
    // A reference answers one value, never a card with fields.
    const fields = [{ name: "password", label: "Password" }];
    expect(
      secretRequestAnswerInput(
        { ...item, fields },
        { type: "reference", source, reference: "op://vault/item/field" },
      ),
    ).toBeNull();
  });
});

describe("detectPastedSecret", () => {
  const hex = (length: number) => "0123456789abcdef".repeat(8).slice(0, length);
  const base62 = (length: number) => "aB3dEF5gH7jK9mN1pQ2rS4tU6vW8xY0zA".repeat(8).slice(0, length);
  const aiza = `AIza${base62(35)}`;
  const lowercaseBody = "abcdefghijklmnopqrstuvwxyz0123456789";
  const lowercaseGithub = "ghp_" + lowercaseBody;
  const lowercaseGoogle = "AIzaSyA1b2c3" + lowercaseBody.slice(0, 27);

  it("names a known key shape", () => {
    const key = `sk-or-v1-${hex(64)}`;
    expect(detectPastedSecret(`${key}\n`)).toEqual({
      value: key,
      name: "OPENROUTER_API_KEY",
    });
    expect(detectPastedSecret(`ghp_${base62(36)}`)?.name).toBe("GITHUB_TOKEN");
    expect(detectPastedSecret(`sk-ant-api03-${base62(93)}AA`)?.name).toBe("ANTHROPIC_API_KEY");
    expect(detectPastedSecret(`sk-proj-${base62(74)}T3BlbkFJ${base62(74)}`)?.name).toBe(
      "OPENAI_API_KEY",
    );
    expect(detectPastedSecret(`hf_${"aBCdefGH".repeat(5).slice(0, 34)}`)?.name).toBe("HF_TOKEN");
    expect(detectPastedSecret(aiza)?.name).toBe("GOOGLE_API_KEY");
  });

  it("keeps the name of a single NAME=value line", () => {
    const key = `gsk_${base62(52)}`;
    expect(detectPastedSecret(`MY_GROQ="${key}"`)).toMatchObject({ value: key, name: "MY_GROQ" });
    expect(detectPastedSecret(`GOOGLE_API_KEY=${aiza}`)?.name).toBe("GOOGLE_API_KEY");
  });

  it("keeps known prefixes under their assigned names alone and in an env block", () => {
    const secrets = [
      { name: "DEEPSEEK_API_KEY", value: "sk-3f9a2c7e1b5d4086af3e9c2b7d1e5f40" },
      { name: "OPENAI_API_KEY", value: "sk-" + base62(44) },
      { name: "GITHUB_TOKEN", value: lowercaseGithub },
      { name: "GOOGLE_API_KEY", value: lowercaseGoogle },
    ].map(({ name, value }) => ({ name, value, text: `${name}=${value}` }));
    for (const secret of secrets) {
      expect(detectPastedSecrets(secret.text)).toEqual({ secrets: [secret], text: "" });
    }
    const block = secrets.map((secret) => secret.text).join("\n");
    expect(detectPastedSecrets(block)).toEqual({ secrets, text: "" });
  });

  it("keeps duplicate keys in order and removes only detected lines from a mixed paste", () => {
    const key = `ghp_${base62(36)}`;
    const assignment = `export GITHUB_TOKEN = "${key}" # primary`;
    const second = `ghp_9${base62(35)}`;
    const publicLine = `VITE_KEY=${aiza}`;
    expect(
      detectPastedSecrets(`# config\r\n${assignment}\r\n${publicLine}\r\n${second}\r\nPORT=3000`),
    ).toEqual({
      secrets: [
        { name: "GITHUB_TOKEN", value: key, text: assignment },
        { name: "GITHUB_TOKEN", value: second, text: second },
      ],
      text: `# config\r\n${publicLine}\r\nPORT=3000`,
    });
  });

  it("leaves a NAME=value line alone when a build tool publishes that name", () => {
    for (const name of [
      "NEXT_PUBLIC_FIREBASE_API_KEY",
      "VITE_GOOGLE_MAPS_KEY",
      "EXPO_PUBLIC_KEY",
    ]) {
      expect(detectPastedSecret(`${name}=${aiza}`), name).toBeNull();
    }
  });

  it("matches common token families, headers and high entropy pastes", () => {
    for (const [value, name] of [
      ["sk-" + base62(20) + "T3BlbkFJ" + base62(20), "OPENAI_API_KEY"],
      ["sk-ant-api03-" + base62(93) + "AA", "ANTHROPIC_API_KEY"],
      ["ghp_" + base62(36), "GITHUB_TOKEN"],
      [lowercaseGithub, "GITHUB_TOKEN"],
      [lowercaseGoogle, "GOOGLE_API_KEY"],
      ["npm_" + lowercaseBody, "NPM_TOKEN"],
      ["hf_" + "aB".repeat(17), "HF_TOKEN"],
      ["gho_" + base62(36), "GITHUB_TOKEN"],
      ["ghs_" + base62(36), "GITHUB_TOKEN"],
      ["github_pat_" + base62(22) + "_" + base62(59), "GITHUB_TOKEN"],
      [aiza, "GOOGLE_API_KEY"],
      ["xoxb-123456789012-123456789012-" + base62(24), "SLACK_TOKEN"],
      ["xoxp-123456789012-123456789012-123456789012-" + base62(32), "SLACK_TOKEN"],
      ["AKIA1234ABCDE5678XYZ", "AWS_ACCESS_KEY_ID"],
      ["eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjF9." + base62(43), "JWT"],
      [base62(48), "SECRET"],
    ] as const) {
      expect(detectPastedSecret(value)).toEqual({ name, value });
    }
    expect(detectPastedSecret("Authorization: Bearer custom.abc123")).toEqual({
      name: "BEARER_TOKEN",
      value: "custom.abc123",
    });
  });

  it("only extracts documented shapes inside code and prose", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nabcDEF123456\n-----END RSA PRIVATE KEY-----";
    const other = "export DB_PASS='strong!123'\n" + base62(48) + "\nafter";
    const pasted = pastedSecretsInEdit("", "before\n" + pem + "\n" + other);
    expect(pasted?.text).toBe("before\n" + other);
    expect(pasted?.secrets).toMatchObject([{ name: "PRIVATE_KEY", value: pem }]);
  });

  it("extracts encrypted and indented PEM keys and retains the original paste", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nabcDEF123456\n-----END RSA PRIVATE KEY-----";
    const encrypted = pem.replace(
      "abcDEF",
      "Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,0123456789ABCDEF\n\nabcDEF",
    );
    const indented = pem.replace(/^/gm, "    ");
    expect(detectPastedSecrets(`before\n${encrypted}\n${indented}\nafter`)).toEqual({
      text: "before\nafter",
      secrets: [
        { name: "PRIVATE_KEY", value: encrypted, text: encrypted },
        { name: "PRIVATE_KEY", value: pem, text: indented },
      ],
    });
  });

  it("extracts only private assignments in an env block", () => {
    const aws = base62(16) + "/" + base62(23);
    expect(detectPastedSecret("AWS_SECRET_ACCESS_KEY=" + aws)?.value).toBe(aws);
    const github = "ghp_" + base62(36);
    const block =
      "# config\nAPI_HOST=example.com\n\nexport DB_PASSWORD='hunter2hunter2'\nGITHUB_TOKEN=" +
      github +
      "\nPORT=3000";
    expect(detectPastedSecrets(block)).toMatchObject({
      text: "# config\nAPI_HOST=example.com\n\nPORT=3000",
      secrets: [
        { name: "DB_PASSWORD", value: "hunter2hunter2" },
        { name: "GITHUB_TOKEN", value: github },
      ],
    });
    for (const name of [
      "TOKEN",
      "SECRET",
      "KEY",
      "PASSWORD",
      "PASS",
      "PASSWD",
      "CREDENTIAL",
      "CREDENTIALS",
      "APIKEY",
      "API_KEY",
      "PRIVATE_KEY",
      "STRIPE_SECRET_KEY",
      "AWS_SECRET_ACCESS_KEY",
    ]) {
      expect(detectPastedSecret(name + "=custom-value")?.value).toBe("custom-value");
    }
  });

  it("keeps unclassified lines in place when the local model identifies individual assignments", async () => {
    const text =
      "# local\r\nSERVICE=custom!123\r\nPORT=3000\r\nREGION=us-east-1\r\nVITE_KEY=public!123\r\nOTHER='private!456'";
    const checked: string[] = [];
    const result = await classifiedPaste(text, async (line) => {
      checked.push(line);
      return {
        _tag: "Success",
        value: { status: "classified", secret: !line.startsWith("REGION=") },
      };
    });
    expect(checked).toEqual(["SERVICE=custom!123", "REGION=us-east-1", "OTHER='private!456'"]);
    expect(result).toEqual({
      text: "# local\r\nPORT=3000\r\nREGION=us-east-1\r\nVITE_KEY=public!123\r\n",
      secrets: [
        { name: "SERVICE", value: "custom!123", text: "SERVICE=custom!123" },
        { name: "OTHER", value: "private!456", text: "OTHER='private!456'" },
      ],
    });
  });

  it("leaves ordinary assignments, code and malformed key shapes in the draft", () => {
    for (const text of [
      "password = get_password()",
      "token = response.json()",
      "api_key = config.api_key",
      "secret_key = settings.SECRET_KEY",
      "API_VERSION=2024-06-01",
      "API_HOST=example.com",
      "SORT_KEY=created_at_desc",
      "TOKEN_EXPIRY=3600seconds",
      "KEY_PREFIX=myapp_cache",
      "sk-learn-is-a-package-name",
      "sk-something_like_this_function",
      "def f():\n    token = request.headers\n    return token",
      "def f():\n    TOKEN = custom_value\n    return TOKEN",
      "token=hunter2hunter2",
      "other = x\nTOKEN=custom_value",
      "MYTOKEN=hunter2hunter2",
      "API=custom-value",
      "PASSWORD=get_password()",
      "TOKEN=response.json()",
      "KEY=config.api_key",
      "PASSWORD=settings.SECRET_KEY",
      "PASSWORD=config[0]",
      "TOKEN=3600seconds",
      "SECRET=2024-06-01",
      "TOKEN=example.com",
      "TOKEN_URL=custom-value",
      "TOKEN_ID=custom-value",
      "GITHUB_TOKEN_NAME=custom-value",
      "Authorization: Bearer get_token()",
      "eyJabc.def.ghi",
      "sk-" + base62(47),
      "sk-ant-" + base62(48),
      "ghp_" + base62(37),
      "github_pat_" + base62(48),
      "AIza" + base62(34),
      "xoxb-" + base62(48),
    ]) {
      expect(detectPastedSecrets(text), text).toBeNull();
    }
  });

  it("gates local classification on snippets and private assignments", () => {
    for (const text of ["custom!123", "SERVICE=custom!123\nPORT=3000"])
      expect(isSuspiciousPaste(text)).toBe(true);
    for (const text of [
      "normal sentence",
      "ordinary",
      "VITE_KEY=custom!123",
      "a1".repeat(2100),
      "https://example.com/ab012345",
      hex(40),
    ])
      expect(isSuspiciousPaste(text)).toBe(false);
  });

  it("leaves prose, hashes, ids, links, code and unknown shapes alone", () => {
    for (const text of [
      "a7f3c9e1b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2",
      "3f2b8c1e-9d4a-4b7e-8f6c-2a1d0e9b7c5f",
      "https://openrouter.ai/keys",
      "Here is my key: sk-or-v1-" + hex(64),
      `sk-or-v1-${hex(64)} sk-or-v1-${hex(64)}`,
      "const key = process.env.OPENROUTER_API_KEY;",
      "sk-proj-this-is-the-name-of-a-very-long-project-slug",
      "sk-proj-My-Project-2024-backend-service-deployment-config",
      `sk-ant-api03-${"My-Readable-Project-Name-2024-".repeat(4).slice(0, 93)}AA`,
      "sk_test_RunIntegrationSuiteV2Final",
      "hf_DownloadPretrainedWeightsV2Local12",
      `ghp_${"a".repeat(36)}`,
      `API_KEY=${hex(40)}`,
      "a-mostly-ordinary-file-name-2026.md",
      "https://example.org/" + base62(48),
      "/Users/test/" + base62(48),
      "C:\\work\\" + base62(48),
      "SECRET=short",
      "KEY=changeme",
      "indistinguishablyordinaryletters",
    ]) {
      expect(detectPastedSecret(text), text).toBeNull();
    }
  });
});

describe("pastedSecretsInEdit", () => {
  const key = `ghp_${"aB3dEF5gH7jK9mN1pQ2rS4tU6vW8xY0zA".repeat(2).slice(0, 36)}`;

  it("finds a key one edit inserted mid-message, with its range in the new text", () => {
    const next = `Use ${key} now`;
    expect(pastedSecretsInEdit("Use  now", next)).toMatchObject({
      start: 4,
      end: 4 + key.length,
      text: "",
      secrets: [{ name: "GITHUB_TOKEN", value: key }],
    });
  });

  it("finds a key pasted over a selection or next to a word sharing its first letter", () => {
    expect(pastedSecretsInEdit(`x ${"s".repeat(32)} y`, `x ${key} y`)?.start).toBe(2);
    // The shared "g" makes the insert ambiguous; the whole key is still found and "git" kept.
    expect(pastedSecretsInEdit("Use git", `Use ${key}\ngit`)).toMatchObject({
      start: 4,
      text: "git",
      secrets: [{ value: key }],
    });
  });

  it("ignores typing, deletions and pastes without a recognized key", () => {
    expect(pastedSecretsInEdit(key.slice(0, -1), key)).toBeNull();
    expect(pastedSecretsInEdit(`${key} more`, key)).toBeNull();
    expect(pastedSecretsInEdit("", "a pasted sentence that is long but plain")).toBeNull();
  });
});

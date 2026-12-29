/**
 * The credential forms the app knows. The composer checks a paste against them, and the server
 * checks each agent tool call. Add a form here only, so both checks keep one list.
 */
export interface CredentialForm {
  /** What a refusal calls it. */
  readonly kind: string;
  /** The variable name the composer proposes for a pasted value. */
  readonly name: string;
  /** Regular expression source of the documented prefix. It holds no capture group. */
  readonly prefix: string;
  /** Source of the part after the prefix. Its one group, if any, holds the random part. */
  readonly rest: string;
  /** Fixed formats give stronger evidence than variable-length tokens. */
  readonly body: "fixed" | "strict" | null;
  /**
   * Whether an agent tool call that holds this text is refused. `false` marks a form that is often
   * public or already expired. A function replaces the test for random text.
   */
  readonly refused?: false | ((body: string) => boolean);
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const CHECKSUM_CHARS = 6;

function crc32(text: string) {
  let crc = 0xffffffff;
  for (let index = 0; index < text.length; index += 1) {
    crc ^= text.charCodeAt(index);
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** The six characters that end a GitHub token: the CRC32 of the random part in base 62. */
export function githubTokenChecksum(random: string): string {
  let rest = crc32(random);
  let checksum = "";
  while (checksum.length < CHECKSUM_CHARS) {
    checksum = BASE62[rest % 62]! + checksum;
    rest = Math.floor(rest / 62);
  }
  return checksum;
}

const hasChecksum = (body: string) =>
  githubTokenChecksum(body.slice(0, -CHECKSUM_CHARS)) === body.slice(-CHECKSUM_CHARS);

// Nobody outside GitHub and npm has proof of the checksum for these, so random text is enough too.
// The samples in the GitHub documentation are hexadecimal, which random base 62 never is.
const hasChecksumOrLooksLive = (body: string) =>
  hasChecksum(body) || (!/^[0-9a-f]+$/i.test(body) && looksLive(body, "fixed"));

export const CREDENTIAL_FORMS: ReadonlyArray<CredentialForm> = [
  {
    kind: "OpenRouter key",
    name: "OPENROUTER_API_KEY",
    prefix: "sk-or-v1-",
    rest: "[0-9a-f]{64}",
    body: null,
  },
  {
    kind: "Anthropic key",
    name: "ANTHROPIC_API_KEY",
    prefix: "sk-ant-(?:api03|admin01)-",
    rest: "([A-Za-z0-9_-]{93})AA",
    body: "fixed",
  },
  {
    kind: "Claude login token",
    name: "CLAUDE_CODE_OAUTH_TOKEN",
    prefix: "sk-ant-oat01-",
    rest: "[A-Za-z0-9_-]{80,120}",
    body: "strict",
  },
  {
    kind: "OpenAI key",
    name: "OPENAI_API_KEY",
    prefix: "sk-(?:proj|svcacct|admin)-",
    rest: "(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})",
    body: "fixed",
  },
  {
    kind: "OpenAI key",
    name: "OPENAI_API_KEY",
    prefix: "sk-",
    rest: "[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}",
    body: "fixed",
  },
  {
    kind: "GitHub token",
    name: "GITHUB_TOKEN",
    prefix: "ghp_",
    rest: "[A-Za-z0-9]{36}",
    body: "fixed",
    refused: hasChecksum,
  },
  {
    kind: "GitHub token",
    name: "GITHUB_TOKEN",
    prefix: "gh[ousr]_",
    rest: "[A-Za-z0-9]{36}",
    body: "fixed",
    refused: hasChecksumOrLooksLive,
  },
  {
    kind: "GitHub token",
    name: "GITHUB_TOKEN",
    prefix: "ghr_",
    rest: "[A-Za-z0-9]{76}",
    body: "fixed",
  },
  // The installation token since 2026: the app id, then a JWT. Its signature is the random part.
  {
    kind: "GitHub token",
    name: "GITHUB_TOKEN",
    prefix: "ghs_",
    rest: "[0-9]{1,12}_eyJ[\\w-]{5,1000}\\.eyJ[\\w-]{5,1000}\\.([\\w-]{40,1000})",
    body: "fixed",
  },
  {
    kind: "GitHub token",
    name: "GITHUB_TOKEN",
    prefix: "github_pat_",
    rest: "[A-Za-z0-9]{22}_[A-Za-z0-9]{59}",
    body: "fixed",
  },
  // Google tells web apps to publish this form, for example in a Firebase configuration.
  {
    kind: "Google key",
    name: "GOOGLE_API_KEY",
    prefix: "AIza",
    rest: "[0-9A-Za-z_-]{35}",
    body: "fixed",
    refused: false,
  },
  {
    kind: "Groq key",
    name: "GROQ_API_KEY",
    prefix: "gsk_",
    rest: "[A-Za-z0-9]{52}",
    body: "fixed",
  },
  {
    kind: "xAI key",
    name: "XAI_API_KEY",
    prefix: "xai-",
    rest: "[A-Za-z0-9]{80}",
    body: "fixed",
  },
  {
    kind: "Hugging Face token",
    name: "HF_TOKEN",
    prefix: "hf_",
    rest: "[A-Za-z]{34}",
    body: "fixed",
  },
  {
    kind: "Perplexity key",
    name: "PERPLEXITY_API_KEY",
    prefix: "pplx-",
    rest: "[A-Za-z0-9]{48}",
    body: "fixed",
  },
  {
    kind: "Replicate token",
    name: "REPLICATE_API_TOKEN",
    prefix: "r8_",
    rest: "[A-Za-z0-9]{37}",
    body: "fixed",
  },
  {
    kind: "Stripe key",
    name: "STRIPE_SECRET_KEY",
    prefix: "(?:sk|rk)_live_",
    rest: "[A-Za-z0-9]{24,247}",
    body: "strict",
  },
  // A test key moves no money, and the Stripe documentation prints some of them.
  {
    kind: "Stripe test key",
    name: "STRIPE_SECRET_KEY",
    prefix: "(?:sk|rk)_test_",
    rest: "[A-Za-z0-9]{24,247}",
    body: "strict",
    refused: false,
  },
  {
    kind: "npm token",
    name: "NPM_TOKEN",
    prefix: "npm_",
    rest: "[A-Za-z0-9]{36}",
    body: "fixed",
    refused: hasChecksumOrLooksLive,
  },
  {
    kind: "Linear key",
    name: "LINEAR_API_KEY",
    prefix: "lin_api_",
    rest: "[A-Za-z0-9]{40}",
    body: "fixed",
  },
  {
    kind: "SendGrid key",
    name: "SENDGRID_API_KEY",
    prefix: "SG\\.",
    rest: "[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}",
    body: "fixed",
  },
  {
    kind: "Slack token",
    name: "SLACK_TOKEN",
    prefix: "xox[bp]-",
    rest: "\\d{6,}-\\d{6,}(?:-\\d{6,})?-([A-Za-z0-9]{24,64})",
    body: null,
  },
  {
    kind: "AWS access key",
    name: "AWS_ACCESS_KEY_ID",
    prefix: "(?<![A-Z0-9])A(?:KIA|SIA)",
    rest: "[A-Z0-9]{16}",
    body: null,
  },
  // Agents quote expired and public tokens of this form when they debug a login.
  {
    kind: "JWT",
    name: "JWT",
    prefix: "eyJ",
    rest: "[\\w-]{5,}\\.eyJ[\\w-]{5,}\\.[\\w-]{16,}",
    body: null,
    refused: false,
  },
];

/** The secret half of an AWS access key has no prefix, so only its name tells what it is. */
export const AWS_SECRET_KEY_VALUE = "[A-Za-z0-9/+]{40}";

/** Only running text can hold this form. The composer has its own rule for it. */
const AWS_SECRET_KEY_FORM: CredentialForm = {
  kind: "AWS secret access key",
  name: "AWS_SECRET_ACCESS_KEY",
  prefix: "(?:[Ss]ecret[ _]?[Aa]ccess[ _]?[Kk]ey|SECRET_ACCESS_KEY)",
  rest: `["'\\\\\\s:=|]{1,12}(${AWS_SECRET_KEY_VALUE})(?![/+=])`,
  body: "strict",
  // A path or a commit id can follow the name too, so the value must mix all kinds of characters.
  refused: (body) => looksRandom(body, "strict") && looksLive(body, null),
};

const mixesCharacters = (body: string) =>
  !/(?:[A-Z]?[a-z]{3,}-){3}/.test(body) &&
  [/[a-z]/, /[A-Z]/, /\d/].filter((pattern) => pattern.test(body)).length >= 2;

export function looksRandom(body: string, format: "fixed" | "strict"): boolean {
  if (format === "fixed" && body.length >= 30) return mixesCharacters(body);
  return /[a-z]/.test(body) && /[A-Z]{2}/.test(body) && /\d/.test(body);
}

const SAMPLE_WORD = /example|sample|placeholder|redacted|dummy|changeme|fake|test|your|xxxx/i;
/** A name in code, such as `loadTheFirstModel`, for the forms that hold letters only. */
const IDENTIFIER = /^[a-z]*(?:[A-Z][a-z]{2,})+$/;

/** Whether most characters sit beside the one `lag` places before them in the alphabet. */
function walks(body: string, lag: number) {
  let steps = 0;
  for (let index = lag; index < body.length; index += 1) {
    if (Math.abs(body.charCodeAt(index) - body.charCodeAt(index - lag)) <= 1) steps += 1;
  }
  return steps * 2 > body.length - lag;
}

function repeats(body: string) {
  const windows = body.length - 2;
  const distinct = new Set(Array.from({ length: windows }, (_, at) => body.slice(at, at + 3)));
  return distinct.size < windows * 0.75;
}

/**
 * Random text of a known form that is not a made-up value. A made-up value names itself, walks the
 * alphabet (`abc123`, `a1b2c3`) or repeats.
 */
const looksLive = (body: string, format: CredentialForm["body"]) =>
  (format === null || mixesCharacters(body)) &&
  !SAMPLE_WORD.test(body) &&
  !IDENTIFIER.test(body) &&
  !walks(body, 1) &&
  !walks(body, 2) &&
  !repeats(body);

const REFUSED_FORMS = [...CREDENTIAL_FORMS, AWS_SECRET_KEY_FORM].flatMap(
  ({ kind, prefix, rest, body, refused }) =>
    refused === false
      ? []
      : [
          {
            kind,
            prefix,
            pattern: new RegExp(`(${prefix})${rest}(?![A-Za-z0-9])`, "y"),
            isLive: refused ?? ((random: string) => looksLive(random, body)),
          },
        ],
);

const ANY_PREFIX = new RegExp(REFUSED_FORMS.map(({ prefix }) => prefix).join("|"), "g");

const ANSI_CSI_BEFORE = "(?<=\\x1b\\[[0-9;?]{0,20}[A-Za-z]|\\\\u001b\\[[0-9;?]{0,20}[A-Za-z])";
const TOKEN_START = `(?:(?<![A-Za-z0-9])|(?<=\\\\[nrt])|${ANSI_CSI_BEFORE})`;
const AWS_PREFIX_START = `(?:(?<![A-Z])|${ANSI_CSI_BEFORE})`;

/**
 * Loose pattern for error text shown to a person, where a line limit can cut a token short.
 * Strict checks in `findCredentialKinds` require complete tokens so prose and samples pass.
 */
const LOOSE_CREDENTIAL_PATTERN = new RegExp(
  [
    "(?:github_pat_|gh[pour]_)[\\w-]+(?:\\.[\\w-]+)*",
    `(?:(?<![a-z])|(?<=\\\\[nrt])|${ANSI_CSI_BEFORE})ghs_[\\w-]+(?:\\.[\\w-]+)*`,
    "ghs_(?=[a-z_-]{0,20}[A-Z0-9])[\\w-]+(?:\\.[\\w-]+)*",
    `${AWS_PREFIX_START}AKIA[A-Z0-9]{1,32}(?![A-Za-z0-9])`,
    `${AWS_PREFIX_START}ASIA(?:[A-Z0-9]{4,32}|[A-Z0-9]{0,2}[0-9][A-Z0-9]{0,2})(?![A-Za-z0-9])`,
    `${TOKEN_START}sk-[A-Za-z0-9][A-Za-z0-9_-]{7,}(?![A-Za-z0-9_-])`,
    `${TOKEN_START}xox[a-zA-Z]-[A-Za-z0-9-]+(?![A-Za-z0-9-])`,
  ].join("|"),
  "g",
);

const AWS_SECRET_CHAR = "(?:[A-Za-z0-9/+=]|\\\\/)";
const AWS_SECRET_ASSIGNMENT_PATTERN = new RegExp(
  `((?:[Ss]ecret[ _]?[Aa]ccess[ _]?[Kk]ey|SECRET_ACCESS_KEY)(?:(?:\\\\?["'])?[ \\t]{0,8}[:=][ \\t]{0,8}(?:\\\\?["'])?|[ \\t]{1,8}(?:\\\\?["'])?(?=${AWS_SECRET_CHAR}{8})(?=${AWS_SECRET_CHAR}{0,20}(?:[A-Z0-9/+]|\\\\/))))${AWS_SECRET_CHAR}+(?![A-Za-z0-9/+=])`,
  "g",
);

/** Hides known prefixed credentials and AWS secret keys, including cut tokens, in error text. */
export function redactCredentialTokens(text: string, replacement = "[redacted]"): string {
  return text
    .replace(AWS_SECRET_ASSIGNMENT_PATTERN, (_match, prefix: string) => `${prefix}${replacement}`)
    .replace(LOOSE_CREDENTIAL_PATTERN, replacement);
}

/**
 * The kinds of live credential in `text`, never the values. It walks the text once and tries the
 * bounded forms only where a known prefix starts. It leaves a sample alone, because agents write
 * about tokens each day.
 */
export function findCredentialKinds(text: string): ReadonlyArray<string> {
  const kinds = new Set<string>();
  for (const { index } of text.matchAll(ANY_PREFIX)) {
    for (const { kind, pattern, isLive } of REFUSED_FORMS) {
      if (kinds.has(kind)) continue;
      pattern.lastIndex = index;
      const match = pattern.exec(text);
      if (match !== null && isLive(match[2] ?? match[0].slice(match[1]!.length))) kinds.add(kind);
    }
  }
  return [...kinds];
}

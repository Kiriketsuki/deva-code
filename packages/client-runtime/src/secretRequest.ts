import { errorDisplayMessage } from "./errors/translatable.ts";
import {
  SecretReference,
  secretRequestPageUrl,
  type OrchestrationV2TurnItem,
  type SecretClassifyPastedResult,
  type SecretProviderId,
  type SecretRequestAnswerInput,
  type ServerSettings,
} from "@deva/contracts";
import { builtInSecretProviderDefinitions } from "@deva/secret-provider-definitions/registry";
import {
  formatComposerContextHref,
  markdownLinkExclusionRanges,
  toComposerContextId,
} from "@deva/shared/composerContextReferences";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mSource, msg, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

export type SecretRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "secret_request" }
>;

export const secretRequestPrivacyLabel = (
  item: Pick<SecretRequestItem, "delivery">,
  resolve: M = mSource,
) =>
  item.delivery === "file"
    ? resolve(msg("Agent access for 24h"))
    : resolve(msg("Hidden from agent"));

/** A `file` request lets the agent's commands read the value, so its card must not promise more. */
export const secretRequestPrivacyNote = (
  item: Pick<SecretRequestItem, "delivery" | "fields">,
  resolve: M = mSource,
) =>
  item.delivery !== "file"
    ? resolve(msg("Stored securely, never shown to the agent"))
    : item.fields === undefined
      ? resolve(
          msg("Kept out of chat, in a private file this agent's commands can read for 24 hours"),
        )
      : resolve(
          msg("Kept out of chat, in private files this agent's commands can read for 24 hours"),
        );
const SECRET_REQUEST_DEFAULT_PLACEHOLDER = msg("Paste the secret");

export interface SecretRequestInput {
  /** Key in the card's values: the field name, or "" for a request without fields. */
  readonly key: string;
  readonly label: string;
  readonly placeholder: string;
  /** Masked, with a toggle to show it. */
  readonly secret: boolean;
  /** May be left empty. */
  readonly optional: boolean;
}

export function secretRequestInputs(
  item: Pick<SecretRequestItem, "label" | "placeholder" | "fields">,
  resolve: M = mSource,
): ReadonlyArray<SecretRequestInput> {
  if (item.fields === undefined) {
    return [
      {
        key: "",
        label: item.label,
        placeholder: item.placeholder ?? resolve(SECRET_REQUEST_DEFAULT_PLACEHOLDER),
        secret: true,
        optional: false,
      },
    ];
  }
  return item.fields.map((field) => {
    const optional = field.optional === true;
    return {
      key: field.name,
      label: optional ? resolve(msg`${{ label: field.label }} (optional)`) : field.label,
      placeholder: field.placeholder ?? "",
      secret: field.secret !== false,
      optional,
    };
  });
}

// Backticks, <angle brackets> and markdown link targets (balanced parentheses allowed) keep their
// exact text; a bare link drops trailing sentence punctuation.
const REASON_LINK =
  /`(https?:\/\/[^`\s]+)`|<(https?:\/\/[^>\s]+)>|\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/(?:[^\s<>"'`[\]]|\[[^\s<>"'`[\]]*\])+)/giu;
/** Drops trailing sentence punctuation; a `)` stays when the link opened a matching `(`. */
function trimPunctuation(link: string): string {
  let end = link.length;
  let extraClosers = 0;
  for (const char of link) {
    if (char === "(") extraClosers -= 1;
    if (char === ")") extraClosers += 1;
  }
  while (end > 0 && ".,;:!?)".includes(link[end - 1]!)) {
    if (link[end - 1] === ")") {
      if (extraClosers <= 0) break;
      extraClosers -= 1;
    }
    end -= 1;
  }
  return link.slice(0, end);
}

/** Drops a closing `*` or `_` run only when the same run opened emphasis before the link and is still open. */
function trimEmphasis(link: string, before: string) {
  const run = /(\*{1,3}|_{1,3})$/u.exec(link)?.[1];
  if (run === undefined) return link;
  const escaped = run.replaceAll("*", "\\*");
  // Nested emphasis (`**_url_**`) opens one run right after another.
  const opener = [...before.matchAll(new RegExp(`(?:^|[\\s(*_])${escaped}(?=\\S|$)`, "gu"))].at(-1);
  if (opener === undefined) return link;
  const closed = new RegExp(`\\S${escaped}(?:[\\s.,;:!?)]|$)`, "u").test(
    before.slice(opener.index + opener[0].length),
  );
  return closed ? link : trimPunctuation(link.slice(0, -run.length));
}

function reasonLinks(reason: string) {
  return Array.from(reason.matchAll(REASON_LINK), (match) => {
    const [, ticked, angled, target, bare] = match;
    const start = match.index;
    let link = ticked ?? angled ?? target ?? "";
    if (bare !== undefined) {
      const before = reason.slice(0, start);
      link = trimPunctuation(bare);
      for (
        let next = trimEmphasis(link, before);
        next !== link;
        next = trimEmphasis(link, before)
      ) {
        link = next;
      }
    }
    const end = start + (bare === undefined ? match[0].length : link.length);
    return { start, end, href: secretRequestPageUrl(link)?.href ?? link, target };
  });
}

function requestLink(url: string | undefined, links: ReturnType<typeof reasonLinks>) {
  const first = links[0]?.href;
  const raw = url ?? (links.every((link) => link.href === first) ? first : undefined);
  const page = raw === undefined ? null : secretRequestPageUrl(raw);
  return page === null ? null : { href: page.href, host: page.host };
}

export function secretRequestLink(item: Pick<SecretRequestItem, "url" | "reason">) {
  return requestLink(item.url, item.url === undefined ? reasonLinks(item.reason) : []);
}

/** Match normalized destinations, but split at the original spelling in the reason. */
export function secretRequestReasonParts(item: Pick<SecretRequestItem, "url" | "reason">) {
  const reason = item.reason.trim();
  const links = reasonLinks(reason);
  const link = requestLink(item.url, links);
  if (link === null) return { before: reason, link, after: "" };
  const span = links.find(({ href, end }) => href === link.href && !reason.startsWith("](", end));
  if (span === undefined) return { before: reason === "" ? "" : reason + " ", link, after: "" };
  const after = reason.slice(span.end);
  const before = reason.slice(0, span.start);
  if (span.target !== undefined) {
    const open = before.lastIndexOf("[");
    if (open !== -1) {
      const label = before.slice(open + 1);
      const prefix = before.slice(0, open);
      return label &&
        label.toLowerCase() !== link.host &&
        secretRequestPageUrl(label)?.href !== link.href
        ? { before: prefix + label + " (", link, after: ")" + after }
        : { before: prefix, link, after };
    }
  }
  return { before, link, after };
}

export type SecretRequestDisplay =
  | { readonly kind: "pending" }
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | {
      readonly kind: "answered";
      readonly outcome: "saved" | "declined" | "ended";
      readonly label: string;
    };

const PENDING_DISPLAY: SecretRequestDisplay = { kind: "pending" };

/**
 * `visibility` is the projected row's: a request inherited from another
 * thread (a fork) can only be answered where it was asked.
 */
export function secretRequestDisplay(
  item: Pick<SecretRequestItem, "secretStatus">,
  visibility: "local" | "inherited" | "synthetic",
  resolve: M = mSource,
): SecretRequestDisplay {
  switch (item.secretStatus) {
    case "pending":
      return visibility === "local"
        ? PENDING_DISPLAY
        : {
            kind: "pending-elsewhere",
            label: resolve(msg("Waiting for an answer in the original thread")),
          };
    case "saved":
      return {
        kind: "answered",
        outcome: "saved",
        label: resolve(msg("Saved securely and kept private")),
      };
    case "declined":
      return { kind: "answered", outcome: "declined", label: resolve(msg("Declined")) };
    case "cancelled":
      return { kind: "answered", outcome: "ended", label: resolve(msg("Request ended")) };
  }
}

/** A configured secret provider a pending card can read its answer from. */
export interface SecretRequestSource {
  readonly id: SecretProviderId;
  readonly label: string;
  readonly isReference: (reference: string) => boolean;
  readonly referencePlaceholder: string;
  readonly invalidReferenceMessage: string;
}

// Secret provider packages author this text in English; the same English, translatable here.
const INVALID_REFERENCE_MESSAGES: ReadonlyMap<string, string | Msg> = new Map([
  [
    "Use a 1Password reference like op://vault/item/field.",
    msg`Use a 1Password reference like ${{ example: "op://vault/item/field" }}.`,
  ],
]);

/** A secret provider's `invalidReferenceMessage` in the UI language when it is a known one. */
export function invalidSecretReferenceText(message: string, resolve: M = mSource): string {
  const translated = INVALID_REFERENCE_MESSAGES.get(message);
  return translated === undefined ? message : resolve(translated);
}
const decodeConfigByKind = new Map(
  builtInSecretProviderDefinitions.definitions.map((definition) => [
    definition.kind,
    Schema.decodeUnknownOption(definition.configSchema),
  ]),
);

/** Providers this build cannot read are left out. */
export function configuredSecretSources(
  providers: ServerSettings["secretProviders"],
  resolve: M = mSource,
): ReadonlyArray<SecretRequestSource> {
  return (Object.keys(providers) as Array<SecretProviderId>).flatMap((id) => {
    const provider = providers[id];
    const definition =
      provider === undefined ? undefined : builtInSecretProviderDefinitions.find(provider.kind);
    if (
      provider === undefined ||
      definition === undefined ||
      decodeConfigByKind.get(definition.kind)?.(provider.config)._tag !== "Some"
    ) {
      return [];
    }
    return [
      {
        id,
        label: provider.label,
        isReference: definition.isReference,
        referencePlaceholder: definition.referencePlaceholder,
        invalidReferenceMessage: invalidSecretReferenceText(
          definition.invalidReferenceMessage,
          resolve,
        ),
      },
    ];
  });
}

const decodeSecretReference = Schema.decodeUnknownOption(SecretReference);

/** The reference `text` names, or undefined when it is not `source`'s syntax. */
export function secretRequestReference(
  source: SecretRequestSource,
  text: string,
): SecretReference | undefined {
  const decoded = decodeSecretReference({ provider: source.id, reference: text.trim() });
  return Option.isSome(decoded) && source.isReference(decoded.value.reference)
    ? decoded.value
    : undefined;
}

/** A card value by input key. Own keys only: a field may be named `constructor`. */
export const secretRequestValue = (values: Readonly<Record<string, string>>, key: string) =>
  Object.hasOwn(values, key) ? (values[key] ?? "") : "";

export type SecretRequestReply =
  /** Keyed by `SecretRequestInput.key`. */
  | { readonly type: "save"; readonly values: Readonly<Record<string, string>> }
  /** Single-value cards only: the server reads it through `source`. */
  | { readonly type: "reference"; readonly source: SecretRequestSource; readonly reference: string }
  | { readonly type: "decline" };

/** Null until every required input (and at least one) has a value, or while a reference is not `source`'s syntax. */
export function secretRequestAnswerInput(
  item: Pick<SecretRequestItem, "id" | "threadId" | "label" | "placeholder" | "fields">,
  answer: SecretRequestReply,
): SecretRequestAnswerInput | null {
  const base = { threadId: item.threadId, turnItemId: item.id };
  if (answer.type === "decline") return { ...base, answer: { type: "decline" } };
  if (answer.type === "reference") {
    const reference =
      item.fields === undefined
        ? secretRequestReference(answer.source, answer.reference)
        : undefined;
    return reference === undefined ? null : { ...base, answer: { type: "reference", reference } };
  }
  const entries: Array<readonly [string, string]> = [];
  for (const input of secretRequestInputs(item)) {
    const value = secretRequestValue(answer.values, input.key).trim();
    if (value.length > 0) entries.push([input.key, value]);
    else if (!input.optional) return null;
  }
  if (entries.length === 0) return null;
  if (item.fields === undefined) {
    return { ...base, answer: { type: "save", secret: entries[0]?.[1] ?? "" } };
  }

  return { ...base, answer: { type: "save", values: Object.fromEntries(entries) } };
}

const USER_FACING_FAILURE_TAGS = new Set(["SecretRequestError", "EnvironmentAuthorizationError"]);

/**
 * Only known server errors pass their message through: anything else (transport or encoding
 * failures) gets the generic copy, so the typed value can never surface in the UI.
 */
export function secretRequestFailureMessage(failure: unknown, resolve: M = mSource): string {
  if (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    typeof failure._tag === "string" &&
    USER_FACING_FAILURE_TAGS.has(failure._tag) &&
    "message" in failure &&
    typeof failure.message === "string" &&
    failure.message.trim().length > 0
  ) {
    return errorDisplayMessage(failure, resolve) ?? failure.message;
  }
  return resolve(msg("Could not answer the request. Try again."));
}

interface PastedKeyShape {
  readonly name: string;
  /** Group 1 is the documented prefix; group 2, if any, is the random part. */
  readonly pattern: RegExp;
  /** Fixed formats give stronger evidence than variable-length tokens. */
  readonly body: "fixed" | "strict" | null;
}

const PASTED_KEY_SHAPES: ReadonlyArray<PastedKeyShape> = [
  { name: "OPENROUTER_API_KEY", pattern: /^(sk-or-v1-)[0-9a-f]{64}$/, body: null },
  {
    name: "ANTHROPIC_API_KEY",
    pattern: /^(sk-ant-(?:api03|admin01)-)([A-Za-z0-9_-]{93})AA$/,
    body: "fixed",
  },
  {
    name: "CLAUDE_CODE_OAUTH_TOKEN",
    pattern: /^(sk-ant-oat01-)[A-Za-z0-9_-]{80,120}$/,
    body: "strict",
  },
  {
    name: "OPENAI_API_KEY",
    pattern:
      /^(sk-(?:proj|svcacct|admin)-)(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})$/,
    body: "fixed",
  },
  {
    name: "OPENAI_API_KEY",
    pattern: /^(sk-)[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}$/,
    body: "fixed",
  },
  { name: "GITHUB_TOKEN", pattern: /^(gh[pousr]_)[A-Za-z0-9]{36}$/, body: "fixed" },
  {
    name: "GITHUB_TOKEN",
    pattern: /^(github_pat_)[A-Za-z0-9]{22}_[A-Za-z0-9]{59}$/,
    body: "fixed",
  },
  { name: "GOOGLE_API_KEY", pattern: /^(AIza)[0-9A-Za-z_-]{35}$/, body: "fixed" },
  { name: "GROQ_API_KEY", pattern: /^(gsk_)[A-Za-z0-9]{52}$/, body: "fixed" },
  { name: "XAI_API_KEY", pattern: /^(xai-)[A-Za-z0-9]{80}$/, body: "fixed" },
  { name: "HF_TOKEN", pattern: /^(hf_)[A-Za-z]{34}$/, body: "fixed" },
  { name: "PERPLEXITY_API_KEY", pattern: /^(pplx-)[A-Za-z0-9]{48}$/, body: "fixed" },
  { name: "REPLICATE_API_TOKEN", pattern: /^(r8_)[A-Za-z0-9]{37}$/, body: "fixed" },
  {
    name: "STRIPE_SECRET_KEY",
    pattern: /^((?:sk|rk)_(?:live|test)_)[A-Za-z0-9]{24,247}$/,
    body: "strict",
  },
  { name: "NPM_TOKEN", pattern: /^(npm_)[A-Za-z0-9]{36}$/, body: "fixed" },
  { name: "LINEAR_API_KEY", pattern: /^(lin_api_)[A-Za-z0-9]{40}$/, body: "fixed" },
  {
    name: "SENDGRID_API_KEY",
    pattern: /^(SG\.)[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/,
    body: "fixed",
  },
  {
    name: "SLACK_TOKEN",
    pattern: /^(xox[bp]-)\d{6,}-\d{6,}(?:-\d{6,})?-[A-Za-z0-9]{24,64}$/,
    body: null,
  },
];

// Build tools ship variables with these prefixes to the browser, so a NAME=value line using one
// holds a value its owner already publishes.
const PUBLIC_ENV_PREFIXES = [
  "NEXT_PUBLIC_",
  "NUXT_PUBLIC_",
  "EXPO_PUBLIC_",
  "PUBLIC_",
  "VITE_",
  "REACT_APP_",
  "VUE_APP_",
  "GATSBY_",
  "STORYBOOK_",
];

const PASTED_ASSIGNMENT =
  /^(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]{0,63})[ \t]*=[ \t]*(?:(["'])([^\r\n]+?)\2|([^\s"'#]+))(?:[ \t]*#.*)?$/;

export interface PastedSecret {
  /** The key alone, without a `NAME=` the paste carried. */
  readonly value: string;
  /** The paste's own name, or one guessed from the key's shape. */
  readonly name: string;
}

function looksRandom(body: string, format: "fixed" | "strict") {
  if (format === "fixed" && body.length >= 30) {
    if (/(?:[A-Z]?[a-z]{3,}-){3}/.test(body)) return false;
    return [/[a-z]/, /[A-Z]/, /\d/].filter((pattern) => pattern.test(body)).length >= 2;
  }
  return /[a-z]/.test(body) && /[A-Z]{2}/.test(body) && /\d/.test(body);
}

function matchPastedKey(value: string) {
  for (const shape of PASTED_KEY_SHAPES) {
    const match = shape.pattern.exec(value);
    if (match === null) continue;
    const prefix = match[1] ?? "";
    const body = match[2] ?? value.slice(prefix.length);
    if (shape.body !== null && !looksRandom(body, shape.body)) continue;
    return shape.name;
  }
  if (/^AKIA[A-Z0-9]{16}$/.test(value)) return "AWS_ACCESS_KEY_ID";
  if (/^eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]{16,}$/.test(value)) return "JWT";
  return null;
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

function envLines(text: string, uppercaseOnly = false) {
  const lines = text
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const valid = lines.every((line) => {
    const assignment = PASTED_ASSIGNMENT.exec(line);
    return assignment && (!uppercaseOnly || ENV_NAME.test(assignment[1]!));
  });
  return valid && lines.length > 0 ? lines : null;
}

function privateAssignment(line: string) {
  const match = PASTED_ASSIGNMENT.exec(line);
  if (!match || PUBLIC_ENV_PREFIXES.some((prefix) => match[1]!.toUpperCase().startsWith(prefix)))
    return null;
  const value = match[3] ?? match[4]!;
  return value.length >= 8 && !ordinaryValue(value) ? { name: match[1]!, value } : null;
}

/** Limit local classification to short tokens or assignment blocks. */
export function isSuspiciousPaste(text: string) {
  if (text.length > 4096) return false;
  const token = text.trim();
  if (token.length < 8) return false;
  const assignments = token.includes("=") ? envLines(token) : null;
  if (assignments) return assignments.some(privateAssignment);
  return (
    token.length <= 256 &&
    !ordinaryValue(token) &&
    !/\s/.test(token) &&
    /[a-zA-Z]/.test(token) &&
    /[^a-zA-Z]/.test(token)
  );
}

type Classify = (
  text: string,
  signal: AbortSignal,
) => Promise<
  | { readonly _tag: "Success"; readonly value: SecretClassifyPastedResult }
  | { readonly _tag: "Failure" }
>;

/** A verdict covers one candidate only. Bound the whole paste even if the transport stalls. */
export async function classifiedPaste(text: string, classify: Classify) {
  const controller = new AbortController();
  // oxlint-disable-next-line effecttsgo/global-timers -- This deadline covers client promises outside the Effect runtime.
  const timeout = setTimeout(() => controller.abort(), 3000);
  const aborted = new Promise<null>((resolve) =>
    controller.signal.addEventListener("abort", () => resolve(null), { once: true }),
  );
  const assignments = envLines(text);
  const found = new Map<string, PastedSecret>();
  try {
    for (const line of assignments ?? [text.trim()]) {
      const assignment = assignments ? privateAssignment(line) : null;
      if (assignments && !assignment) continue;
      const answer = await Promise.race([classify(line, controller.signal), aborted]);
      if (answer === null || answer._tag !== "Success" || answer.value.status === "unavailable")
        break;
      if (answer.value.secret) {
        found.set(line, assignment ?? { name: answer.value.name ?? "SECRET", value: line });
      }
    }
  } catch {
    // Transport failures must not expose the submitted value in error reports.
  } finally {
    clearTimeout(timeout);
  }
  if (!found.size) return null;
  return extractSecrets(text, text, (line) => found.get(line.trim()));
}

function ordinaryValue(value: string) {
  return (
    /^(?:[\da-f]{7,64}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.test(value) ||
    /[()[\]]|^\d+(?:\.\d+)?(?:[a-z]+|%)?$|^\d{4}-\d\d-\d\d(?:T.*)?$/i.test(value) ||
    /^(?:[\w-]+\.)+[\w-]+(?::\d+)?$/.test(value) ||
    /[\\/]|^\$|^(?:true|false|null|undefined|changeme|example|placeholder|password)$/i.test(value)
  );
}

function highEntropy(value: string) {
  if (
    value.length < 28 ||
    /(?:[a-z]{3,}-){3}|(?:[A-Z][a-z]{3,}){2}/.test(value) ||
    !/^[\w+.-]+={0,2}$/.test(value) ||
    !/[a-z]/.test(value) ||
    !/[A-Z]/.test(value) ||
    !/\d/.test(value)
  )
    return false;
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy >= 4.3;
}

const PRIVATE_KEY =
  /^-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----\r?\n(?:(?:[\w-]+:[ \t]*[^\r\n]+\r?\n)+\r?\n)?(?:[A-Za-z0-9+/]+={0,2}\r?\n)+-----END \1-----$/;
const SECRET_VARIABLE =
  /(?:^|_)(?:TOKEN|SECRET|KEY|PASSWORD|PASS|PASSWD|CREDENTIALS?|APIKEY)(?:_|$)/;
const QUALIFIER =
  /(?:^|_)(?:VERSION|HOST|URL|EXPIRY|PREFIX|SORT|ID|NAME|PATH|FILE|TYPE|TTL|LENGTH|SIZE)(?:_|$)/;
const KNOWN_PREFIX = /^(?:sk-|gh[pousr]_|github_pat_|AIza|xox[bp]-|AKIA|eyJ)/;

function detectLine(text: string, allowFallback: boolean): PastedSecret | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 4096) return null;
  if (trimmed.startsWith("-----BEGIN ")) {
    const value = trimmed.replace(/^[ \t]+|[ \t]+$/gm, "");
    if (PRIVATE_KEY.test(value)) return { name: "PRIVATE_KEY", value };
  }
  const bearer = /^Authorization:[ \t]*Bearer[ \t]+([A-Za-z0-9._~+/-]{8,}=*)$/i.exec(trimmed);
  if (bearer) return { name: "BEARER_TOKEN", value: bearer[1]! };
  const assignment = PASTED_ASSIGNMENT.exec(trimmed);
  const assigned = assignment?.[1];
  if (assigned && PUBLIC_ENV_PREFIXES.some((prefix) => assigned.toUpperCase().startsWith(prefix)))
    return null;
  const value = assignment?.[3] ?? assignment?.[4] ?? trimmed;
  const name = matchPastedKey(value);
  if (name) return { value, name: assigned ?? name };
  if (!allowFallback || (!assigned && KNOWN_PREFIX.test(value))) return null;
  // AWS secret access keys use a 40-character alphabet that includes slashes.
  if (
    assigned === "AWS_SECRET_ACCESS_KEY" &&
    /^[A-Za-z0-9/+]{40}$/.test(value) &&
    looksRandom(value, "strict") &&
    !/^[0-9a-f]+$/i.test(value)
  ) {
    return { value, name: assigned };
  }
  if (ordinaryValue(value)) return null;
  if (assigned) {
    return ENV_NAME.test(assigned) &&
      SECRET_VARIABLE.test(assigned) &&
      !QUALIFIER.test(assigned) &&
      value.length >= 8
      ? { value, name: assigned }
      : null;
  }
  return highEntropy(value) ? { value, name: "SECRET" } : null;
}

export function detectPastedSecret(text: string) {
  return detectLine(text, true);
}

/** Keep detected lines out of draft text, retaining each original for an explicit plain paste. */
export function detectPastedSecrets(text: string, formatted = text) {
  const allowFallback = !/[\r\n]/.test(text.trim()) || envLines(text, true) !== null;
  return extractSecrets(text, formatted, (line) => detectLine(line, allowFallback));
}

function extractSecrets(
  text: string,
  formatted: string,
  detect: (line: string) => PastedSecret | null | undefined,
) {
  // Link restoration preserves line breaks. Detect on plain labels and retain formatting only on other lines.
  const lines = formatted === text ? null : formatted.split(/\r\n?|\n/);
  let index = 0;
  const secrets: Array<PastedSecret & { text: string }> = [];
  const remaining = text.replace(
    /(^[ \t]*-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[ \t]*\r?\n[\s\S]+?\r?\n[ \t]*-----END \2-----[ \t]*|[^\r\n]*)(\r\n?|\n|$)/gm,
    (whole, line: string, pem: string | undefined, ending: string) => {
      const restored = lines?.[index++];
      if (pem) index += line.split("\n").length - 1;
      const secret = detect(line);
      if (!secret) return pem || restored === undefined ? whole : restored + ending;
      secrets.push({ ...secret, text: line });
      return "";
    },
  );
  return secrets.length === 0 ? null : { secrets, text: remaining.trim() ? remaining : "" };
}

/** A key name must work as an env var and must not itself look like a key. */
export function pastedSecretNameProblem(name: string, taken: readonly string[]) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || detectPastedSecret(name)) return "invalid";
  return taken.includes(name) ? "taken" : null;
}

/** `name`, or `name_2`, `name_3`… trimmed to stay within the 64 characters a reference allows. */
export function uniquePastedSecretName(name: string, taken: ReadonlySet<string>) {
  let candidate = name;
  for (let index = 2; taken.has(candidate); index += 1) {
    const suffix = `_${index}`;
    candidate = name.slice(0, 64 - suffix.length) + suffix;
  }
  return candidate;
}

/** What `secrets.storePasted` saves: a typed key, or one read through a secret provider. */
export type PastedSecretSource =
  | { readonly value: string }
  | { readonly reference: SecretReference };

/** What the message carries in place of a stored key; the file path is all the agent needs. */
export const pastedSecretReference = (name: string, file: string) =>
  `${name} (saved in \`${file}\`; read it inside commands and never print it)`;

const PASTED_SECRET_REFERENCE_FILE =
  /\b([A-Za-z_][A-Za-z0-9_]{0,63}) \(saved in `([^`\r\n]+[\\/]secrets[\\/]files[\\/][0-9a-f]{32})`; read it inside commands and never print it\)/g;

export function pastedSecretReferenceFiles(text: string) {
  if (!text.includes("never print it)")) return [];
  return Array.from(text.matchAll(PASTED_SECRET_REFERENCE_FILE), (match) => ({
    name: match[1]!,
    file: match[2]!,
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/**
 * A sent message's display copy: each saved-key reference becomes a `secret` context link named
 * by its key, whose id indexes `secrets`. Only display copies change; the prompt keeps the path.
 */
export function linkPastedSecretReferences(text: string) {
  const secrets = pastedSecretReferenceFiles(text);
  if (secrets.length === 0) return { text, secrets };
  const excluded = markdownLinkExclusionRanges(text);
  let linked = text;
  for (let index = secrets.length - 1; index >= 0; index--) {
    const { name, start, end } = secrets[index]!;
    if (excluded.some((range) => range.start <= start && start < range.end)) continue;
    const href = formatComposerContextHref("secret", toComposerContextId(String(index)));
    linked = linked.slice(0, start) + `[${name}](${href})` + linked.slice(end);
  }
  return { text: linked, secrets };
}

const PASTED_SECRET_MIN_INSERT = 8;

/**
 * The recognized keys one edit inserted, for editors that report a paste only as a text change.
 * `start`/`end` bound the inserted text in `next`; `text` is what stays once the keys come out.
 */
export function pastedEdit(previous: string, next: string) {
  if (next.length < PASTED_SECRET_MIN_INSERT) return null;
  let prefix = 0;
  while (prefix < previous.length && previous[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < previous.length - prefix &&
    suffix < next.length - prefix &&
    previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  // A replaced selection counts what was inserted, not how much the text grew.
  if (next.length - suffix - prefix < PASTED_SECRET_MIN_INSERT) return null;
  // Keys are whole tokens; an insert sharing letters with its neighbours must not lose them.
  const word = (index: number) => index >= 0 && index < next.length && !/\s/u.test(next[index]!);
  let start = prefix;
  let end = next.length - suffix;
  if (word(start)) while (word(start - 1)) start -= 1;
  if (word(end - 1)) while (word(end)) end += 1;
  return { start, end, text: next.slice(start, end) };
}

export function pastedSecretsInEdit(
  previous: string,
  next: string,
  edit = pastedEdit(previous, next),
) {
  if (!edit) return null;
  const { start, end } = edit;
  const paste = detectPastedSecrets(edit.text);
  return paste === null ? null : { start, end, ...paste };
}

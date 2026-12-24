import { OrchestratorMcpFailure } from "@deva/contracts";
import { findCredentialKinds } from "@deva/shared/credentials";

/** Top-level fields that take a secret on purpose, by tool. Everything else is refused. */
const SECRET_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = {
  request_secret: new Set(["value"]),
};

const MAX_FIELD_CHARS = 120;

interface Found {
  readonly kind: string;
  /** The place to correct, ready for the error text. */
  readonly place: string;
}

const quoteField = (field: string) => `\`${field.slice(0, MAX_FIELD_CHARS)}\``;

/** Walks without recursion, so deeply nested JSON cannot exhaust the stack. */
function findCredential(toolName: string, params: unknown): Found | undefined {
  const exempt = Object.hasOwn(SECRET_FIELDS, toolName) ? SECRET_FIELDS[toolName] : undefined;
  const pending: Array<{ readonly value: unknown; readonly field: string }> = [
    { value: params, field: "" },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { value, field } = next;
    if (typeof value === "string") {
      const [kind] = findCredentialKinds(value);
      if (kind !== undefined) return { kind, place: `The field ${quoteField(field)}` };
    }
    if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) continue;
    for (const [key, child] of Object.entries(value).toReversed()) {
      if (field === "" && exempt?.has(key)) continue;
      // The key is text too. Its own name must stay out of the error then.
      const [kind] = findCredentialKinds(key);
      if (kind !== undefined) {
        return {
          kind,
          place: `A key name in ${field === "" ? "the arguments" : quoteField(field)}`,
        };
      }
      pending.push({ value: child, field: field === "" ? key : `${field}.${key}` });
    }
  }
  return undefined;
}

/**
 * The refusal for a call whose text holds a live credential, or undefined. The text can go to
 * another thread, another company or GitHub, so the call stops here. The error never repeats the
 * value, because errors reach logs, traces and the thread's history.
 */
export function credentialRefusal(
  toolName: string,
  params: unknown,
): OrchestratorMcpFailure | undefined {
  const found = findCredential(toolName, params);
  return found === undefined
    ? undefined
    : new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `The server refused this call. ${found.place} holds a live credential (${found.kind}). Nothing was sent or stored. Remove the value and do not split or encode it. If a tool or an agent needs the value, call \`request_secret\`. If a command needs it, use a file that only the command reads, and send the path.`,
      });
}

import { classifiedPaste, type PastedSecret } from "@deva/client-runtime/secret-request";
import { pendingDraftWork } from "./pendingDraftWork";
import type { PastedKey } from "./PastedSecretChips";

type Paste = { text: string; secrets: Array<PastedSecret & { text: string }> };

export async function classifyDraftPaste(input: {
  draftKey: string;
  text: string;
  classify: Parameters<typeof classifiedPaste>[1];
  readPrompt: () => string;
  readRevision: () => number;
  isActive: () => boolean;
  accept: (paste: Paste) => void;
}) {
  const expected = input.readPrompt();
  const version = input.readRevision();
  pendingDraftWork.begin(input.draftKey, "classification");
  try {
    const paste = await classifiedPaste(input.text, input.classify);
    if (
      paste &&
      input.isActive() &&
      input.readRevision() === version &&
      input.readPrompt() === expected
    ) {
      input.accept(paste);
    }
  } finally {
    pendingDraftWork.end(input.draftKey, "classification");
  }
}

export function keysForPaste(prompt: string, at: number, original: string, paste: Paste) {
  const retained = paste.text.length;
  const insertion = { prompt, at: at + retained, original, retained, count: paste.secrets.length };
  return paste.secrets.map((key) => ({ ...key, insertion }));
}

export function plainPasteEdit(prompt: string, keys: readonly PastedKey[]) {
  const pending = keys.filter((key) => key.insertion);
  const insertion = pending[0]?.insertion;
  if (!insertion) return null;
  const restore =
    insertion.prompt === prompt &&
    pending.length === insertion.count &&
    pending.every((key) => key.insertion === insertion);
  const end = restore ? insertion.at : prompt.length;
  const start = restore ? end - insertion.retained : end;
  const text = restore ? insertion.original : pending.map((key) => key.text).join("\n");
  return { pending, start, end, text };
}

export function secretInsertionOffset(prompt: string, target?: { prompt: string; at: number }) {
  return target?.prompt === prompt ? target.at : null;
}

export function hasDuplicateSecretNames(savedNames: readonly string[], keys: readonly PastedKey[]) {
  const names = new Set(savedNames);
  return keys.some((key) => {
    if (names.has(key.name)) return true;
    names.add(key.name);
    return false;
  });
}

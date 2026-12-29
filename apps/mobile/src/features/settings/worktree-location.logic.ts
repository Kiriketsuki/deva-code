import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import { resolvePastedPath } from "@deva/shared/path";

import type { MessageResolver } from "../../i18n/messages";

interface SaveAttempt {
  readonly value: string;
  readonly before: string;
  readonly state: "saving" | "sent" | "unknown" | "failed" | "confirmed";
  readonly reason?: string;
}

/** The typed text and the last save of one computer. Each computer on the page has its own. */
export interface LocationEdit {
  readonly draft: string | null;
  readonly attempt: SaveAttempt | null;
}

export const IDLE_LOCATION_EDIT: LocationEdit = { draft: null, attempt: null };

export function typeLocation(edit: LocationEdit, saved: string, next: string): LocationEdit {
  // The field wraps long paths, but a path has no line breaks.
  const text = next.replace(/[\r\n]+/g, "");
  return { draft: resolvePastedPath(edit.draft ?? saved, text), attempt: null };
}

export function startSave(edit: LocationEdit, saved: string, value: string): LocationEdit {
  return { ...edit, attempt: { value, before: saved, state: "saving" } };
}

export function endSave(
  edit: LocationEdit,
  result: AtomCommandResult<unknown, unknown>,
  resolve?: MessageResolver,
): LocationEdit {
  const { attempt } = edit;
  if (attempt === null || attempt.state !== "saving") return edit;
  if (result._tag === "Success") return { ...edit, attempt: { ...attempt, state: "sent" } };
  return {
    ...edit,
    attempt:
      isAtomCommandOutcomeUnknown(result) || isAtomCommandInterrupted(result)
        ? { ...attempt, state: "unknown" }
        : { ...attempt, state: "failed", reason: atomCommandFailureMessage(result, resolve) },
  };
}

/** Only the settings that a connected computer shows prove a save. A reply alone does not. */
export function observeLocation(edit: LocationEdit, saved: string): LocationEdit {
  const { attempt } = edit;
  if (attempt === null || attempt.state === "failed" || attempt.state === "confirmed") return edit;
  return attempt.value === saved
    ? { draft: null, attempt: { ...attempt, state: "confirmed" } }
    : edit;
}

/** The field shows the saved folder itself, unless the person typed or the last save is in doubt. */
export function showsSavedFolder({ draft, attempt }: LocationEdit, saved: string): boolean {
  return (
    (draft !== null && draft.trim() !== saved) ||
    attempt?.state === "failed" ||
    attempt?.state === "unknown"
  );
}

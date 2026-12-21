import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { hasPendingKeys } from "./pendingKeys";
import { toastManager } from "../ui/toast";
import { invalidatePendingSubmit } from "./preparingComposerImages";

type WorkKind = "attachment" | "skill" | "classification";

// Count per draft so overlapping pastes cannot release each other and strand chips.
class PendingDraftWork {
  private readonly counts = new Map<string, Record<WorkKind, number>>();
  private readonly waiters = new Map<string, Set<() => void>>();

  begin(draftKey: string, kind: WorkKind = "attachment"): void {
    const counts = this.counts.get(draftKey) ?? { attachment: 0, skill: 0, classification: 0 };
    counts[kind]++;
    this.counts.set(draftKey, counts);
  }

  end(draftKey: string, kind: WorkKind = "attachment"): void {
    const counts = this.counts.get(draftKey);
    if (!counts || !counts[kind]) return;
    counts[kind]--;
    if (!counts.attachment && !counts.skill && !counts.classification) {
      this.counts.delete(draftKey);
      for (const finish of this.waiters.get(draftKey) ?? []) finish();
    }
  }

  async stageAttachment(draftKey: string, stage: () => Promise<boolean>) {
    this.begin(draftKey);
    let staged = false;
    try {
      staged = await stage();
      return staged;
    } finally {
      if (!staged) invalidatePendingSubmit(draftKey);
      this.end(draftKey);
    }
  }

  wait(draftKey: string, signal: AbortSignal) {
    if (!this.has(draftKey) || signal.aborted) return;
    return new Promise<void>((resolve) => {
      const waiters = this.waiters.get(draftKey) ?? new Set<() => void>();
      const finish = () => {
        waiters.delete(finish);
        if (waiters.size === 0) this.waiters.delete(draftKey);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      this.waiters.set(draftKey, waiters);
      waiters.add(finish);
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  /** A `:skill-name` read holds the send like an import, but leaves no chip to wait on. */
  async readSkillText(draftKey: string, read: () => Promise<void>) {
    this.begin(draftKey, "skill");
    try {
      await read();
    } finally {
      this.end(draftKey, "skill");
    }
  }

  has(draftKey: string, kind?: WorkKind): boolean {
    return kind ? Boolean(this.counts.get(draftKey)?.[kind]) : this.counts.has(draftKey);
  }
}

// Keep claims across composer remounts.
export const pendingDraftWork = new PendingDraftWork();

export function notifyIfDraftWorkPending(draftKey: string, resolve: MessageResolver): boolean {
  if (pendingDraftWork.has(draftKey, "classification")) {
    toastManager.add({
      type: "info",
      title: resolve(msg("Checking the pasted text for secrets.")),
      description: resolve(msg("Try again in a moment.")),
    });
    return true;
  }
  if (hasPendingKeys(draftKey)) {
    toastManager.add({
      type: "info",
      title: resolve(msg("Secure or remove pending keys before sending.")),
    });
    return true;
  }
  if (!pendingDraftWork.has(draftKey)) return false;
  toastManager.add(
    pendingDraftWork.has(draftKey, "skill")
      ? {
          type: "info",
          title: resolve(msg("Still inserting skill instructions into this message.")),
          description: resolve(msg("Send again once they appear in the draft.")),
        }
      : {
          type: "info",
          title: resolve(msg("Still bringing attached context into this message.")),
          description: resolve(msg("Send again once its chip resolves.")),
        },
  );
  return true;
}

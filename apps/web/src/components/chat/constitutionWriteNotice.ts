import { scopedThreadKey } from "@deva/client-runtime/environment";
import type { ScopedThreadRef } from "@deva/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { environmentThreadShells } from "~/state/threads";
import { revealThreadPopout } from "~/threadPopoutStore";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  hasKeptEdits,
  keptConstitutionAtom,
  leaveConstitution,
  type KeptConstitution,
} from "@deva/client-runtime/state/kept-constitution-edits";

export type ConstitutionWrite = "save" | "merge-setting" | "role-prompt-sync" | "role";

const countAtoms = (name: string) =>
  Atom.family((key: string) =>
    Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`thread-constitution:${name}:${key}`)),
  );

/** Counts per thread, because a remounted chat view draws a new drawer. */
const mountedDrawersAtom = countAtoms("mounted-drawers");
const openDrawersAtom = countAtoms("open-drawers");

const noticeId = (write: ConstitutionWrite, key: string) => `constitution-${write}:${key}`;

/** Each change of the shared state goes through here, so no notice outlives the edit it names. */
export function updateKeptConstitution(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  change: (kept: KeptConstitution) => KeptConstitution,
): void {
  const atom = keptConstitutionAtom(key);
  registry.update(atom, change);
  if (!hasKeptEdits(registry.get(atom))) toastManager.close(noticeId("save", key));
}

/** Holds the draft of the thread until its last drawer is gone. */
export function trackConstitutionDrawer(
  registry: AtomRegistry.AtomRegistry,
  key: string,
): () => void {
  const atom = mountedDrawersAtom(key);
  registry.update(atom, (count) => count + 1);
  return () => {
    registry.update(atom, (count) => count - 1);
    if (registry.get(atom) === 0) updateKeptConstitution(registry, key, leaveConstitution);
  };
}

export const closeRoleNotice = (key: string) => toastManager.close(noticeId("role", key));

/** Marks the drawer of the thread as open. The drawer shows a kept edit, so its notice goes. */
export function trackOpenConstitutionDrawer(
  registry: AtomRegistry.AtomRegistry,
  key: string,
): () => void {
  const atom = openDrawersAtom(key);
  registry.update(atom, (count) => count + 1);
  toastManager.close(noticeId("save", key));
  closeRoleNotice(key);
  return () => registry.update(atom, (count) => count - 1);
}

export function isConstitutionDrawerOpen(registry: AtomRegistry.AtomRegistry, key: string) {
  return registry.get(openDrawersAtom(key)) > 0;
}

/** Per notice: stops the watch that `showConstitutionWriteNotice` started. */
const noticeWatches = new Map<string, () => void>();

function writeNoticeCopy(
  write: ConstitutionWrite,
  unknown: boolean,
  thread: string,
  reason: string,
) {
  switch (write) {
    case "role":
      return {
        title: msg`Role change of “${{ thread }}” not finished`,
        description: reason,
      };
    case "save":
      return {
        title: unknown
          ? msg`Constitution of “${{ thread }}” may not be saved`
          : msg`Constitution of “${{ thread }}” not saved`,
        description: unknown
          ? msg(
              "The reply did not arrive. Open the Constitution of the thread to see your edit again.",
            )
          : msg("Your edit is not lost. Open the Constitution of the thread to see it again."),
      };
    case "merge-setting":
      return {
        title: unknown
          ? msg`Main merges setting of “${{ thread }}” may not be saved`
          : msg`Main merges setting of “${{ thread }}” not saved`,
        description: unknown
          ? msg(
              "The reply did not arrive. Open the Constitution of the thread to check the setting.",
            )
          : msg("Open the Constitution of the thread and choose the setting again."),
      };
    case "role-prompt-sync":
      return {
        title: unknown
          ? msg`Role prompt of “${{ thread }}” may not be synced`
          : msg`Role prompt of “${{ thread }}” not synced`,
        description: unknown
          ? msg(
              "The reply did not arrive. Open the Constitution of the thread to check the prompt.",
            )
          : msg("Open the Constitution of the thread and sync the prompt again."),
      };
  }
}

/**
 * Tells the user about a failed write that no open drawer shows. It stays until the user acts. It
 * leaves out the server message, because that message can quote the text of the edit.
 */
export function showConstitutionWriteNotice(input: {
  readonly write: ConstitutionWrite;
  readonly unknown: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly m: MessageResolver;
  readonly openThread: () => void;
  /** Why a role is not saved, for the write "role". */
  readonly reason?: string;
  /** Runs instead of `openThread`. The thread opens when the result is false. */
  readonly retry?: () => Promise<boolean>;
  /** Runs while the notice shows, for example to follow the latest revision. */
  readonly watch?: () => () => void;
}): void {
  const { m, registry, threadRef } = input;
  const shell = registry.get(environmentThreadShells.quietThreadShellAtom(threadRef));
  const thread = shell?.title || m(msg("Untitled thread"));
  const { title, description } = writeNoticeCopy(
    input.write,
    input.unknown,
    thread,
    input.reason ?? "",
  );
  const id = noticeId(input.write, scopedThreadKey(threadRef));
  const openThread = () => {
    if (!revealThreadPopout(threadRef)) input.openThread();
  };
  const stopWatch = () => {
    noticeWatches.get(id)?.();
    noticeWatches.delete(id);
  };
  toastManager.add({
    id,
    onRemove: stopWatch,
    ...stackedThreadToast({
      type: "error",
      title: m(title),
      description: m(description),
      timeout: 0,
      data: { hideCopyButton: true },
      actionProps: {
        children: input.retry ? m(msg("Try again")) : m(msg("Open thread")),
        onClick: () => {
          toastManager.close(id);
          if (input.retry === undefined) return openThread();
          void input.retry().then((done) => {
            if (!done) openThread();
          });
        },
      },
    }),
  });
  stopWatch();
  if (input.watch !== undefined) noticeWatches.set(id, input.watch());
}

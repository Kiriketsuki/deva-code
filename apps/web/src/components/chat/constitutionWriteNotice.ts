import { scopedThreadKey } from "@deva/client-runtime/environment";
import type { ScopedThreadRef } from "@deva/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { environmentThreadShells } from "~/state/threads";
import { revealThreadPopout } from "~/threadPopoutStore";
import { stackedThreadToast, toastManager } from "../ui/toast";

export type ConstitutionWrite = "save" | "merge-setting" | "role-prompt-sync";

/** Counts the open drawers of a thread. A remounted chat view draws a new one. */
const openDrawersAtom = Atom.family((key: string) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`thread-constitution:open-drawers:${key}`)),
);

const noticeId = (write: ConstitutionWrite, key: string) => `constitution-${write}:${key}`;

/** Marks the drawer of the thread as open. The drawer shows a kept edit, so its notice goes. */
export function trackOpenConstitutionDrawer(
  registry: AtomRegistry.AtomRegistry,
  key: string,
): () => void {
  const atom = openDrawersAtom(key);
  registry.update(atom, (count) => count + 1);
  toastManager.close(noticeId("save", key));
  return () => registry.update(atom, (count) => count - 1);
}

export function isConstitutionDrawerOpen(registry: AtomRegistry.AtomRegistry, key: string) {
  return registry.get(openDrawersAtom(key)) > 0;
}

function writeNoticeCopy(write: ConstitutionWrite, unknown: boolean, thread: string) {
  switch (write) {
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
}): void {
  const { m, registry, threadRef } = input;
  const shell = registry.get(environmentThreadShells.quietThreadShellAtom(threadRef));
  const thread = shell?.title || m(msg("Untitled thread"));
  const { title, description } = writeNoticeCopy(input.write, input.unknown, thread);
  const id = noticeId(input.write, scopedThreadKey(threadRef));
  toastManager.add({
    id,
    ...stackedThreadToast({
      type: "error",
      title: m(title),
      description: m(description),
      timeout: 0,
      data: { hideCopyButton: true },
      actionProps: {
        children: m(msg("Open thread")),
        onClick: () => {
          toastManager.close(id);
          if (!revealThreadPopout(threadRef)) input.openThread();
        },
      },
    }),
  });
}

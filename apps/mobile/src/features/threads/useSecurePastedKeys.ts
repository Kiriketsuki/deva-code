import {
  pastedSecretReference,
  pastedSecretReferenceFiles,
  uniquePastedSecretName,
} from "@deva/client-runtime/secret-request";
import type { EnvironmentId, ThreadId } from "@deva/contracts";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { startComposerDraftOperation } from "../../state/composerDraftOperations";
import {
  getComposerDraftSnapshot,
  insertComposerDraftText,
  setComposerContextImporting,
} from "../../state/use-composer-drafts";
import { useAtomCommand } from "../../state/use-atom-command";
import { fillPendingSecretRequest } from "./SecretRequestCard";
import { useSecretPasteReview, type Paste } from "./useSecretPasteReview";

/**
 * Web's pasted-key chips for a native editor that reports short pastes only as text changes:
 * an edit that inserts a recognized key offers to save it out of chat in place of the text.
 */
export function useSecurePastedKeys(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftKey: string;
  /** The environment can keep a key out of chat. */
  readonly canStore: boolean;
  /** The user can answer this thread's secret requests. */
  readonly canFill: boolean;
  readonly canClassify: boolean;
  readonly holdSend: () => (success: boolean) => void;
}) {
  const gt = useGT();
  const storeKey = useAtomCommand(serverEnvironment.storePastedSecret, {
    label: "store pasted secret",
    // Failure causes can contain the key.
    reportFailure: false,
    reportDefect: false,
  });
  const classify = useAtomCommand(serverEnvironment.classifyPastedSecret, {
    label: "classify pasted secret",
    reportFailure: false,
    reportDefect: false,
  });

  const secure = async (paste: Paste, pasted: string) => {
    const { draftKey } = input;
    // The dialog is modal, so a changed draft means the paste is no longer where it landed.
    if (getComposerDraftSnapshot(draftKey).text !== pasted) return;
    insertComposerDraftText(draftKey, paste.text, {
      text: pasted,
      start: paste.start,
      end: paste.end,
    });
    const caret = paste.start + paste.text.length;
    const removed = getComposerDraftSnapshot(draftKey).text;
    const taken = new Set(pastedSecretReferenceFiles(removed).map((ref) => ref.name));
    const references: string[] = [];
    let failed = false;
    // Holds sends and edits until the references are in, as a context import does; leaving or
    // discarding the draft aborts the operation so a late result stays out of it.
    const operation = startComposerDraftOperation(draftKey);
    setComposerContextImporting(draftKey, true);
    const storeAll = async () => {
      for (const secret of paste.secrets) {
        const result = await storeKey({
          environmentId: input.environmentId,
          input: { threadId: input.threadId, value: secret.value },
        });
        if (result._tag !== "Success") {
          failed = true;
          continue;
        }
        const name = uniquePastedSecretName(secret.name, taken);
        taken.add(name);
        references.push(pastedSecretReference(name, result.value.file));
      }
    };
    await storeAll().finally(() => {
      setComposerContextImporting(draftKey, false);
      operation.finish();
    });
    if (operation.signal.aborted) return;
    if (references.length > 0) {
      const before = removed[caret - 1];
      const prefix = before !== undefined && !/\s/u.test(before) ? " " : "";
      insertComposerDraftText(draftKey, `${prefix}${references.join(" ")} `, {
        text: removed,
        start: caret,
        end: caret,
      });
    }
    if (failed) {
      Dialog.alert(
        gt`Could not save the secret. Try again.`,
        gt`The key was taken out of your draft. Paste it again to retry.`,
      );
    }
  };

  return useSecretPasteReview({
    ...input,
    classify: (text, signal) =>
      classify({ environmentId: input.environmentId, input: { text } }, { signal }),
    currentText: () => getComposerDraftSnapshot(input.draftKey).text,
    remove: (range) => insertComposerDraftText(input.draftKey, "", range),
    fill: (value) => fillPendingSecretRequest(input.environmentId, input.threadId, value),
    confirm: Dialog.confirm,
    secure,
  });
}

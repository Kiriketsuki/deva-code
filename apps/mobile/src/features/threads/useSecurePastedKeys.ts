import {
  classifiedPaste,
  isSuspiciousPaste,
  pastedEdit,
  pastedSecretReference,
  pastedSecretReferenceFiles,
  pastedSecretsInEdit,
  uniquePastedSecretName,
} from "@deva/client-runtime/secret-request";
import type { EnvironmentId, ThreadId } from "@deva/contracts";
import { useGT } from "gt-react-native";
import { useRef } from "react";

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

type Paste = NonNullable<ReturnType<typeof pastedSecretsInEdit>>;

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
  const revision = useRef(0);
  const offering = useRef(false);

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

  const offer = (paste: Paste, next: string) => {
    const [only] = paste.secrets;
    // A lone key answers the agent's pending request, as on web, and leaves the draft as it was.
    if (
      input.canFill &&
      only !== undefined &&
      paste.secrets.length === 1 &&
      paste.text === "" &&
      fillPendingSecretRequest(input.environmentId, input.threadId, only.value)
    ) {
      const { draftKey } = input;
      const pasted = next.slice(paste.start, paste.end);
      // The native editor drops an edit made inside its own change event, so remove it a frame
      // later, finding it again if another edit moved it first.
      requestAnimationFrame(() => {
        const { text } = getComposerDraftSnapshot(draftKey);
        const start = text === next ? paste.start : text.indexOf(pasted);
        if (start < 0) return;
        insertComposerDraftText(draftKey, "", { text, start, end: start + pasted.length });
      });
      return;
    }
    if (!input.canStore) return;
    offering.current = true;
    const done = () => {
      offering.current = false;
    };
    const names = paste.secrets.map((secret) => secret.name).join(", ");
    const single = paste.secrets.length === 1;
    void Dialog.confirm({
      title: single ? gt`Save this key privately?` : gt`Save these keys privately?`,
      message: single
        ? gt`${{ names }} looks like an API key. Save it to a private file and the chat shows only its name. The agent's commands can read it for 24 hours.`
        : gt`${{ names }} look like API keys. Save them to private files and the chat shows only their names. The agent's commands can read them for 24 hours.`,
      cancelText: gt`Send anyway`,
      confirmText: gt`Convert to /secret chip`,
      onCancel: done,
      onConfirm: () => void secure(paste, next).finally(done),
    });
  };

  return (previous: string, next: string, native?: NonNullable<ReturnType<typeof pastedEdit>>) => {
    const version = ++revision.current;
    if ((!input.canStore && !input.canFill) || offering.current) return;
    const edit = native ?? pastedEdit(previous, next);
    if (!edit) return;
    const paste = pastedSecretsInEdit(previous, next, edit);
    const { start, end } = edit;
    if (paste) {
      offer(paste, next);
      return;
    }
    if (!input.canClassify || !isSuspiciousPaste(edit.text)) return;
    const operation = startComposerDraftOperation(input.draftKey);
    void classify({ environmentId: input.environmentId, input: { text: edit.text } })
      .then((result) => {
        if (
          operation.signal.aborted ||
          version !== revision.current ||
          getComposerDraftSnapshot(input.draftKey).text !== next ||
          result._tag !== "Success" ||
          result.value.status !== "classified" ||
          !result.value.secret
        )
          return;
        offer({ start, end, ...classifiedPaste(edit.text, result.value.name) }, next);
      })
      .finally(operation.finish);
  };
}

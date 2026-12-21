import {
  classifiedPaste,
  isSuspiciousPaste,
  pastedEdit,
  pastedSecretsInEdit,
} from "@deva/client-runtime/secret-request";
import { useGT } from "gt-react-native";
import { useRef } from "react";
import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";
import { startComposerDraftOperation } from "../../state/composerDraftOperations";

export type Paste = NonNullable<ReturnType<typeof pastedSecretsInEdit>>;

export function useSecretPasteReview(input: {
  readonly draftKey: string;
  readonly canStore: boolean;
  readonly canFill: boolean;
  readonly canClassify: boolean;
  readonly holdSend: () => (success: boolean) => void;
  readonly classify: Parameters<typeof classifiedPaste>[1];
  readonly currentText: () => string;
  readonly remove: (range: { text: string; start: number; end: number }) => void;
  readonly fill: (value: string) => boolean;
  readonly confirm: (request: ConfirmDialogRequest) => void;
  readonly secure: (paste: Paste, next: string) => Promise<void>;
}) {
  const gt = useGT();
  const revision = useRef(0);
  const offering = useRef(false);

  const offer = (paste: Paste, next: string, inChangeEvent: boolean) => {
    const [only] = paste.secrets;
    // A lone key answers the agent's pending request, as on web, and leaves the draft as it was.
    if (
      input.canFill &&
      only !== undefined &&
      paste.secrets.length === 1 &&
      paste.text === "" &&
      input.fill(only.value)
    ) {
      const pasted = next.slice(paste.start, paste.end);
      // The native editor drops an edit made inside its own change event, so remove it a frame
      // later, finding it again if another edit moved it first.
      const remove = () => {
        const text = input.currentText();
        const start = text === next ? paste.start : text.indexOf(pasted);
        if (start < 0) return;
        input.remove({ text, start, end: start + pasted.length });
      };
      if (inChangeEvent) requestAnimationFrame(remove);
      else remove();
      return;
    }
    if (!input.canStore) return;
    offering.current = true;
    const done = () => {
      offering.current = false;
    };
    const names = paste.secrets.map((secret) => secret.name).join(", ");
    const single = paste.secrets.length === 1;
    input.confirm({
      title: single ? gt`Save this key privately?` : gt`Save these keys privately?`,
      message: single
        ? gt`${{ names }} looks like an API key. Save it to a private file and the chat shows only its name. The agent's commands can read it for 24 hours.`
        : gt`${{ names }} look like API keys. Save them to private files and the chat shows only their names. The agent's commands can read them for 24 hours.`,
      cancelText: gt`Send anyway`,
      confirmText: gt`Convert to /secret chip`,
      onCancel: done,
      onConfirm: () => void input.secure(paste, next).finally(done),
    });
  };

  return (previous: string, next: string, native?: NonNullable<ReturnType<typeof pastedEdit>>) => {
    if (previous !== next) revision.current++;
    const version = revision.current;
    if ((!input.canStore && !input.canFill) || offering.current) return;
    const edit = native ?? pastedEdit(previous, next);
    if (!edit) return;
    const paste = pastedSecretsInEdit(previous, next, edit);
    const { start, end } = edit;
    if (paste) {
      offer(paste, next, true);
      return;
    }
    if (!input.canClassify || !isSuspiciousPaste(edit.text)) return;
    const operation = startComposerDraftOperation(input.draftKey);
    const release = input.holdSend();
    void classifiedPaste(edit.text, input.classify)
      .then((detected) => {
        if (
          !detected ||
          operation.signal.aborted ||
          version !== revision.current ||
          input.currentText() !== next
        )
          return;
        offer({ start, end, ...detected }, next, false);
      })
      .finally(() => {
        // Never replay a send tapped before the user could review the paste.
        release(false);
        operation.finish();
      });
  };
}

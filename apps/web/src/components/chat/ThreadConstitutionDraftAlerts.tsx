import {
  findCustomRoleDefinition,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { MessageCopyButton } from "./MessageCopyButton";
import {
  droppedPromptEditKey,
  type DroppedPromptEdit,
} from "@deva/client-runtime/state/rebase-constitution-draft";
import { resolveThreadRoleLabel } from "./ThreadRolePicker";

export interface ConstitutionConflictAlertProps {
  /** True while the drawer holds a revision older than the one that caused the conflict. */
  readonly behind: boolean;
  readonly dirty: boolean;
  readonly reloading: boolean;
  readonly onReload: () => void;
}

export function ConstitutionConflictAlert({
  behind,
  dirty,
  reloading,
  onReload,
}: ConstitutionConflictAlertProps) {
  if (!behind) {
    return (
      <Alert variant="warning" size="compact">
        <AlertTriangleIcon aria-hidden />
        <AlertTitle>
          <T>Another change came first</T>
        </AlertTitle>
        <AlertDescription>
          <p>
            <T>
              The last change did not go through. This drawer now shows the latest revision. Check
              it, and try again if you still need the change.
            </T>
          </p>
          {dirty ? (
            <p>
              <T>
                Your unsaved edits are still here. Save writes them over the new version, even in a
                field that the other change also edited. A Role prompt edit stays only while the
                role is the same.
              </T>
            </p>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="warning" size="compact">
      <AlertTriangleIcon aria-hidden />
      <AlertTitle>
        <T>Revision conflict</T>
      </AlertTitle>
      <AlertDescription>
        <p>
          <T>
            Another change came first, so the last change did not go through. This drawer still
            shows an older revision.
          </T>
        </p>
        {dirty ? (
          <p>
            <T>
              Your unsaved edits are still here, and Reload latest keeps them. If you save after the
              reload, they go over the new version, even in a field that the other change also
              edited. A Role prompt edit stays only while the role is the same.
            </T>
          </p>
        ) : null}
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" disabled={reloading} onClick={onReload}>
          <RefreshCwIcon aria-hidden />
          <T>Reload latest</T>
        </Button>
      </AlertAction>
    </Alert>
  );
}

export interface DroppedPromptEditAlertsProps {
  readonly edits: ReadonlyArray<DroppedPromptEdit>;
  readonly settings: ThreadRoleSettings | null;
  readonly onDismiss: (edit: DroppedPromptEdit) => void;
}

export function DroppedPromptEditAlerts({
  edits,
  settings,
  onDismiss,
}: DroppedPromptEditAlertsProps) {
  return edits.map((edit) => (
    <DroppedPromptEditAlert
      key={droppedPromptEditKey(edit)}
      edit={edit}
      customRoleName={findCustomRoleDefinition(settings, edit.customRoleId)?.name}
      onDismiss={() => onDismiss(edit)}
    />
  ));
}

function DroppedPromptEditAlert({
  edit,
  customRoleName,
  onDismiss,
}: {
  readonly edit: DroppedPromptEdit;
  readonly customRoleName: string | undefined;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const role = resolveThreadRoleLabel(edit.threadRole, m, customRoleName);
  return (
    <UnsavedTextAlert
      data-dropped-prompt-edit
      title={<T>Role prompt edit removed</T>}
      reason={
        <T>
          The role changed. Your edit of the Role prompt for <Var>{role}</Var> no longer applies.
        </T>
      }
      hint={edit.text.length > 0 ? <T>Copy the removed text if you still need it.</T> : null}
      text={edit.text}
      textLabel={gt`Removed Role prompt text for ${{ role }}`}
      copyLabel={gt`Copy removed text for ${{ role }}`}
      dismissLabel={gt`Dismiss removed text for ${{ role }}`}
      onDismiss={onDismiss}
    />
  );
}

export interface UnsavedTextAlertProps {
  readonly title: ReactNode;
  readonly reason: ReactNode;
  readonly hint: ReactNode;
  /** The text to read and copy. An empty text shows no box and no copy button. */
  readonly text: string;
  readonly textLabel: string;
  readonly copyLabel: string;
  readonly dismissLabel: string;
  readonly onDismiss: () => void;
  readonly "data-dropped-prompt-edit"?: boolean;
  readonly "data-kept-constitution-value"?: string;
}

/** Text of the user that no field holds. It stays until the user dismisses it. */
export function UnsavedTextAlert({
  title,
  reason,
  hint,
  text,
  textLabel,
  copyLabel,
  dismissLabel,
  onDismiss,
  ...markers
}: UnsavedTextAlertProps) {
  const titleId = useId();
  return (
    // Only the first paragraph is an alert, so a screen reader does not announce the whole text.
    <Alert
      role="group"
      aria-labelledby={titleId}
      variant="warning"
      size="compact"
      controlAlignment="first-line"
      {...markers}
    >
      <AlertTriangleIcon aria-hidden />
      <AlertTitle id={titleId}>{title}</AlertTitle>
      <AlertDescription>
        <p role="alert">{reason}</p>
        {hint === null ? null : <p>{hint}</p>}
        {text.length > 0 ? (
          <div
            role="region"
            aria-label={textLabel}
            tabIndex={0}
            className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-border/70 bg-background p-3 text-xs leading-relaxed text-foreground select-text! focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {text}
          </div>
        ) : null}
      </AlertDescription>
      <AlertAction>
        {text.length > 0 ? (
          <MessageCopyButton text={text} label={copyLabel} size="icon-xs" />
        ) : null}
        <Button size="icon-xs" variant="ghost" aria-label={dismissLabel} onClick={onDismiss}>
          <XIcon aria-hidden />
        </Button>
      </AlertAction>
    </Alert>
  );
}

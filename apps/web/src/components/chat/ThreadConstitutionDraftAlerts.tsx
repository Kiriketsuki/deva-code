import {
  findCustomRoleDefinition,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import { T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useId } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { MessageCopyButton } from "./MessageCopyButton";
import {
  droppedPromptEditKey,
  type DroppedPromptEdit,
  type ThreadDroppedPromptEdit,
} from "./rebaseConstitutionDraft";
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
  readonly edits: ReadonlyArray<ThreadDroppedPromptEdit>;
  readonly settings: ThreadRoleSettings | null;
  readonly onDismiss: (edit: ThreadDroppedPromptEdit) => void;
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
  const titleId = useId();
  const role = resolveThreadRoleLabel(edit.threadRole, m, customRoleName);
  return (
    // Only the first paragraph is an alert, so a screen reader does not announce the whole text.
    <Alert
      role="group"
      aria-labelledby={titleId}
      variant="warning"
      size="compact"
      controlAlignment="first-line"
      data-dropped-prompt-edit
    >
      <AlertTriangleIcon aria-hidden />
      <AlertTitle id={titleId}>
        <T>Role prompt edit removed</T>
      </AlertTitle>
      <AlertDescription>
        <p role="alert">
          <T>
            The role changed. Your edit of the Role prompt for <Var>{role}</Var> no longer applies.
          </T>
        </p>
        {edit.text.length > 0 ? (
          <>
            <p>
              <T>Copy the removed text if you still need it.</T>
            </p>
            <div
              role="region"
              aria-label={gt`Removed Role prompt text for ${{ role }}`}
              tabIndex={0}
              className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-border/70 bg-background p-3 text-xs leading-relaxed text-foreground select-text! focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              {edit.text}
            </div>
          </>
        ) : null}
      </AlertDescription>
      <AlertAction>
        {edit.text.length > 0 ? (
          <MessageCopyButton
            text={edit.text}
            label={gt`Copy removed text for ${{ role }}`}
            size="icon-xs"
          />
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss removed text for ${{ role }}`}
          onClick={onDismiss}
        >
          <XIcon aria-hidden />
        </Button>
      </AlertAction>
    </Alert>
  );
}

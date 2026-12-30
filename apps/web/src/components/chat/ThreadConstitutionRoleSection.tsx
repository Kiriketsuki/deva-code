import {
  constitutionPermissions,
  countRoleTools,
} from "@deva/client-runtime/state/constitution-role";
import { findCustomRoleDefinition } from "@deva/client-runtime/state/thread-governance";
import type { ConstitutionDraft } from "@deva/client-runtime/state/thread-constitution";
import type { EnvironmentId } from "@deva/contracts";
import { T, useGT } from "gt-react";
import { CopyPlusIcon, RefreshCwIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useTemplateEditorDialog } from "../settings/TemplateEditorDialog";
import { useRoleLocks } from "../settings/useRoleLocks";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { RolePermissionMarks } from "./RolePermissionMarks";
import { renderRoleIcon, RoleMenuItems, type RolePicker } from "./RolePicker";

/** The role at the top of the drawer. A choice applies at once, without Save. */
export function ThreadConstitutionRoleSection({
  environmentId,
  picker,
  draft,
  canEdit,
  busy,
  tune,
}: {
  readonly environmentId: EnvironmentId;
  readonly picker: RolePicker;
  readonly draft: ConstitutionDraft;
  readonly canEdit: boolean;
  /** True while a write runs or before the Constitution loads. */
  readonly busy: boolean;
  readonly tune?: ReactNode;
}) {
  const gt = useGT();
  const { settings, toolsTemplate, disabledReason, failure } = picker;
  const customRole = findCustomRoleDefinition(settings, draft.customRoleId);
  const count = countRoleTools(toolsTemplate);
  const locks = useRoleLocks(environmentId);
  const editor = useTemplateEditorDialog({
    environmentId,
    settings,
    configuredMcpServerNames: picker.configuredMcpServerNames,
    knownSkillCount: picker.knownSkillCount,
    ...locks,
  });

  return (
    <section className="flex flex-col gap-3" data-constitution-role>
      <div className="flex items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
          {renderRoleIcon(picker)}
        </span>
        <div className="min-w-0 flex-1">
          <Label>
            <span className="truncate">{picker.name}</span>
          </Label>
          <p className="text-xs text-muted-foreground">
            {picker.matches ? (
              <T>Sets the role, its prompt, its tools and its skills</T>
            ) : (
              gt`Tools and skills from ${{ name: picker.template.name }}`
            )}
          </p>
        </div>
        {canEdit ? (
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={gt`Change the role`}
                    disabled={busy || disabledReason !== undefined}
                  />
                }
              >
                <T context="verb, opens the list of roles">Change</T>
              </MenuTrigger>
              <MenuPopup align="end">
                <RoleMenuItems picker={picker} />
              </MenuPopup>
            </Menu>
            <span className="text-2xs text-muted-foreground">
              <T>Saves immediately</T>
            </span>
          </div>
        ) : null}
      </div>
      {canEdit && disabledReason ? (
        <p className="text-xs text-muted-foreground">{disabledReason}</p>
      ) : null}
      {failure ? (
        <Alert variant="error" size="compact" data-role-failure>
          <ShieldAlertIcon aria-hidden />
          <AlertDescription>{failure}</AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || disabledReason !== undefined}
              onClick={picker.onRetry}
            >
              <RefreshCwIcon aria-hidden />
              <T>Try again</T>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Dismiss the role choice`}
              onClick={picker.onDismiss}
            >
              <XIcon aria-hidden />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      <RolePermissionMarks authority={constitutionPermissions(draft, customRole)} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>
          <T>Tools and skills</T>
        </span>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => editor.openTemplate(toolsTemplate.id)}
        >
          {count === null
            ? gt`All tools, from ${{ name: toolsTemplate.name }}`
            : gt`${{ count }} tools, from ${{ name: toolsTemplate.name }}`}
        </Button>
      </div>
      {tune}
      {canEdit && locks.lockedReason === undefined ? (
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              editor.copy(toolsTemplate, {
                baseRole: draft.threadRole,
                prompt: draft.promptSnapshot,
                deny: customRole?.deny ?? [],
              })
            }
          >
            <CopyPlusIcon aria-hidden />
            <T>Save as my own role</T>
          </Button>
        </div>
      ) : null}
      {editor.dialog}
    </section>
  );
}

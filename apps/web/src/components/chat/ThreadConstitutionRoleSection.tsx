import {
  constitutionPermissions,
  countRoleTools,
} from "@deva/client-runtime/state/constitution-role";
import { findCustomRoleDefinition } from "@deva/client-runtime/state/thread-governance";
import type { ConstitutionDraft } from "@deva/client-runtime/state/thread-constitution";
import { AuthSettingsWriteScope, type EnvironmentId } from "@deva/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, CopyPlusIcon, RefreshCwIcon, ShieldAlertIcon, XIcon } from "lucide-react";

import { useEnvironmentScope } from "~/state/session";
import { useTemplateEditorDialog } from "../settings/TemplateEditorDialog";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { renderRoleIcon, RoleMenuItems, type RolePicker } from "./RolePicker";

/** The role at the top of the drawer. A choice applies at once, without Save. */
export function ThreadConstitutionRoleSection({
  environmentId,
  picker,
  draft,
  canEdit,
  busy,
}: {
  readonly environmentId: EnvironmentId;
  readonly picker: RolePicker;
  readonly draft: ConstitutionDraft;
  readonly canEdit: boolean;
  /** True while a write runs or before the Constitution loads. */
  readonly busy: boolean;
}) {
  const gt = useGT();
  const { settings, templates, toolsTemplate, disabledReason, failure } = picker;
  const customRole = findCustomRoleDefinition(settings, draft.customRoleId);
  const { canWrite, canMerge, canSpawn } = constitutionPermissions(draft, customRole);
  const count = countRoleTools(toolsTemplate);
  const canCreateRole = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const editor = useTemplateEditorDialog({
    environmentId,
    allTemplates: templates,
    existingCustomIds: new Set([
      ...templates.filter((template) => !template.builtIn).map((template) => template.id),
      ...settings.threadCustomRoles.map((role) => role.id),
    ]),
    configuredMcpServerNames: picker.configuredMcpServerNames,
    knownSkillCount: picker.knownSkillCount,
    canCreateCustom: canCreateRole,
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
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            [gt`Write`, canWrite],
            [gt`Merge`, canMerge],
            [gt`Start threads`, canSpawn],
          ] as const
        ).map(([label, allowed]) => (
          <Badge key={label} variant={allowed ? "success" : "outline"} data-allowed={allowed}>
            {allowed ? <CheckIcon aria-hidden /> : <XIcon aria-hidden />}
            <span>
              {label}
              <span className="sr-only">: {allowed ? gt`allowed` : gt`denied`}</span>
            </span>
          </Badge>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>
          <T>Tools and skills</T>
        </span>
        <Button size="xs" variant="ghost-muted" onClick={() => editor.inspect(toolsTemplate)}>
          {count === null
            ? gt`All tools, from ${{ name: toolsTemplate.name }}`
            : gt`${{ count }} tools, from ${{ name: toolsTemplate.name }}`}
        </Button>
      </div>
      {canEdit && canCreateRole ? (
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              editor.saveAsRole(toolsTemplate, {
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

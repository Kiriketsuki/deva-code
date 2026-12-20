import {
  AuthSettingsWriteScope,
  isLegacyOverridableBuiltInEnvironmentTemplateId,
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  type EnvironmentId,
  type EnvironmentTemplate,
} from "@deva/contracts";
import {
  resolveTemplateTitlePreview,
  estimateTemplateStartupBudget,
  listEnvironmentTemplates,
} from "@deva/shared/environmentTemplates";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { CopyIcon, EyeIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { TemplateBudgetDescription, useTemplateEditorDialog } from "./TemplateEditorDialog";
import {
  countKnownProviderSkills,
  formatCompactTemplateBudget,
  formatTemplateBudget,
  summarizeTemplateToolkits,
} from "./templatesSettings.logic";

/**
 * Settings -> Templates: manage the default environment template (environment or project scoped),
 * inspect/clone built-in templates, and create/edit/delete custom templates.
 */
export function TemplatesSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="environment-templates" title={gt`Environment templates`}>
          <SettingsRow
            title={<T>No connected environment</T>}
            description={<T>Connect an environment to view and manage environment templates.</T>}
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <TemplatesSections key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function TemplatesSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { scope } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const updateScopedSettings = useUpdateScopedSettings();
  const canWriteScopedSettings = useScopedSettingsWriteAllowed();
  const defaultTemplateMixed = useScopedSettingsMixed(["defaultEnvironmentTemplateId"]);

  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const canWriteEnvironmentSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);

  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const canEditCustomTemplates =
    canWriteEnvironmentSettings && serverSettings !== null && !projectScoped;
  const customEditNotice = !canWriteEnvironmentSettings
    ? gt`This connection lacks permission to change settings on the selected environment.`
    : projectScoped
      ? gt`Custom templates are defined on the environment. Select All projects to create, edit, or delete them.`
      : undefined;

  const templateSettingsSource = serverSettings ?? scopedSettings;
  const allTemplates = listEnvironmentTemplates(templateSettingsSource);
  const builtInTemplates = allTemplates.filter((template) => template.builtIn === true);
  const customTemplates = allTemplates.filter((template) => template.builtIn !== true);
  const existingCustomIds = new Set(customTemplates.map((template) => template.id));

  const configuredMcpServerNames = Object.keys(serverSettings?.mcpServers ?? {});
  const knownSkillCount = countKnownProviderSkills(providers);

  const editor = useTemplateEditorDialog({
    environmentId,
    allTemplates,
    existingCustomIds,
    configuredMcpServerNames,
    knownSkillCount,
    canCreateCustom: canEditCustomTemplates,
  });

  const activeDefaultTemplateId = scopedSettings.defaultEnvironmentTemplateId;
  const activeDefaultTemplate =
    allTemplates.find((candidate) => candidate.id === activeDefaultTemplateId) ?? allTemplates[0];
  const isCustomDefaultInEnvScope =
    !projectScoped && activeDefaultTemplateId !== DEFAULT_ENVIRONMENT_TEMPLATE_ID;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="default-environment-template"
        title={gt`Default template`}
        description={
          <T>
            New threads start with this capability profile unless a different template is chosen in
            the composer.
          </T>
        }
      >
        <SettingsRow
          title={gt`Default environment template`}
          description={
            <T>
              Applies to new threads in this scope. Projects can override the environment default.
            </T>
          }
          serverScoped
          settingKeys={["defaultEnvironmentTemplateId"]}
          resetAction={
            isCustomDefaultInEnvScope && canWriteScopedSettings ? (
              <SettingResetButton
                ariaLabel={gt`Reset default template to Default`}
                tooltip={gt`Reset to Default`}
                onClick={() =>
                  updateScopedSettings({
                    defaultEnvironmentTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID,
                  })
                }
              />
            ) : undefined
          }
          control={
            <Select
              disabled={!canWriteScopedSettings}
              value={defaultTemplateMixed ? "__mixed__" : activeDefaultTemplateId}
              onValueChange={(next) => {
                if (next && next !== "__mixed__") {
                  updateScopedSettings({ defaultEnvironmentTemplateId: next });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Default environment template`}>
                <SelectValue>
                  {defaultTemplateMixed
                    ? gt`Mixed`
                    : (activeDefaultTemplate?.name ?? activeDefaultTemplateId)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {allTemplates.map((template) => {
                  const budget = estimateTemplateStartupBudget({
                    template,
                    configuredMcpServerNames,
                    knownSkillCount,
                  });
                  return (
                    <SelectItem key={template.id} value={template.id}>
                      <span className="flex min-w-0 items-center justify-between gap-3">
                        <span className="truncate">{template.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {formatCompactTemplateBudget(budget, m)}
                        </span>
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="environment-templates"
        title={gt`Built-in templates`}
        description={
          <T>
            Immutable presets tuned for common workflows. Inspect their startup budgets or clone one
            to customize.
          </T>
        }
      >
        {builtInTemplates.map((template) => (
          <TemplateListRow
            key={template.id}
            template={template}
            configuredMcpServerNames={configuredMcpServerNames}
            knownSkillCount={knownSkillCount}
            actions={
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => editor.inspect(template)}>
                  <EyeIcon aria-hidden />
                  <T>Inspect</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canEditCustomTemplates}
                  onClick={() => editor.clone(template)}
                >
                  <CopyIcon aria-hidden />
                  <T>Clone</T>
                </Button>
              </div>
            }
          />
        ))}
      </SettingsSection>

      <SettingsSection
        id="custom-environment-templates"
        title={gt`Custom templates`}
        description={
          <T>
            Define reusable allowlists of Deva toolkits, MCP servers, and skills for this
            environment.
          </T>
        }
        headerAction={
          <Button
            size="sm"
            variant="outline"
            disabled={!canEditCustomTemplates}
            onClick={editor.create}
          >
            <PlusIcon aria-hidden />
            <T>Create template</T>
          </Button>
        }
      >
        {customEditNotice ? (
          <p className="px-4 py-2 text-xs text-muted-foreground first:rounded-t-xl">
            {customEditNotice}
          </p>
        ) : null}
        {customTemplates.length === 0 ? (
          <SettingsRow
            title={<T>No custom templates yet</T>}
            description={
              <T>
                Create a custom template or clone a built-in preset above to tailor toolkits, MCP
                servers, and skills.
              </T>
            }
          />
        ) : (
          customTemplates.map((template) => (
            <TemplateListRow
              key={template.id}
              template={template}
              configuredMcpServerNames={configuredMcpServerNames}
              knownSkillCount={knownSkillCount}
              showId
              actions={
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEditCustomTemplates}
                    onClick={() => editor.edit(template)}
                  >
                    <PencilIcon aria-hidden />
                    <T>Edit</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEditCustomTemplates}
                    onClick={() => editor.clone(template)}
                  >
                    <CopyIcon aria-hidden />
                    <T>Clone</T>
                  </Button>
                  <DeleteTemplateButton
                    environmentId={environmentId}
                    template={template}
                    isEnvironmentDefault={
                      serverSettings?.defaultEnvironmentTemplateId === template.id
                    }
                    disabled={!canEditCustomTemplates}
                  />
                </div>
              }
            />
          ))
        )}
      </SettingsSection>

      {editor.dialog}
    </SettingsPageContainer>
  );
}

function TemplateListRow({
  template,
  configuredMcpServerNames,
  knownSkillCount,
  showId = false,
  actions,
}: {
  readonly template: EnvironmentTemplate;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly showId?: boolean;
  readonly actions: React.ReactNode;
}) {
  const m = useMessages();
  const budget = estimateTemplateStartupBudget({
    template,
    configuredMcpServerNames,
    knownSkillCount,
  });
  const toolkits = summarizeTemplateToolkits(template);
  const titlePreview = resolveTemplateTitlePreview({ template }).preview;
  const starterPrompt = template.starterPrompt?.trim();

  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate">{template.name}</span>
          {showId ? (
            <span className="font-mono text-xs font-normal text-muted-foreground">
              {template.id}
            </span>
          ) : null}
          <Badge variant={template.mode === "inherit" ? "secondary" : "info"} size="sm">
            {template.mode === "inherit" ? (
              <T context="environment template mode">Inherit</T>
            ) : (
              <T context="environment template mode">Allowlist</T>
            )}
          </Badge>
          <Badge variant="outline" size="sm">
            {formatTemplateBudget(budget, m)}
          </Badge>
        </span>
      }
      description={
        <>
          {template.description ? (
            <span>{template.description}</span>
          ) : (
            <T>Custom capability profile.</T>
          )}
          {titlePreview ? (
            <span className="mt-1 block truncate font-mono text-xs">{titlePreview}</span>
          ) : null}
          {starterPrompt ? (
            <span className="mt-1 flex min-w-0 items-center gap-1.5">
              <Badge variant="outline" size="sm">
                <T>Starter prompt</T>
              </Badge>
              <span className="min-w-0 truncate">{starterPrompt}</span>
            </span>
          ) : null}
        </>
      }
      status={
        <TemplateBudgetDescription
          eager={toolkits.eager}
          deferred={toolkits.deferred}
          hidden={toolkits.hidden}
        />
      }
      control={actions}
    />
  );
}

function DeleteTemplateButton({
  environmentId,
  template,
  isEnvironmentDefault,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly template: EnvironmentTemplate;
  readonly isEnvironmentDefault: boolean;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [state, setState] = useState<"confirm" | "busy" | null>(null);

  const confirmDelete = async () => {
    setState("busy");
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          environmentTemplates: {
            [template.id]: null,
          },
          ...(isEnvironmentDefault
            ? { defaultEnvironmentTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID }
            : {}),
        },
      },
    });
    setState(null);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't delete ${{ name: template.name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : {
            type: "success",
            title: gt`Deleted template ${{ name: template.name }}`,
          },
    );
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        aria-label={gt`Delete template ${{ name: template.name }}`}
        onClick={() => setState("confirm")}
      >
        <Trash2Icon aria-hidden />
        <T>Delete</T>
      </Button>
      <AlertDialog
        open={state !== null}
        onOpenChange={(open) => {
          if (!open && state !== "busy") setState(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Delete ${{ name: template.name }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {isLegacyOverridableBuiltInEnvironmentTemplateId(template.id) ? (
                <T>
                  Threads pinned to <Var>{template.id}</Var> will use the built-in template with the
                  same ID. This may change which tools they can use.
                </T>
              ) : (
                <T>
                  This removes custom template <Var>{template.id}</Var> from this environment.
                  Threads that referenced it will fall back to the default template.
                </T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={state === "busy"}
              render={<Button variant="outline" disabled={state === "busy"} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={state === "busy"}
              onClick={() => void confirmDelete()}
            >
              {state === "busy" && <Spinner size="sm" />}
              <T>Delete</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

import {
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  McpServerName,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  type DevaToolkitId,
  type DevaToolkitVisibility,
  type EnvironmentId,
  type EnvironmentTemplate,
  type EnvironmentTemplateMode,
  type EnvironmentTemplateRole,
  RoleDefinition,
  type ProviderSuppressionSupport,
} from "@deva/contracts";
import {
  resolveTemplateTitlePreview,
  CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS,
  estimateTemplateStartupBudget,
  resolveTemplateToolkitVisibility,
  suggestCustomTemplateId,
} from "@deva/shared/environmentTemplates";
import { RegistryContext } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { CopyIcon, PlusIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useContext, useId, useRef, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  DEVA_TOOLKIT_META,
  PROVIDER_SUPPRESSION_ORDER,
  TEMPLATE_HIERARCHY_ROLE_OPTIONS,
  TEMPLATE_ROLE_OPTIONS,
  createBlankTemplateDraft,
  createClonedTemplateDraft,
  draftFromTemplate,
  formatTemplateBudget,
  templateFromDraft,
  validateTemplateDraft,
  type ChildTemplatesPolicyKind,
  type TemplateDraftProblem,
  type TemplateEditorDraft,
} from "./templatesSettings.logic";

const isValidMcpServerName = Schema.is(McpServerName);
const isRoleDefinition = Schema.is(RoleDefinition);

type ThreadRoleSeed = Pick<RoleDefinition, "baseRole" | "prompt" | "deny">;

type TemplateDialogMode =
  | { readonly kind: "create" }
  | {
      readonly kind: "clone";
      readonly source: EnvironmentTemplate;
      /** Saves a paired custom role with the same id, from the role and prompt of a thread. */
      readonly role?: ThreadRoleSeed;
    }
  | { readonly kind: "edit"; readonly template: EnvironmentTemplate }
  | { readonly kind: "inspect"; readonly template: EnvironmentTemplate };

export function useTemplateEditorDialog(options: {
  readonly environmentId: EnvironmentId;
  readonly allTemplates: ReadonlyArray<EnvironmentTemplate>;
  readonly existingCustomIds: ReadonlySet<string>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly canCreateCustom: boolean;
}) {
  const [session, setSession] = useState<{
    readonly mode: TemplateDialogMode;
    readonly id: number;
  } | null>(null);
  const sessions = useRef(0);
  const open = (mode: TemplateDialogMode) => setSession({ mode, id: ++sessions.current });

  const dialog = (
    <Dialog
      open={session !== null}
      onOpenChange={(next) => {
        if (!next) setSession(null);
      }}
    >
      <DialogPopup className="max-w-2xl">
        {session === null ? null : (
          <TemplateEditorForm
            key={session.id}
            mode={session.mode}
            environmentId={options.environmentId}
            allTemplates={options.allTemplates}
            existingCustomIds={options.existingCustomIds}
            configuredMcpServerNames={options.configuredMcpServerNames}
            knownSkillCount={options.knownSkillCount}
            canCreateCustom={options.canCreateCustom}
            onCloneFromInspect={(template) => open({ kind: "clone", source: template })}
            onClose={() => setSession((current) => (current?.id === session.id ? null : current))}
          />
        )}
      </DialogPopup>
    </Dialog>
  );

  return {
    create: () => open({ kind: "create" }),
    clone: (source: EnvironmentTemplate) => open({ kind: "clone", source }),
    saveAsRole: (source: EnvironmentTemplate, role: ThreadRoleSeed) =>
      open({ kind: "clone", source, role }),
    edit: (template: EnvironmentTemplate) => open({ kind: "edit", template }),
    inspect: (template: EnvironmentTemplate) => open({ kind: "inspect", template }),
    dialog,
  };
}

function initialDraft(
  mode: TemplateDialogMode,
  existingCustomIds: ReadonlySet<string>,
  resolve: ReturnType<typeof useMessages>,
): TemplateEditorDraft {
  switch (mode.kind) {
    case "create":
      return createBlankTemplateDraft(existingCustomIds);
    case "clone":
      return createClonedTemplateDraft(mode.source, existingCustomIds, resolve);
    case "edit":
    case "inspect":
      return draftFromTemplate(mode.template);
  }
}

function TemplateEditorForm({
  mode,
  environmentId,
  allTemplates,
  existingCustomIds,
  configuredMcpServerNames,
  knownSkillCount,
  canCreateCustom,
  onCloneFromInspect,
  onClose,
}: {
  readonly mode: TemplateDialogMode;
  readonly environmentId: EnvironmentId;
  readonly allTemplates: ReadonlyArray<EnvironmentTemplate>;
  readonly existingCustomIds: ReadonlySet<string>;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  readonly canCreateCustom: boolean;
  readonly onCloneFromInspect: (template: EnvironmentTemplate) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const readOnly = mode.kind === "inspect";
  const isEditingExisting = mode.kind === "edit";
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const registry = useContext(RegistryContext);
  const [draft, setDraft] = useState(() => initialDraft(mode, existingCustomIds, m));
  const [customMcpInput, setCustomMcpInput] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const liveTemplate = templateFromDraft(draft);
  const naming = resolveTemplateTitlePreview({ template: liveTemplate });
  const roleDefaults =
    draft.hierarchyRole && CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS[draft.hierarchyRole];
  const liveBudget = estimateTemplateStartupBudget({
    template: liveTemplate,
    configuredMcpServerNames,
    knownSkillCount,
  });
  const liveBudgetLabel = formatTemplateBudget(liveBudget, m);

  const problem =
    !readOnly && attempted
      ? validateTemplateDraft(draft, existingCustomIds, isEditingExisting ? "edit" : "create")
      : undefined;

  const update = (patch: Partial<TemplateEditorDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));

  const handleNameChange = (name: string) => {
    setDraft((current) => ({
      ...current,
      name,
      ...(!isEditingExisting && !current.idManuallyEdited
        ? { id: suggestCustomTemplateId(name || "custom-template", existingCustomIds) }
        : {}),
    }));
  };

  const handleModeChange = (nextMode: EnvironmentTemplateMode) => {
    setDraft((current) => {
      if (current.mode === nextMode) return current;
      // Preserve explicit visibility picks while switching omitted fallback semantics cleanly.
      const nextToolkits = resolveTemplateToolkitVisibility({
        mode: nextMode,
        devaToolkits: nextMode === "inherit" ? {} : current.devaToolkits,
      });
      return {
        ...current,
        mode: nextMode,
        devaToolkits: nextToolkits,
      };
    });
  };

  const setToolkitVisibility = (toolkitId: DevaToolkitId, visibility: DevaToolkitVisibility) => {
    setDraft((current) => ({
      ...current,
      devaToolkits: {
        ...current.devaToolkits,
        [toolkitId]: visibility,
      },
    }));
  };

  const toggleMcpServer = (serverName: string, checked: boolean) => {
    setDraft((current) => {
      const next = checked
        ? current.mcpServers.includes(serverName)
          ? current.mcpServers
          : [...current.mcpServers, serverName]
        : current.mcpServers.filter((name) => name !== serverName);
      return { ...current, mcpServers: next };
    });
  };

  const addCustomMcpServer = () => {
    const trimmed = customMcpInput.trim();
    if (trimmed.length === 0) return;
    if (!isValidMcpServerName(trimmed)) {
      toastManager.add({
        type: "error",
        title: gt`Invalid MCP server name`,
        description: gt`Use lowercase letters, digits, hyphens, or underscores starting with a letter (deva-code is reserved).`,
      });
      return;
    }
    toggleMcpServer(trimmed, true);
    setCustomMcpInput("");
  };

  const toggleExplicitChildTemplate = (templateId: string, checked: boolean) => {
    setDraft((current) => {
      const next = checked
        ? current.explicitChildTemplateIds.includes(templateId)
          ? current.explicitChildTemplateIds
          : [...current.explicitChildTemplateIds, templateId]
        : current.explicitChildTemplateIds.filter((id) => id !== templateId);
      return { ...current, explicitChildTemplateIds: next };
    });
  };

  const submit = async () => {
    if (readOnly) return;
    setAttempted(true);
    const validation = validateTemplateDraft(
      draft,
      existingCustomIds,
      isEditingExisting ? "edit" : "create",
    );
    if (validation !== undefined) return;
    const nextTemplate = templateFromDraft(draft);
    const seed = mode.kind === "clone" ? mode.role : undefined;
    const role = seed && { ...seed, id: nextTemplate.id, name: nextTemplate.name };
    if (role !== undefined && !isRoleDefinition(role)) {
      setFailure(
        gt`Use a role ID with letters, digits and hyphens, and a role prompt of up to 8,000 characters.`,
      );
      return;
    }
    // The patch replaces the whole list of custom roles, so it needs the list of this server now.
    const settings = registry.get(serverEnvironment.settingsValueAtom(environmentId));
    if (role !== undefined && settings === null) {
      setFailure(
        gt`The settings of this machine are not loaded yet. Nothing was saved. Try again in a moment.`,
      );
      return;
    }
    const customRoles = settings?.threadCustomRoles ?? [];
    if (
      role !== undefined &&
      (customRoles.some(({ id }) => id === role.id) || settings?.environmentTemplates[role.id])
    ) {
      setFailure(gt`A custom role with this ID already exists. Choose a different ID.`);
      return;
    }
    setSaving(true);
    setFailure(null);
    const result = await save({
      environmentId,
      input: {
        patch: {
          environmentTemplates: {
            [nextTemplate.id]: nextTemplate,
          },
          ...(role === undefined ? {} : { threadCustomRoles: [...customRoles, role] }),
        },
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      setFailure(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    onClose();
    toastManager.add({
      type: "success",
      title: isEditingExisting
        ? gt`Saved role ${{ name: nextTemplate.name }}`
        : gt`Created role ${{ name: nextTemplate.name }}`,
    });
  };

  const extraMcpNames = draft.mcpServers.filter((name) => !configuredMcpServerNames.includes(name));
  const allSelectableMcpNames = [...configuredMcpServerNames, ...extraMcpNames];
  const showSuppressionCallout = draft.suppressNativeMcps || !draft.includeNativeSkills;

  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2 pe-8">
          <DialogTitle>
            {mode.kind === "create"
              ? gt`Create role`
              : mode.kind === "clone"
                ? mode.role
                  ? gt`Save as my own role`
                  : gt`Clone ${{ name: mode.source.name }}`
                : mode.kind === "edit"
                  ? gt`Edit ${{ name: mode.template.name }}`
                  : mode.template.name}
          </DialogTitle>
          <Badge variant="outline" size="default">
            {liveBudgetLabel}
          </Badge>
        </div>
        <DialogDescription>
          {readOnly ? (
            <T>
              Built-in roles cannot change. Read their settings here or clone one to a custom role.
            </T>
          ) : mode.kind === "clone" && mode.role ? (
            <T>
              The new role takes the role prompt and the permissions of this thread. Choose its
              tools and skills here.
            </T>
          ) : (
            <T>
              Control which Deva toolkits, MCP servers, skills, and child roles sessions using this
              role receive.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          className="grid gap-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={<T>Name</T>} problem={problem?.field === "name" ? problem : undefined}>
              <Input
                value={draft.name}
                disabled={readOnly}
                placeholder={gt`e.g. Security reviewer`}
                autoComplete="off"
                aria-invalid={problem?.field === "name"}
                onChange={(event) => handleNameChange(event.target.value)}
              />
            </Field>
            <Field label={<T>Role ID</T>} problem={problem?.field === "id" ? problem : undefined}>
              <Input
                value={draft.id}
                disabled={readOnly || isEditingExisting}
                autoComplete="off"
                spellCheck={false}
                placeholder="security-reviewer"
                aria-invalid={problem?.field === "id"}
                onChange={(event) => update({ id: event.target.value, idManuallyEdited: true })}
              />
            </Field>
          </div>

          <Field
            label={<T>Description</T>}
            problem={problem?.field === "description" ? problem : undefined}
          >
            <Textarea
              value={draft.description}
              disabled={readOnly}
              rows={2}
              placeholder={gt`What kind of work this role is for`}
              aria-invalid={problem?.field === "description"}
              onChange={(event) => update({ description: event.target.value })}
            />
          </Field>

          <fieldset className="grid gap-3">
            <legend className="mb-2 text-sm font-medium">
              <T>Thread naming</T>
            </legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label render={<span />}>
                  <T>Default hierarchy role</T>
                </Label>
                <Select
                  disabled={readOnly}
                  value={draft.hierarchyRole ?? "__none__"}
                  onValueChange={(next) =>
                    update({
                      hierarchyRole:
                        TEMPLATE_HIERARCHY_ROLE_OPTIONS.find((option) => option.value === next)
                          ?.value ?? null,
                    })
                  }
                >
                  <SelectTrigger size="sm" aria-label={gt`Default hierarchy role`}>
                    <SelectValue>
                      {m(
                        TEMPLATE_HIERARCHY_ROLE_OPTIONS.find(
                          (option) => option.value === draft.hierarchyRole,
                        )?.label ?? msg("None"),
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__none__">
                      <T>None</T>
                    </SelectItem>
                    {TEMPLATE_HIERARCHY_ROLE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {m(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Field
                label={
                  <span id={`${formId}-prefix`}>
                    <T>Title prefix</T>
                  </span>
                }
                problem={problem?.field === "titlePrefix" ? problem : undefined}
              >
                <Input
                  disabled={readOnly}
                  placeholder={roleDefaults?.titlePrefix ?? ""}
                  aria-labelledby={`${formId}-prefix`}
                  value={draft.titlePrefix}
                  aria-invalid={problem?.field === "titlePrefix"}
                  onChange={(event) => update({ titlePrefix: event.target.value })}
                />
              </Field>
            </div>
            <Field
              label={
                <span id={`${formId}-pattern`}>
                  <T>Title pattern</T>
                </span>
              }
              problem={problem?.field === "titlePattern" ? problem : undefined}
            >
              <Input
                disabled={readOnly}
                placeholder={
                  roleDefaults?.titlePattern ??
                  CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.build?.titlePattern
                }
                aria-labelledby={`${formId}-pattern`}
                value={draft.titlePattern}
                aria-invalid={problem?.field === "titlePattern"}
                onChange={(event) => update({ titlePattern: event.target.value })}
              />
            </Field>
            {naming.preview ? (
              <p className="break-words text-xs text-muted-foreground">{gt`Title preview: ${{ title: naming.preview }}`}</p>
            ) : null}
          </fieldset>
          <Field
            label={<T>Starter prompt</T>}
            problem={problem?.field === "starterPrompt" ? problem : undefined}
          >
            <Textarea
              value={draft.starterPrompt}
              disabled={readOnly}
              rows={4}
              placeholder={gt`Optional guidance for how threads using this role should begin`}
              aria-invalid={problem?.field === "starterPrompt"}
              onChange={(event) => update({ starterPrompt: event.target.value })}
            />
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                <T>
                  Advisory context added to the first turn of a thread. It never changes tools,
                  skills, or permissions.
                </T>
              </p>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {gt`${{ count: draft.starterPrompt.trim().length.toLocaleString() }} / ${{ max: ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS.toLocaleString() }}`}
              </span>
            </div>
          </Field>

          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <Label render={<span />}>
                  <T>Capability mode</T>
                </Label>
                <p className="text-xs text-muted-foreground">
                  {draft.mode === "allowlist" ? (
                    <T>
                      Default-deny: only the toolkits, MCP servers, and skills explicitly listed
                      below are exposed.
                    </T>
                  ) : (
                    <T>
                      Inherits all configured MCP servers, deferred Deva toolkits, and native
                      skills.
                    </T>
                  )}
                </p>
              </div>
              <ToggleGroup
                aria-label={gt`Capability mode`}
                disabled={readOnly}
                value={[draft.mode]}
                onValueChange={(values) => {
                  const nextMode = values[0];
                  if (nextMode === "allowlist" || nextMode === "inherit") {
                    handleModeChange(nextMode);
                  }
                }}
              >
                <ToggleGroupItem value="allowlist">
                  <T>Allowlist</T>
                </ToggleGroupItem>
                <ToggleGroupItem value="inherit">
                  <T>Inherit</T>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>

          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label render={<span />}>
                <T>Deva toolkits</T>
              </Label>
              <span className="text-xs text-muted-foreground">
                {gt`${{ eager: liveBudget.eagerToolkitCount }} eager · ${{ deferred: liveBudget.deferredToolkitCount }} deferred · ${{ hidden: liveBudget.hiddenToolkitCount }} hidden`}
              </span>
            </div>
            {draft.mode === "inherit" ? (
              <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                <T>
                  In Inherit mode, every Deva toolkit stays available on demand (deferred) unless
                  you switch to Allowlist mode.
                </T>
              </p>
            ) : (
              <div className="divide-y divide-border/50 rounded-lg border border-border/60">
                {DEVA_TOOLKIT_META.map((toolkit) => {
                  const visibility = draft.devaToolkits[toolkit.id];
                  return (
                    <div
                      key={toolkit.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                          <span>{m(toolkit.label)}</span>
                          <span className="text-xs font-normal text-muted-foreground">
                            ({toolkit.toolCount})
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">{m(toolkit.description)}</p>
                      </div>
                      <div className="w-32 shrink-0">
                        <Select
                          disabled={readOnly}
                          value={visibility}
                          onValueChange={(next) => {
                            if (next === "eager" || next === "deferred" || next === "hidden") {
                              setToolkitVisibility(toolkit.id, next);
                            }
                          }}
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={gt`${{ toolkit: m(toolkit.label) }} visibility`}
                          >
                            <SelectValue>{toolkitVisibilityLabel(visibility, m)}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="eager">
                              <T context="toolkit visibility">Eager</T>
                            </SelectItem>
                            <SelectItem value="deferred">
                              <T context="toolkit visibility">Deferred</T>
                            </SelectItem>
                            <SelectItem value="hidden">
                              <T context="toolkit visibility">Hidden</T>
                            </SelectItem>
                          </SelectPopup>
                        </Select>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label render={<span />}>
                <T>Allowed MCP servers</T>
              </Label>
              <span className="text-xs text-muted-foreground">
                {draft.mode === "inherit"
                  ? gt`All ${{ count: configuredMcpServerNames.length }} configured`
                  : gt`${{ count: draft.mcpServers.length }} selected`}
              </span>
            </div>
            {draft.mode === "inherit" ? (
              <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                <T>Inherit mode exposes every enabled MCP server on the environment and project.</T>
              </p>
            ) : (
              <div className="grid gap-2 rounded-lg border border-border/60 p-3">
                {allSelectableMcpNames.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      No MCP servers are configured yet. Add a server name below to pre-allow it.
                    </T>
                  </p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {allSelectableMcpNames.map((serverName) => {
                      const checked = draft.mcpServers.includes(serverName);
                      const isCustomOnly = !configuredMcpServerNames.includes(serverName);
                      return (
                        <div
                          key={serverName}
                          className="flex items-center justify-between gap-2 rounded-md border border-border/50 px-2.5 py-1.5"
                        >
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
                            <Checkbox
                              checked={checked}
                              disabled={readOnly}
                              onCheckedChange={(next) => toggleMcpServer(serverName, Boolean(next))}
                            />
                            <span className="truncate font-mono text-xs">{serverName}</span>
                          </label>
                          {isCustomOnly && !readOnly ? (
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost"
                              aria-label={gt`Remove ${{ server: serverName }}`}
                              onClick={() => toggleMcpServer(serverName, false)}
                            >
                              <XIcon aria-hidden />
                            </Button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
                {readOnly ? null : (
                  <div className="flex items-center gap-2 pt-1">
                    <div className="min-w-0 flex-1">
                      <Input
                        value={customMcpInput}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={gt`Add custom MCP server name`}
                        aria-label={gt`Custom MCP server name`}
                        onChange={(event) => setCustomMcpInput(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            addCustomMcpServer();
                          }
                        }}
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={customMcpInput.trim().length === 0}
                      onClick={addCustomMcpServer}
                    >
                      <PlusIcon aria-hidden />
                      <T>Add</T>
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid gap-3 rounded-lg border border-border/60 p-3">
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label render={<span />}>
                  <T>Include native provider skills</T>
                </Label>
                <p className="text-xs text-muted-foreground">
                  <T>
                    When off, user and workspace skills discovered by the provider CLI are
                    suppressed where supported.
                  </T>
                </p>
              </div>
              <Switch
                checked={draft.includeNativeSkills}
                disabled={readOnly}
                aria-label={gt`Include native provider skills`}
                onCheckedChange={(checked) => update({ includeNativeSkills: checked })}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={<T>Allowed skill names</T>}>
                <Input
                  value={draft.skillAllowlistText}
                  disabled={readOnly}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="test-t3-app, agent-browser"
                  onChange={(event) => update({ skillAllowlistText: event.target.value })}
                />
              </Field>
              <Field label={<T>Allowed skill tags</T>}>
                <Input
                  value={draft.skillTagsText}
                  disabled={readOnly}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={gt`coding, testing`}
                  onChange={(event) => update({ skillTagsText: event.target.value })}
                />
              </Field>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-3">
            <div className="space-y-0.5">
              <Label render={<span />}>
                <T>Suppress native provider MCP servers</T>
              </Label>
              <p className="text-xs text-muted-foreground">
                <T>
                  Block MCP servers configured outside Deva Code (such as ~/.claude or config.toml)
                  where the provider supports suppression.
                </T>
              </p>
            </div>
            <Switch
              checked={draft.suppressNativeMcps}
              disabled={readOnly}
              aria-label={gt`Suppress native provider MCP servers`}
              onCheckedChange={(checked) => update({ suppressNativeMcps: checked })}
            />
          </div>

          {showSuppressionCallout ? <ProviderSuppressionParityCallout /> : null}

          <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-3">
            <div className="space-y-0.5">
              <Label render={<span />}>
                <T>Extended workspace tools</T>
              </Label>
              <p className="text-xs text-muted-foreground">
                <T>
                  Show tools for project create and delete, theme, environment preferences, MCP
                  server settings, and attachment upload. Only toolkits this role enables show them.
                  Project and environment changes still require full access.
                </T>
              </p>
            </div>
            <Switch
              checked={draft.extendedTools}
              disabled={readOnly}
              aria-label={gt`Extended workspace tools`}
              onCheckedChange={(checked) => update({ extendedTools: checked })}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label render={<span />}>
                <T>Child role spawning</T>
              </Label>
              <Select
                disabled={readOnly}
                value={draft.childPolicyKind}
                onValueChange={(next) => {
                  if (next === "attenuated" || next === "all" || next === "explicit") {
                    update({ childPolicyKind: next });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Child role spawning`}>
                  <SelectValue>{childPolicyLabel(draft.childPolicyKind, m)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="attenuated">
                    <T>Attenuated only (same or narrower)</T>
                  </SelectItem>
                  <SelectItem value="all">
                    <T>All roles</T>
                  </SelectItem>
                  <SelectItem value="explicit">
                    <T>Explicit role list</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            </div>

            <div className="grid gap-2">
              <Label render={<span />}>
                <T>Default role</T>
              </Label>
              <Select
                disabled={readOnly}
                value={draft.defaultRole ?? "__none__"}
                onValueChange={(next) => {
                  if (next === "__none__") {
                    update({ defaultRole: null });
                    return;
                  }
                  const match = TEMPLATE_ROLE_OPTIONS.find((option) => option.value === next);
                  if (match) update({ defaultRole: match.value });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Default role`}>
                  <SelectValue>
                    {draft.defaultRole === null ? gt`None` : roleLabel(draft.defaultRole, m)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="__none__">
                    <T>None</T>
                  </SelectItem>
                  {TEMPLATE_ROLE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {m(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>

          {draft.childPolicyKind === "explicit" ? (
            <div className="grid gap-2 rounded-lg border border-border/60 p-3">
              <Label render={<span />}>
                <T>Allowed child roles</T>
              </Label>
              <div className="grid gap-2 sm:grid-cols-2">
                {allTemplates.map((candidate) => (
                  <label
                    key={candidate.id}
                    className="flex cursor-pointer items-center gap-2 rounded-md border border-border/50 px-2.5 py-1.5 text-sm"
                  >
                    <Checkbox
                      checked={draft.explicitChildTemplateIds.includes(candidate.id)}
                      disabled={readOnly}
                      onCheckedChange={(checked) =>
                        toggleExplicitChildTemplate(candidate.id, Boolean(checked))
                      }
                    />
                    <span className="truncate font-medium">{candidate.name}</span>
                    <span className="ms-auto font-mono text-xs text-muted-foreground">
                      {candidate.id}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          {failure ? (
            <p role="alert" className="text-xs text-destructive">
              {failure}
            </p>
          ) : null}
        </form>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
          {readOnly ? <T>Close</T> : <T>Cancel</T>}
        </Button>
        {readOnly ? (
          canCreateCustom ? (
            <Button type="button" onClick={() => onCloneFromInspect(mode.template)}>
              <CopyIcon aria-hidden />
              <T>Clone to custom role</T>
            </Button>
          ) : null
        ) : (
          <Button type="submit" form={formId} disabled={saving}>
            {saving && <Spinner size="sm" />}
            {isEditingExisting ? <T>Save changes</T> : <T>Create role</T>}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function ProviderSuppressionParityCallout() {
  const m = useMessages();
  return (
    <div className="grid gap-2.5 rounded-lg border border-border/70 bg-muted/30 p-3">
      <div className="flex items-start gap-2">
        <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="space-y-0.5">
          <h4 className="text-xs font-semibold text-foreground">
            <T>Provider native suppression parity</T>
          </h4>
          <p className="text-xs text-muted-foreground">
            <T>
              Deva toolkits and Deva-managed MCP servers are always enforced server-side. Native CLI
              suppression varies by provider:
            </T>
          </p>
        </div>
      </div>
      <div className="divide-y divide-border/50 rounded-md border border-border/50 bg-background">
        {PROVIDER_SUPPRESSION_ORDER.map((driverKey) => {
          const entry = PROVIDER_TEMPLATE_SUPPRESSION_MATRIX[driverKey];
          return (
            <div key={driverKey} className="grid gap-1 px-2.5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">{entry.label}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-2xs text-muted-foreground">
                    <T>MCPs</T>
                  </span>
                  <SuppressionSupportBadge support={entry.nativeMcps} resolve={m} />
                  <span className="text-2xs text-muted-foreground">
                    <T>Skills</T>
                  </span>
                  <SuppressionSupportBadge support={entry.nativeSkills} resolve={m} />
                </div>
              </div>
              <p className="text-2xs leading-relaxed text-muted-foreground">{entry.summary}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const SUPPRESSION_LABEL_ENFORCED = msg("Enforced");
const SUPPRESSION_LABEL_PARTIAL = msg("Partial");
const SUPPRESSION_LABEL_ADVISORY = msg("Advisory");
const TOOLKIT_VISIBILITY_EAGER = msg({ context: "toolkit visibility" })`Eager`;
const TOOLKIT_VISIBILITY_DEFERRED = msg({ context: "toolkit visibility" })`Deferred`;
const TOOLKIT_VISIBILITY_HIDDEN = msg({ context: "toolkit visibility" })`Hidden`;
const CHILD_POLICY_ATTENUATED = msg("Attenuated only");
const CHILD_POLICY_ALL = msg("All roles");
const CHILD_POLICY_EXPLICIT = msg("Explicit role list");

function SuppressionSupportBadge({
  support,
  resolve,
}: {
  readonly support: ProviderSuppressionSupport;
  readonly resolve: ReturnType<typeof useMessages>;
}) {
  const variant =
    support === "enforced" ? "success" : support === "partial" ? "warning" : "secondary";
  const label =
    support === "enforced"
      ? resolve(SUPPRESSION_LABEL_ENFORCED)
      : support === "partial"
        ? resolve(SUPPRESSION_LABEL_PARTIAL)
        : resolve(SUPPRESSION_LABEL_ADVISORY);
  return (
    <Badge variant={variant} size="sm">
      {label}
    </Badge>
  );
}

function Field({
  label,
  problem,
  children,
}: {
  readonly label: ReactNode;
  readonly problem?: TemplateDraftProblem | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <Label render={<span />}>{label}</Label>
      {children}
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          <ProblemMessage problem={problem} />
        </p>
      ) : null}
    </div>
  );
}

function ProblemMessage({ problem }: { readonly problem: TemplateDraftProblem }) {
  if (problem.field === "name") {
    return problem.reason === "empty" ? (
      <T>Enter a role name.</T>
    ) : (
      <T>Role name must be 80 characters or fewer.</T>
    );
  }
  if (problem.field === "description") {
    return <T>Description must be 500 characters or fewer.</T>;
  }
  if (problem.field === "titlePrefix") return <T>Title prefix must be 32 characters or fewer.</T>;
  if (problem.field === "titlePattern")
    return <T>Title pattern must be 120 characters or fewer.</T>;
  if (problem.field === "starterPrompt") {
    return <T>Starter prompt must be 2,000 characters or fewer.</T>;
  }
  switch (problem.reason) {
    case "empty":
      return <T>Enter a role ID.</T>;
    case "invalid-format":
      return (
        <T>
          Use 1–48 lowercase letters, numbers, hyphens, or underscores, starting with a letter or
          number.
        </T>
      );
    case "built-in":
      return <T>That ID is reserved for a built-in role. Choose a different ID.</T>;
    case "duplicate":
      return (
        <T>
          A custom role with this ID already exists. Choose a different ID or edit the existing one.
        </T>
      );
  }
}

function toolkitVisibilityLabel(
  visibility: DevaToolkitVisibility,
  resolve: ReturnType<typeof useMessages>,
): string {
  switch (visibility) {
    case "eager":
      return resolve(TOOLKIT_VISIBILITY_EAGER);
    case "deferred":
      return resolve(TOOLKIT_VISIBILITY_DEFERRED);
    case "hidden":
      return resolve(TOOLKIT_VISIBILITY_HIDDEN);
  }
}

function childPolicyLabel(
  kind: ChildTemplatesPolicyKind,
  resolve: ReturnType<typeof useMessages>,
): string {
  switch (kind) {
    case "attenuated":
      return resolve(CHILD_POLICY_ATTENUATED);
    case "all":
      return resolve(CHILD_POLICY_ALL);
    case "explicit":
      return resolve(CHILD_POLICY_EXPLICIT);
  }
}

function roleLabel(role: EnvironmentTemplateRole, resolve: ReturnType<typeof useMessages>): string {
  const match = TEMPLATE_ROLE_OPTIONS.find((option) => option.value === role);
  return match ? resolve(match.label) : role;
}

export function TemplateBudgetDescription({
  eager,
  deferred,
  hidden,
}: {
  readonly eager: number;
  readonly deferred: number;
  readonly hidden: number;
}) {
  return (
    <T>
      Toolkits: <Var>{eager}</Var> eager, <Var>{deferred}</Var> deferred, <Var>{hidden}</Var> hidden
    </T>
  );
}

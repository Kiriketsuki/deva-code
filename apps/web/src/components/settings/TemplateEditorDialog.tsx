import {
  initialRolePermissions,
  initialRoleTools,
  listBuiltInRoles,
  listOwnRoles,
  planRoleSave,
  type BuiltInRole,
  type OwnRole,
  type RolePermissions,
} from "@deva/client-runtime/state/constitution-settings";
import { makeNewRoleId } from "@deva/client-runtime/state/thread-governance";
import {
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  McpServerName,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  resolveEffectiveAuthority,
  type DevaToolkitId,
  type DevaToolkitVisibility,
  type EnvironmentId,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
  type EnvironmentTemplateMode,
  type EnvironmentTemplateRole,
  type ProviderSuppressionSupport,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@deva/contracts";
import {
  resolveTemplateTitlePreview,
  CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS,
  estimateTemplateStartupBudget,
  listEnvironmentTemplates,
  resolveTemplateToolkitVisibility,
} from "@deva/shared/environmentTemplates";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import { RegistryContext } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CopyPlusIcon,
  PlusIcon,
  ShieldAlertIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useContext, useId, useRef, useState } from "react";

import { cn, randomUUID } from "../../lib/utils";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { RolePermissionMarks } from "../chat/RolePermissionMarks";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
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
import { DeleteRoleQuestion } from "./DeleteRoleQuestion";
import { RolePermissionFields, RolePromptField } from "./RolePermissionFields";
import {
  DEVA_TOOLKIT_META,
  PROVIDER_SUPPRESSION_ORDER,
  TEMPLATE_HIERARCHY_ROLE_OPTIONS,
  TEMPLATE_ROLE_OPTIONS,
  createBlankTemplateDraft,
  createClonedTemplateDraft,
  draftFromTemplate,
  parseTokenList,
  templateFromDraft,
  validateTemplateDraft,
  type ChildTemplatesPolicyKind,
  type TemplateDraftProblem,
  type TemplateEditorDraft,
} from "./templatesSettings.logic";

const isValidMcpServerName = Schema.is(McpServerName);
const MAX_ROLE_PROMPT_CHARS = 8_000;

type RoleDialogMode =
  | { readonly kind: "create" }
  /** A new role with the tools and the permissions of another role or of a thread. */
  | {
      readonly kind: "copy";
      readonly source: EnvironmentTemplate;
      readonly permissions: RolePermissions;
    }
  | { readonly kind: "own"; readonly role: OwnRole }
  | { readonly kind: "builtIn"; readonly role: BuiltInRole };

interface RoleDialogOptions {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
  readonly configuredMcpServerNames: ReadonlyArray<string>;
  readonly knownSkillCount: number;
  /** Why nobody can change the own roles here, or undefined when a person can. */
  readonly lockedReason: string | undefined;
  /** The same for the prompts of the built-in roles, which have their own lock. */
  readonly promptLockedReason: string | undefined;
}

const ownTools = (role: OwnRole) =>
  role.tools ?? (role.permissions ? initialRoleTools(role.permissions) : undefined);
const ownPermissions = (role: OwnRole): RolePermissions | undefined =>
  role.permissions ?? (role.tools ? initialRolePermissions(role.tools) : undefined);

export function useTemplateEditorDialog(options: RoleDialogOptions) {
  const [session, setSession] = useState<{
    readonly mode: RoleDialogMode;
    readonly id: number;
  } | null>(null);
  const sessions = useRef(0);
  const open = (mode: RoleDialogMode) => setSession({ mode, id: ++sessions.current });
  const copy = (source: EnvironmentTemplate, permissions: RolePermissions) =>
    open({ kind: "copy", source, permissions });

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
            {...options}
            mode={session.mode}
            onCopy={copy}
            onClose={() => setSession((current) => (current?.id === session.id ? null : current))}
          />
        )}
      </DialogPopup>
    </Dialog>
  );

  return {
    create: () => open({ kind: "create" }),
    copy,
    openBuiltIn: (role: BuiltInRole) => open({ kind: "builtIn", role }),
    openOwn: (role: OwnRole) => open({ kind: "own", role }),
    copyOwn: (role: OwnRole) => {
      const source = ownTools(role);
      const permissions = ownPermissions(role);
      if (source && permissions) copy(source, permissions);
    },
    openTemplate: (id: EnvironmentTemplateId) => {
      const own = listOwnRoles(options.settings).find((role) => role.tools?.id === id);
      const builtIn = listBuiltInRoles(options.settings).find((role) => role.template.id === id);
      if (own) open({ kind: "own", role: own });
      else if (builtIn) open({ kind: "builtIn", role: builtIn });
    },
    dialog,
  };
}

const NEW_ROLE_PERMISSIONS: RolePermissions = { baseRole: "worker", deny: [], prompt: "" };

function initialDraft(
  mode: RoleDialogMode,
  resolve: ReturnType<typeof useMessages>,
): TemplateEditorDraft {
  if (mode.kind === "copy") return createClonedTemplateDraft(mode.source, resolve);
  const tools =
    mode.kind === "own"
      ? ownTools(mode.role)
      : mode.kind === "builtIn"
        ? mode.role.template
        : undefined;
  return tools ? draftFromTemplate(tools) : createBlankTemplateDraft();
}

function initialPermissions(mode: RoleDialogMode): RolePermissions {
  if (mode.kind === "copy") return mode.permissions;
  if (mode.kind === "builtIn") {
    return { baseRole: mode.role.baseRole, deny: [], prompt: mode.role.prompt };
  }
  return (mode.kind === "own" ? ownPermissions(mode.role) : undefined) ?? NEW_ROLE_PERMISSIONS;
}

function TemplateEditorForm({
  mode,
  environmentId,
  settings,
  configuredMcpServerNames,
  knownSkillCount,
  lockedReason,
  promptLockedReason,
  onCopy,
  onClose,
}: RoleDialogOptions & {
  readonly mode: RoleDialogMode;
  readonly onCopy: (source: EnvironmentTemplate, permissions: RolePermissions) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const builtIn = mode.kind === "builtIn" ? mode.role : null;
  const own = mode.kind === "own" ? mode.role : null;
  // The ID of such a role fits only one of its two records, so only a copy can change it.
  const oldId = own !== null && !own.canComplete;
  const readOnly = builtIn !== null || oldId || lockedReason !== undefined;
  const reason = builtIn ? promptLockedReason : lockedReason;
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const registry = useContext(RegistryContext);
  const [draft, setDraft] = useState(() => initialDraft(mode, m));
  const [permissions, setPermissions] = useState(() => initialPermissions(mode));
  const [customMcpInput, setCustomMcpInput] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [openParts, setOpenParts] = useState<ReadonlyArray<string>>([]);
  const [failure, setFailure] = useState<string | null>(null);
  // A save can reach the server while its reply is lost. A retry with the same ID makes no second role.
  const [newRoleId, setNewRoleId] = useState<string | null>(null);
  // Once the new role arrived here, a retry must not bring it back after somebody deleted it.
  const [createdRole, setCreatedRole] = useState<OwnRole | null>(null);
  if (newRoleId !== null && createdRole === null) {
    const arrived = listOwnRoles(settings).find((role) => role.id === newRoleId);
    if (arrived) setCreatedRole(arrived);
  }

  const liveTemplate = templateFromDraft(draft);
  const naming = resolveTemplateTitlePreview({ template: liveTemplate });
  const roleDefaults =
    draft.hierarchyRole && CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS[draft.hierarchyRole];
  const liveBudget = estimateTemplateStartupBudget({
    template: liveTemplate,
    configuredMcpServerNames,
    knownSkillCount,
  });
  const problem = !readOnly && attempted ? validateTemplateDraft(draft) : undefined;
  const canSave = builtIn
    ? reason === undefined && builtIn.hasPrompt && permissions.prompt !== builtIn.prompt
    : !readOnly;
  const sharedWith = builtIn?.hasPrompt
    ? listBuiltInRoles(settings)
        .filter(
          (role) =>
            role.hasPrompt &&
            role.baseRole === builtIn.baseRole &&
            role.template.id !== builtIn.template.id,
        )
        .map((role) => role.template.name)
    : [];

  const update = (patch: Partial<TemplateEditorDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const updatePermissions = (change: Partial<RolePermissions>) =>
    setPermissions((current) => ({ ...current, ...change }));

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

  const planSave = (): ServerSettingsPatch | string => {
    if (permissions.prompt.length > MAX_ROLE_PROMPT_CHARS) {
      return gt`Use a role prompt of up to 8,000 characters. Nothing was saved.`;
    }
    if (builtIn) return { threadRoleDefaultPrompts: { [builtIn.baseRole]: permissions.prompt } };
    // The patch replaces the whole list of own roles, so it needs the list of this server now.
    const id = newRoleId ?? makeNewRoleId(liveTemplate.name, randomUUID());
    if (own === null) setNewRoleId(id);
    const plan = planRoleSave(registry.get(serverEnvironment.settingsValueAtom(environmentId)), {
      role: own ?? createdRole ?? id,
      tools: liveTemplate,
      permissions,
    });
    if ("patch" in plan) return plan.patch;
    if (plan.refused === "not-loaded") {
      return gt`The settings of this machine are not loaded yet. Nothing was saved. Try again in a moment.`;
    }
    return plan.refused === "deleted"
      ? gt`Somebody deleted this role while it was open. Nothing was saved.`
      : gt`The server cannot store this role. Nothing was saved.`;
  };

  const submit = async () => {
    if (!canSave) return;
    setAttempted(true);
    const invalid = builtIn ? undefined : validateTemplateDraft(draft);
    if (invalid !== undefined) {
      if (invalid.field !== "name") setOpenParts([...openParts, "more"]);
      return;
    }
    const patch = planSave();
    if (typeof patch === "string") {
      setFailure(patch);
      return;
    }
    setSaving(true);
    setFailure(null);
    const result = await save({ environmentId, input: { patch } });
    setSaving(false);
    if (result._tag === "Failure") {
      setFailure(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    onClose();
    toastManager.add({
      type: "success",
      title:
        own || builtIn
          ? gt`Saved role ${{ name: liveTemplate.name }}`
          : gt`Created role ${{ name: liveTemplate.name }}`,
    });
  };

  if (deleting && own) {
    return (
      <DeleteRoleQuestion
        environmentId={environmentId}
        role={own}
        onCancel={() => setDeleting(false)}
        onDeleted={onClose}
      />
    );
  }

  const extraMcpNames = draft.mcpServers.filter((name) => !configuredMcpServerNames.includes(name));
  const allSelectableMcpNames = [...configuredMcpServerNames, ...extraMcpNames];
  const toolkitTotal =
    liveBudget.eagerToolkitCount + liveBudget.deferredToolkitCount + liveBudget.hiddenToolkitCount;
  const toolkitCount = toolkitTotal - liveBudget.hiddenToolkitCount;
  const tokens = Number(liveBudget.totalTokens.toPrecision(2)).toLocaleString();
  const skillCount = parseTokenList(draft.skillAllowlistText).length;
  const tagCount = parseTokenList(draft.skillTagsText).length;
  const skillsSummary = [
    skillCount > 0
      ? gt`${plural({ skillCount }, { one: part`${{ skillCount }} skill`, other: part`${{ skillCount }} skills` })}`
      : null,
    tagCount > 0
      ? gt`${plural({ tagCount }, { one: part`${{ tagCount }} tag`, other: part`${{ tagCount }} tags` })}`
      : null,
  ].filter((entry) => entry !== null);
  const partProps = (id: string) => ({
    open: openParts.includes(id),
    onOpenChange: (open: boolean) =>
      setOpenParts(open ? [...openParts, id] : openParts.filter((entry) => entry !== id)),
  });
  const secondaryActions =
    (own || builtIn) && lockedReason === undefined ? (
      <>
        {own ? (
          <Button
            type="button"
            variant="destructive-outline"
            disabled={saving}
            onClick={() => setDeleting(true)}
          >
            <Trash2Icon aria-hidden />
            <T>Delete</T>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={() => onCopy(builtIn?.template ?? liveTemplate, permissions)}
        >
          <CopyPlusIcon aria-hidden />
          {builtIn ? <T>Save as my own role</T> : <T>Make a copy</T>}
        </Button>
      </>
    ) : null;
  const showSuppressionCallout = draft.suppressNativeMcps || !draft.includeNativeSkills;

  return (
    <>
      <DialogHeader>
        <div className="pe-8">
          <DialogTitle>
            {mode.kind === "create"
              ? gt`New role`
              : mode.kind === "copy"
                ? gt`Save as my own role`
                : (own?.name ?? liveTemplate.name)}
          </DialogTitle>
        </div>
        <DialogDescription>
          {builtIn ? (
            templatePickerDescription(builtIn.template, m)
          ) : oldId ? (
            <T>This role has an old ID. Make a copy to change it.</T>
          ) : own?.tools && !own.permissions ? (
            <T>This role has no permissions yet. Check them and save.</T>
          ) : own && !own.tools ? (
            <T>This role has no tools yet. Check them and save.</T>
          ) : mode.kind === "copy" ? (
            <T>The new role starts with the prompt, the permissions and the tools of its source.</T>
          ) : (
            <T>One role sets the prompt, the permissions, the tools and the skills of a thread.</T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          className="grid gap-6"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {reason ? <p className="text-xs text-muted-foreground">{reason}</p> : null}
          {builtIn ? null : (
            <Field label={<T>Name</T>} problem={problem?.field === "name" ? problem : undefined}>
              <Input
                value={draft.name}
                disabled={readOnly}
                placeholder={gt`e.g. Release helper`}
                aria-label={gt`Name`}
                autoComplete="off"
                aria-invalid={problem?.field === "name"}
                onChange={(event) => update({ name: event.target.value })}
              />
            </Field>
          )}
          {builtIn ? (
            <section className="grid gap-2">
              <h3 className="text-sm font-semibold">
                <T>What it may do</T>
              </h3>
              <RolePermissionMarks authority={resolveEffectiveAuthority(builtIn.baseRole)} />
            </section>
          ) : oldId && !own.permissions ? null : (
            <RolePermissionFields
              value={permissions}
              disabled={readOnly}
              onChange={updatePermissions}
            />
          )}
          {oldId && !own.permissions ? null : (
            <RolePromptField
              value={permissions}
              disabled={builtIn ? reason !== undefined : readOnly}
              builtIn={builtIn}
              sharedWith={sharedWith}
              onChange={updatePermissions}
            />
          )}

          <div
            hidden={oldId && !own.tools}
            className="divide-y divide-border/60 border-y border-border/60"
          >
            <FoldedPart
              {...partProps("tools")}
              title={gt`Tools`}
              summary={gt`${{ count: toolkitCount }} of ${{ total: toolkitTotal }} groups, about ${{ tokens }} tokens`}
            >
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
                      In Inherit mode, every Deva toolkit stays available on demand (deferred)
                      unless you switch to Allowlist mode.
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
                            <p className="text-xs text-muted-foreground">
                              {m(toolkit.description)}
                            </p>
                          </div>
                          <div className="w-36 shrink-0">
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
                    <T>
                      Inherit mode exposes every enabled MCP server on the environment and project.
                    </T>
                  </p>
                ) : (
                  <div className="grid gap-2 rounded-lg border border-border/60 p-3">
                    {allSelectableMcpNames.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        <T>
                          No MCP servers are configured yet. Add a server name below to pre-allow
                          it.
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
                                  onCheckedChange={(next) =>
                                    toggleMcpServer(serverName, Boolean(next))
                                  }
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
            </FoldedPart>

            <FoldedPart
              {...partProps("skills")}
              title={gt`Skills`}
              summary={
                draft.mode === "inherit" || draft.includeNativeSkills
                  ? gt`All skills`
                  : skillsSummary.join(", ") || gt`No skills`
              }
            >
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
            </FoldedPart>

            <FoldedPart
              {...partProps("more")}
              title={gt({ context: "heading of the other fields of a role" })`More`}
              summary={gt`Description, starter prompt, titles, child roles`}
            >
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
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Gives a thread its title prefix and pattern while these two fields are
                        empty.
                      </T>
                    </p>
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
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-3">
                <div className="space-y-0.5">
                  <Label render={<span />}>
                    <T>Suppress native provider MCP servers</T>
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Block MCP servers configured outside Deva Code (such as ~/.claude or
                      config.toml) where the provider supports suppression.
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
                      server settings, and attachment upload. Only toolkits this role enables show
                      them. Project and environment changes still require full access.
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
                  <p className="text-xs text-muted-foreground">
                    <T>
                      The kind of work of a delegated task. The fallback after a full quota uses it
                      too.
                    </T>
                  </p>
                </div>
              </div>

              {draft.childPolicyKind === "explicit" ? (
                <div className="grid gap-2 rounded-lg border border-border/60 p-3">
                  <Label render={<span />}>
                    <T>Allowed child roles</T>
                  </Label>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {listEnvironmentTemplates(settings).map((candidate) => (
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
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}
              {own ? (
                <p className="text-xs text-muted-foreground">{gt`Role ID: ${{ id: own.id }}`}</p>
              ) : null}
            </FoldedPart>
          </div>

          {secondaryActions ? (
            <div className="flex flex-wrap gap-2 sm:hidden">{secondaryActions}</div>
          ) : null}
          {failure ? (
            <p role="alert" className="text-xs text-destructive">
              {failure}
            </p>
          ) : null}
        </form>
      </DialogPanel>
      <DialogFooter className="flex-row">
        {secondaryActions ? (
          <div className="me-auto flex gap-2 max-sm:hidden">{secondaryActions}</div>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="max-sm:flex-1"
          disabled={saving}
          onClick={onClose}
        >
          {canSave ? <T>Cancel</T> : <T>Close</T>}
        </Button>
        {(builtIn ? builtIn.hasPrompt && reason === undefined : !readOnly) ? (
          <Button
            type="submit"
            form={formId}
            className="max-sm:flex-1"
            disabled={saving || !canSave}
          >
            {saving && <Spinner size="sm" />}
            <T>Save</T>
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}

/** A part of the dialog that starts closed and says in one line what is in it. */
function FoldedPart({
  title,
  summary,
  open,
  onOpenChange,
  children,
}: {
  readonly title: string;
  readonly summary: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger className="flex min-h-11 w-full items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span className="shrink-0 text-sm font-semibold">{title}</span>
        <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">
          {summary}
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="grid gap-5 pt-2 pb-5">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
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
  return <T>Starter prompt must be 2,000 characters or fewer.</T>;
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

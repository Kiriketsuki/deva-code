import {
  listBuiltInRoles,
  listOwnRoles,
  type OwnRole,
} from "@deva/client-runtime/state/constitution-settings";
import { groupTemplateTiles } from "@deva/client-runtime/state/constitution-role";
import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  resolveEffectiveAuthority,
  type EnvironmentId,
  type GovernanceAuthority,
} from "@deva/contracts";
import {
  listEnvironmentTemplates,
  resolveEnvironmentTemplateById,
} from "@deva/shared/environmentTemplates";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { serverEnvironment } from "../../state/server";
import { renderRoleIcon } from "../chat/RolePicker";
import { formatRoleAuthority, resolveThreadRoleLabel } from "../chat/threadRoleCopy";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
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
import { useRoleLocks } from "./useRoleLocks";
import { useTemplateEditorDialog } from "./TemplateEditorDialog";
import { countKnownProviderSkills } from "./templatesSettings.logic";

/** Links from the time when the roles had a section on the page for rules. */
const EARLIER_TARGETS = {
  roles: "environment-templates",
  "thread-role-prompts": "environment-templates",
  "thread-custom-roles": "custom-environment-templates",
} as const;

/** Settings -> Constitutions: the role for new threads, the built-in roles and the own roles. */
export function TemplatesSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection id="environment-templates" title={gt`Constitutions`}>
          <SettingsRow
            title={<T>No connected environment</T>}
            description={<T>Connect an environment to view and manage its roles.</T>}
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer searchTargetFallbacks={EARLIER_TARGETS}>
      <DefaultRole />
      <RoleSections key={environment.environmentId} environmentId={environment.environmentId} />
    </SettingsPageContainer>
  );
}

function DefaultRole() {
  const gt = useGT();
  const m = useMessages();
  const { scope, targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const canWrite = useScopedSettingsWriteAllowed();
  const differs = useScopedSettingsMixed(["defaultEnvironmentTemplateId"]);
  const roles = listEnvironmentTemplates(settings);
  const current = settings.defaultEnvironmentTemplateId;
  const shown = resolveEnvironmentTemplateById(settings, current) ?? roles[0];
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  // An old own role can have the ID of a built-in role, so the same ID on two machines can name
  // two roles. A machine without the role would start its threads with other tools.
  const everyMachineHas = (id: string) => {
    const role = resolveEnvironmentTemplateById(settings, id);
    return targets.every((target) => {
      const found = resolveEnvironmentTemplateById(target.settings, id);
      return found?.name === role?.name && found?.builtIn === role?.builtIn;
    });
  };
  const offered = roles.filter((role) => everyMachineHas(role.id));
  const mixed = differs || !everyMachineHas(current);

  return (
    <SettingsSection id="default-environment-template" title={gt`New threads start as`} hideTitle>
      <SettingsRow
        title={gt`New threads start as`}
        description={
          <T>You can choose another role for each thread. A project can have its own default.</T>
        }
        serverScoped
        settingKeys={["defaultEnvironmentTemplateId"]}
        mixed={mixed}
        resetAction={
          !projectScoped && canWrite && current !== DEFAULT_ENVIRONMENT_TEMPLATE_ID ? (
            <SettingResetButton
              ariaLabel={gt`Reset the role for new threads to Default`}
              tooltip={gt`Reset to Default`}
              onClick={() =>
                updateSettings({ defaultEnvironmentTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID })
              }
            />
          ) : undefined
        }
        control={
          <Select
            disabled={!canWrite}
            value={mixed ? "__mixed__" : current}
            onValueChange={(next, { reason }) => {
              // The select picks another entry by itself when its present one leaves the list.
              if (reason !== "none" && next && next !== "__mixed__") {
                updateSettings({ defaultEnvironmentTemplateId: next });
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`New threads start as`}>
              <SelectValue>{mixed ? gt`Mixed` : (shown?.name ?? current)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {groupTemplateTiles(offered).map((group) => (
                <SelectGroup key={group.templates[0]!.id}>
                  <SelectGroupLabel>{m(group.title)}</SelectGroupLabel>
                  {group.templates.map((role) => (
                    <SelectItem key={role.id} value={role.id}>
                      {role.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

function RoleSections({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { scope, environment, connectedEnvironments } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const locks = useRoleLocks(environmentId);
  const settings = serverSettings ?? scopedSettings;

  const projectReason =
    scope.kind === "project" || scope.kind === "checkout"
      ? gt`Roles belong to the machine. Select All projects to change them.`
      : undefined;
  const lockedReason = locks.lockedReason ?? projectReason;
  const promptLockedReason = locks.promptLockedReason ?? projectReason;
  const locked = lockedReason !== undefined || serverSettings === null;
  // The default above goes to each selected machine, but the roles are those of one machine.
  const machine = connectedEnvironments.length > 1 ? environment?.label : undefined;

  const editor = useTemplateEditorDialog({
    environmentId,
    settings,
    configuredMcpServerNames: Object.keys(settings.mcpServers),
    knownSkillCount: countKnownProviderSkills(providers),
    lockedReason,
    promptLockedReason,
  });
  const ownRoles = listOwnRoles(settings);
  const builtInRoles = listBuiltInRoles(settings);
  const describeOwn = (role: OwnRole) => {
    if (role.tools && role.permissions) {
      return (
        role.tools.description.trim() ||
        gt`Based on ${{ role: resolveThreadRoleLabel(role.permissions.baseRole, m) }}`
      );
    }
    if (role.canComplete) {
      return role.tools ? gt`This role has no permissions yet.` : gt`This role has no tools yet.`;
    }
    return role.tools
      ? gt`This role has an old ID and cannot get permissions.`
      : gt`This role has an old ID and cannot get tools.`;
  };

  return (
    <>
      <SettingsSection
        id="environment-templates"
        title={machine ? gt`Built-in roles on ${{ machine }}` : gt`Built-in roles`}
        description={promptLockedReason ?? gt`You can change the prompt of a built-in role.`}
      >
        {groupTemplateTiles(builtInRoles.map((role) => role.template)).map((group) => (
          <div key={group.templates[0]!.id} className="py-1.5">
            <h3 className="px-3 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground sm:px-4">
              {m(group.title)}
            </h3>
            {group.templates
              .flatMap((template) => builtInRoles.filter((role) => role.template === template))
              .map((role) => (
                <RoleRow
                  key={role.template.id}
                  id={role.template.id}
                  builtIn
                  name={role.template.name}
                  sentence={templatePickerDescription(role.template, m)}
                  edited={role.edited}
                  authority={resolveEffectiveAuthority(role.baseRole)}
                  onOpen={() => editor.openBuiltIn(role)}
                />
              ))}
          </div>
        ))}
      </SettingsSection>

      <SettingsSection
        id="custom-environment-templates"
        title={machine ? gt`Your roles on ${{ machine }}` : gt`Your roles`}
        description={lockedReason}
        headerAction={
          <Button size="sm" variant="outline" disabled={locked} onClick={editor.create}>
            <PlusIcon aria-hidden />
            <T>New role</T>
          </Button>
        }
      >
        {ownRoles.length === 0 ? (
          <SettingsRow
            title={<T>No roles of your own yet</T>}
            description={<T>Make a new role, or open a built-in role and save it as your own.</T>}
          />
        ) : (
          ownRoles.map((role) => (
            <RoleRow
              key={role.id}
              id={role.id}
              name={role.name}
              sentence={describeOwn(role)}
              authority={
                role.permissions
                  ? resolveEffectiveAuthority(role.permissions.baseRole, role.permissions)
                  : null
              }
              onOpen={() => editor.openOwn(role)}
              action={
                role.tools && role.permissions ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() => (role.canComplete ? editor.openOwn(role) : editor.copyOwn(role))}
                  >
                    {!role.canComplete ? (
                      <T>Make a copy</T>
                    ) : role.tools ? (
                      <T>Set permissions</T>
                    ) : (
                      <T>Add tools</T>
                    )}
                  </Button>
                )
              }
            />
          ))
        )}
      </SettingsSection>

      {editor.dialog}
    </>
  );
}

function RoleRow({
  id,
  builtIn = false,
  name,
  sentence,
  edited = false,
  authority,
  action,
  onOpen,
}: {
  readonly id: string;
  readonly builtIn?: boolean;
  readonly name: string;
  readonly sentence: string;
  readonly edited?: boolean;
  readonly authority: GovernanceAuthority | null;
  readonly action?: ReactNode;
  readonly onOpen: () => void;
}) {
  const m = useMessages();
  return (
    <div
      data-role-row={id}
      className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-4 sm:px-4"
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onOpen}
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
          {renderRoleIcon({ matches: builtIn, template: { id } })}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <span className="truncate">{name}</span>
            {edited ? (
              <Badge size="sm" variant="warning">
                <T context="badge, prompt differs from the shipped default">Edited</T>
              </Badge>
            ) : null}
          </span>
          <span className="block text-xs text-foreground/80">{sentence}</span>
          {authority ? (
            <span className="block text-xs text-muted-foreground">
              {formatRoleAuthority(authority, m)}
            </span>
          ) : null}
        </span>
        {action ? null : (
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>
      {action ? <div className="flex ps-12 sm:ps-0">{action}</div> : null}
    </div>
  );
}

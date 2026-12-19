import {
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  GOVERNANCE_ROLE_IDS,
  RoleDefinition,
  resolveEffectiveAuthority,
  type GovernanceRoleId,
  type RoleDenyCapability,
  type ServerSettings,
} from "@deva/contracts";
import { makeCustomRoleId } from "@deva/client-runtime/state/thread-governance";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { PromptLineDiff } from "../chat/PromptLineDiff";
import {
  formatAuthoritySummary,
  resolveThreadRoleDescription,
  resolveThreadRoleLabel,
} from "../chat/ThreadRolePicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const DENY_CAPABILITIES: ReadonlyArray<RoleDenyCapability> = ["write", "merge", "spawn"];
const isRoleDefinition = Schema.is(RoleDefinition);

export function ThreadRolesSettings() {
  return (
    <>
      <BuiltInRolePrompts />
      <CustomRoles />
    </>
  );
}

function BuiltInRolePrompts() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const overrides = useScopedSettings((settings) => settings.threadRoleDefaultPrompts);
  const updateSettings = useUpdateScopedSettings();
  const { targets } = useSettingsScope();

  return (
    <SettingsRow
      serverScoped
      settingKeys={["threadRoleDefaultPrompts"]}
      {...setting("thread-role-prompts")}
      description={gt`The prompt a new thread of each role starts from. A thread keeps its own copy until you sync it from the default.`}
    >
      <RolePromptsEditor
        overrides={overrides}
        scopeKey={targets.map((target) => target.environmentId).join(",")}
        onChange={(prompts) => updateSettings({ threadRoleDefaultPrompts: prompts })}
      />
    </SettingsRow>
  );
}

/** Edits the five built-in role prompts. `onChange` gets only the roles that changed. */
export function RolePromptsEditor(props: {
  readonly overrides: ServerSettings["threadRoleDefaultPrompts"];
  /** Remounts the text areas when the settings scope changes. */
  readonly scopeKey: string;
  readonly onChange: (prompts: Partial<Record<GovernanceRoleId, string>>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [diffRole, setDiffRole] = useState<GovernanceRoleId | null>(null);

  return (
    <div className="mt-3 flex max-w-2xl flex-col gap-4 pb-3.5">
      {GOVERNANCE_ROLE_IDS.map((roleId) => {
        const shipped = GOVERNANCE_ROLE_DEFAULT_PROMPTS[roleId];
        const current = props.overrides[roleId] ?? shipped;
        const edited = current !== shipped;
        const label = resolveThreadRoleLabel(roleId, m);
        return (
          <div key={roleId} className="flex flex-col gap-1.5" data-role-prompt={roleId}>
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-sm text-foreground">{label}</span>
              {edited ? (
                <Badge size="sm" variant="warning">
                  <T context="badge, prompt differs from the shipped default">Edited</T>
                </Badge>
              ) : null}
              <span className="ml-auto flex items-center gap-1">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-pressed={diffRole === roleId}
                  onClick={() => setDiffRole(diffRole === roleId ? null : roleId)}
                >
                  {gt`Diff vs shipped default`}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!edited}
                  aria-label={gt`Reset ${{ role: label }} prompt to default`}
                  // A settings patch merges records, so a reset writes the shipped text.
                  onClick={() => props.onChange({ [roleId]: shipped })}
                >
                  <RotateCcwIcon aria-hidden />
                  <T>Reset to default</T>
                </Button>
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {resolveThreadRoleDescription(roleId, m)}
            </p>
            <Textarea
              key={`${props.scopeKey}:${roleId}:${current}`}
              aria-label={gt`${{ role: label }} default prompt`}
              rows={3}
              defaultValue={current}
              placeholder={gt`No prompt.`}
              onBlur={(event) => {
                if (event.target.value !== current) {
                  props.onChange({ [roleId]: event.target.value });
                }
              }}
            />
            {diffRole === roleId ? <PromptLineDiff before={shipped} after={current} /> : null}
          </div>
        );
      })}
    </div>
  );
}

function CustomRoles() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const customRoles = useScopedSettings((settings) => settings.threadCustomRoles);
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      serverScoped
      settingKeys={["threadCustomRoles"]}
      {...setting("thread-custom-roles")}
      description={gt`A named role extends one built-in role. Deny toggles can only remove authority, never add it.`}
    >
      <CustomRolesEditor
        roles={customRoles}
        onChange={(next) => updateSettings({ threadCustomRoles: next })}
      />
    </SettingsRow>
  );
}

/** Creates, edits and deletes named custom roles. `onChange` gets the whole new list. */
export function CustomRolesEditor(props: {
  readonly roles: ReadonlyArray<RoleDefinition>;
  readonly onChange: (roles: ReadonlyArray<RoleDefinition>) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const customRoles = props.roles;
  const [name, setName] = useState("");
  const [baseRole, setBaseRole] = useState<GovernanceRoleId>("worker");

  const save = (next: ReadonlyArray<RoleDefinition>) => {
    // The settings decoder drops a bad entry without a word, so refuse it here instead.
    if (next.every(isRoleDefinition)) props.onChange(next);
  };
  const replace = (id: string, change: Partial<RoleDefinition>) =>
    save(customRoles.map((role) => (role.id === id ? { ...role, ...change } : role)));
  const trimmedName = name.trim();

  return (
    <div className="mt-3 flex max-w-2xl flex-col gap-3 pb-3.5">
      {customRoles.map((role) => {
        const inherited = resolveEffectiveAuthority(role.baseRole);
        const effective = resolveEffectiveAuthority(role.baseRole, role);
        return (
          <div
            key={role.id}
            data-custom-role={role.id}
            className="flex flex-col gap-2 rounded-lg border border-border/70 p-3"
          >
            <div className="flex items-center gap-2">
              <Input
                key={`${role.id}:${role.name}`}
                size="sm"
                className="flex-1"
                aria-label={gt`Custom role name`}
                defaultValue={role.name}
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (value.length > 0 && value !== role.name) replace(role.id, { name: value });
                }}
              />
              <Badge size="sm" variant="outline">
                {gt`Extends ${{ role: resolveThreadRoleLabel(role.baseRole, m) }}`}
              </Badge>
              <Button
                size="icon-sm"
                variant="ghost-destructive"
                aria-label={gt`Delete ${{ role: role.name }}`}
                onClick={() => save(customRoles.filter((entry) => entry.id !== role.id))}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground" data-inherited-authority>
              {gt`Inherited: ${{ authority: formatAuthoritySummary(inherited, m) }}`}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {DENY_CAPABILITIES.map((capability) => (
                <label key={capability} className="flex items-center gap-1.5 text-xs">
                  <Switch
                    aria-label={gt`Deny ${{ capability }}`}
                    checked={role.deny.includes(capability)}
                    onCheckedChange={(checked) =>
                      replace(role.id, {
                        deny: checked
                          ? [...role.deny, capability]
                          : role.deny.filter((entry) => entry !== capability),
                      })
                    }
                  />
                  {gt`Deny ${{ capability }}`}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground" data-effective-authority>
              {gt`Effective: ${{ authority: formatAuthoritySummary(effective, m) }}`}
            </p>
            <Textarea
              key={`${role.id}:${role.prompt}`}
              rows={3}
              aria-label={gt`${{ role: role.name }} prompt`}
              defaultValue={role.prompt}
              placeholder={gt`Empty uses the base role's default prompt.`}
              onBlur={(event) => {
                if (event.target.value !== role.prompt) {
                  replace(role.id, { prompt: event.target.value });
                }
              }}
            />
          </div>
        );
      })}
      <div className="flex items-center gap-2">
        <Input
          size="sm"
          className="flex-1"
          value={name}
          aria-label={gt`New custom role name`}
          placeholder={gt`Release Orch`}
          onChange={(event) => setName(event.target.value)}
        />
        <Select
          value={baseRole}
          onValueChange={(next) => {
            if (next !== null) setBaseRole(next);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Base role`} className="w-32">
            <SelectValue>{resolveThreadRoleLabel(baseRole, m)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {GOVERNANCE_ROLE_IDS.map((roleId) => (
              <SelectItem key={roleId} value={roleId}>
                {resolveThreadRoleLabel(roleId, m)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          size="sm"
          variant="outline"
          disabled={trimmedName.length === 0}
          onClick={() => {
            save([
              ...customRoles,
              {
                id: makeCustomRoleId(
                  trimmedName,
                  customRoles.map((role) => role.id),
                ),
                name: trimmedName,
                baseRole,
                deny: [],
                prompt: "",
              },
            ]);
            setName("");
          }}
        >
          <PlusIcon aria-hidden />
          <T>Add custom role</T>
        </Button>
      </div>
    </div>
  );
}

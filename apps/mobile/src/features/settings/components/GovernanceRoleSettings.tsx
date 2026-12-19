import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import {
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  GOVERNANCE_ROLE_IDS,
  RoleDefinition,
  resolveEffectiveAuthority,
  type GovernanceAuthority,
  type GovernanceRoleId,
  type RoleDenyCapability,
  type ServerSettingsPatch,
} from "@deva/contracts";
import {
  computePromptLineDiff,
  makeCustomRoleId,
} from "@deva/client-runtime/state/thread-governance";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

const DENY_CAPABILITIES: ReadonlyArray<RoleDenyCapability> = ["write", "merge", "spawn"];
const isRoleDefinition = Schema.is(RoleDefinition);

const ROLE_LABELS: Record<GovernanceRoleId, string | Msg> = {
  none: msg({ context: "thread role preset, no role selected" })`None`,
  owner: msg({ context: "thread role preset" })`Owner`,
  orch: msg({ context: "thread role preset" })`Orch`,
  worker: msg({ context: "thread role preset" })`Worker`,
  reviewer: msg({ context: "thread role preset" })`Reviewer`,
};

const DIFF_PREFIX = { same: "  ", added: "+ ", removed: "- " } as const;

function useAuthoritySummary() {
  const m = useMessages();
  return (authority: GovernanceAuthority) => {
    const state = (allowed: boolean) => (allowed ? m(msg("allowed")) : m(msg("denied")));
    return m(
      msg`Write ${{ write: state(authority.canWrite) }}, merge ${{ merge: state(authority.canMerge) }}, spawn ${{ spawn: state(authority.canSpawn) }}.`,
    );
  };
}

function PromptDiff(props: { readonly before: string; readonly after: string }) {
  const lines = computePromptLineDiff(props.before, props.after);
  if (lines.every((line) => line.kind === "same")) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>No differences.</T>
      </Text>
    );
  }
  return (
    <View className="gap-0.5 rounded-lg bg-subtle px-2 py-1.5">
      {lines.map((line, index) => (
        <Text
          // Diff lines have no identity beyond their position.
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          className={
            line.kind === "added"
              ? "font-mono text-xs text-success"
              : line.kind === "removed"
                ? "font-mono text-xs text-danger"
                : "font-mono text-xs text-foreground-muted"
          }
        >
          {`${DIFF_PREFIX[line.kind]}${line.text}`}
        </Text>
      ))}
    </View>
  );
}

export function GovernanceRolePromptsSection(props: {
  readonly overrides: Readonly<Partial<Record<GovernanceRoleId, string>>>;
  readonly disabled: boolean;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [diffRole, setDiffRole] = useState<GovernanceRoleId | null>(null);
  // Save on exit too: Android Back hides the keyboard without ending editing.
  const drafts = useRef<Partial<Record<GovernanceRoleId, { text: string; over: string }>>>({});
  const currentPrompt = (roleId: GovernanceRoleId) =>
    props.overrides[roleId] ?? GOVERNANCE_ROLE_DEFAULT_PROMPTS[roleId];
  // Drop a draft typed over an older saved value: the new value has remounted its input.
  const take = (roleId: GovernanceRoleId): Partial<Record<GovernanceRoleId, string>> => {
    const draft = drafts.current[roleId];
    delete drafts.current[roleId];
    if (draft === undefined || draft.over !== currentPrompt(roleId)) return {};
    return draft.text === draft.over ? {} : { [roleId]: draft.text };
  };
  const send = (prompts: Partial<Record<GovernanceRoleId, string>>) => {
    if (Object.keys(prompts).length > 0) props.onChange({ threadRoleDefaultPrompts: prompts });
  };
  const saveDrafts = useEffectEvent(() =>
    send(Object.assign({}, ...GOVERNANCE_ROLE_IDS.map(take))),
  );
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- saves unsent role prompt drafts to server settings when the section unmounts
  useEffect(() => () => saveDrafts(), []);
  return (
    <SettingsSection
      title={gt`Role prompts`}
      footer={gt`A thread keeps its own copy until you sync it from the default.`}
    >
      {GOVERNANCE_ROLE_IDS.map((roleId) => {
        const shipped = GOVERNANCE_ROLE_DEFAULT_PROMPTS[roleId];
        const current = props.overrides[roleId] ?? shipped;
        const edited = current !== shipped;
        const label = m(ROLE_LABELS[roleId]);
        return (
          <View key={roleId} className="gap-2 px-4 py-3">
            <Text className="text-base text-foreground">
              {edited ? gt`${{ role: label }} (edited)` : label}
            </Text>
            <AppTextInput
              key={`${roleId}:${current}`}
              accessibilityLabel={gt`${{ role: label }} default prompt`}
              defaultValue={current}
              placeholder={gt`No prompt.`}
              editable={!props.disabled}
              multiline
              className="min-h-20 rounded-xl px-3 py-2 text-sm text-foreground"
              onChangeText={(text) => {
                drafts.current[roleId] = { text, over: current };
              }}
              onEndEditing={() => send(take(roleId))}
            />
            <View className="flex-row gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={diffRole === roleId ? gt`Hide diff` : gt`Diff vs shipped default`}
                onPress={() => setDiffRole(diffRole === roleId ? null : roleId)}
              />
              <Button
                size="compact"
                tone="secondary"
                label={gt`Reset to default`}
                accessibilityLabel={gt`Reset ${{ role: label }} prompt to default`}
                disabled={props.disabled || !edited}
                // A settings patch merges records, so a reset writes the shipped text.
                onPress={() => props.onChange({ threadRoleDefaultPrompts: { [roleId]: shipped } })}
              />
            </View>
            {diffRole === roleId ? <PromptDiff before={shipped} after={current} /> : null}
          </View>
        );
      })}
    </SettingsSection>
  );
}

export function GovernanceCustomRolesSection(props: {
  readonly roles: ReadonlyArray<RoleDefinition>;
  readonly disabled: boolean;
  readonly onChange: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const summarize = useAuthoritySummary();
  const [name, setName] = useState("");
  const [baseRole, setBaseRole] = useState<GovernanceRoleId>("worker");
  const trimmedName = name.trim();
  const save = (next: ReadonlyArray<RoleDefinition>) => {
    // The settings decoder drops a bad entry without a word, so refuse it here instead.
    if (next.every(isRoleDefinition)) props.onChange({ threadCustomRoles: next });
  };
  const replace = (id: string, change: Partial<RoleDefinition>) =>
    save(props.roles.map((role) => (role.id === id ? { ...role, ...change } : role)));
  // Save on exit too: Android Back hides the keyboard without ending editing.
  type DraftKey = `${string}:${"name" | "prompt"}`;
  const drafts = useRef<Partial<Record<DraftKey, { text: string; over: string }>>>({});
  // Returns the change for one field, or nothing when the saved value moved under the draft.
  const take = (role: RoleDefinition, field: "name" | "prompt"): Partial<RoleDefinition> => {
    const key: DraftKey = `${role.id}:${field}`;
    const draft = drafts.current[key];
    delete drafts.current[key];
    if (draft === undefined || draft.over !== role[field]) return {};
    const text = field === "name" ? draft.text.trim() : draft.text;
    if (text === role[field] || (field === "name" && text.length === 0)) return {};
    return { [field]: text };
  };
  const saveField = (role: RoleDefinition, field: "name" | "prompt") => {
    const change = take(role, field);
    if (Object.keys(change).length > 0) replace(role.id, change);
  };
  const saveDrafts = useEffectEvent(() => {
    if (Object.keys(drafts.current).length === 0) return;
    // One write, because the screen sends the whole list and a second write would race the first.
    save(props.roles.map((role) => ({ ...role, ...take(role, "name"), ...take(role, "prompt") })));
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- saves unsent custom role drafts to server settings when the section unmounts
  useEffect(() => () => saveDrafts(), []);

  return (
    <>
      {props.roles.map((role) => (
        <SettingsSection
          key={role.id}
          title={gt`${{ name: role.name }}, extends ${{ role: m(ROLE_LABELS[role.baseRole]) }}`}
          footer={gt`Effective: ${{ authority: summarize(resolveEffectiveAuthority(role.baseRole, role)) }}`}
        >
          <View className="gap-2 px-4 py-3">
            <Text className="text-sm text-foreground-muted">
              {gt`Inherited: ${{ authority: summarize(resolveEffectiveAuthority(role.baseRole)) }}`}
            </Text>
            <AppTextInput
              key={`${role.id}:name:${role.name}`}
              accessibilityLabel={gt`Custom role name`}
              defaultValue={role.name}
              editable={!props.disabled}
              className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
              onChangeText={(text) => {
                drafts.current[`${role.id}:name`] = { text, over: role.name };
              }}
              onEndEditing={() => saveField(role, "name")}
            />
          </View>
          {DENY_CAPABILITIES.map((capability) => (
            <SettingsSwitchRow
              key={capability}
              label={gt`Deny ${{ capability }}`}
              disabled={props.disabled}
              value={role.deny.includes(capability)}
              onValueChange={(denied) =>
                replace(role.id, {
                  deny: denied
                    ? [...role.deny, capability]
                    : role.deny.filter((entry) => entry !== capability),
                })
              }
            />
          ))}
          <View className="gap-2 px-4 py-3">
            <AppTextInput
              key={`${role.id}:prompt:${role.prompt}`}
              accessibilityLabel={gt`${{ role: role.name }} prompt`}
              defaultValue={role.prompt}
              placeholder={gt`Empty uses the base role's default prompt.`}
              editable={!props.disabled}
              multiline
              className="min-h-20 rounded-xl px-3 py-2 text-sm text-foreground"
              onChangeText={(text) => {
                drafts.current[`${role.id}:prompt`] = { text, over: role.prompt };
              }}
              onEndEditing={() => saveField(role, "prompt")}
            />
            <Button
              size="compact"
              tone="danger"
              label={gt`Delete`}
              accessibilityLabel={gt`Delete ${{ role: role.name }}`}
              disabled={props.disabled}
              onPress={() => save(props.roles.filter((entry) => entry.id !== role.id))}
            />
          </View>
        </SettingsSection>
      ))}
      <SettingsSection
        title={gt`New custom role`}
        footer={gt`A named role extends one built-in role. Deny toggles can only remove authority, never add it.`}
      >
        <View className="px-4 py-3">
          <AppTextInput
            accessibilityLabel={gt`New custom role name`}
            value={name}
            placeholder={gt`Release Orch`}
            editable={!props.disabled}
            className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
            onChangeText={setName}
          />
        </View>
        {GOVERNANCE_ROLE_IDS.map((roleId, index) => (
          <ListChoiceRow
            key={roleId}
            label={m(ROLE_LABELS[roleId])}
            description={summarize(resolveEffectiveAuthority(roleId))}
            selected={baseRole === roleId}
            separated={index > 0}
            disabled={props.disabled}
            onPress={() => setBaseRole(roleId)}
          />
        ))}
        <View className="px-4 py-3">
          <Button
            label={gt`Add custom role`}
            disabled={props.disabled || trimmedName.length === 0}
            onPress={() => {
              save([
                ...props.roles,
                {
                  id: makeCustomRoleId(
                    trimmedName,
                    props.roles.map((role) => role.id),
                  ),
                  name: trimmedName,
                  baseRole,
                  deny: [],
                  prompt: "",
                },
              ]);
              setName("");
            }}
          />
        </View>
      </SettingsSection>
    </>
  );
}

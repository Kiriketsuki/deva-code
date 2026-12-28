import {
  resolveThreadRoleDescription,
  ROLE_LABELS,
} from "@deva/client-runtime/state/constitution-role";
import type {
  BuiltInRole,
  RolePermissions,
} from "@deva/client-runtime/state/constitution-settings";
import { computePromptLineDiff } from "@deva/client-runtime/state/thread-governance";
import {
  GOVERNANCE_ROLE_IDS,
  resolveEffectiveAuthority,
  type RoleDenyCapability,
} from "@deva/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { RoleChoiceRow, RoleInputRow, RoleNote } from "./RoleFormRows";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

interface RolePermissionPartProps {
  readonly value: RolePermissions;
  readonly disabled: boolean;
  readonly onChange: (change: Partial<RolePermissions>) => void;
}

/** The base role of an own role, and the rights that it keeps. A switch never adds a right. */
export function RolePermissionPart({ value, disabled, onChange }: RolePermissionPartProps) {
  const gt = useGT();
  const m = useMessages();
  const { baseRole, deny } = value;
  const base = resolveEffectiveAuthority(baseRole);
  const role = m(ROLE_LABELS[baseRole]);
  const rights: ReadonlyArray<readonly [RoleDenyCapability, string, boolean]> = [
    ["write", gt`Write`, base.canWrite],
    ["merge", gt`Merge`, base.canMerge],
    ["spawn", gt`Start threads`, base.canSpawn],
  ];
  return (
    <SettingsSection title={gt`What it may do`}>
      <RoleChoiceRow
        label={gt`Based on`}
        value={baseRole}
        options={GOVERNANCE_ROLE_IDS.map((id) => ({ value: id, label: m(ROLE_LABELS[id]) }))}
        disabled={disabled}
        onSelect={(next) => onChange({ baseRole: next })}
      />
      <RoleNote>{resolveThreadRoleDescription(baseRole, m)}</RoleNote>
      {rights.map(([capability, label, inBase]) => (
        <SettingsSwitchRow
          key={capability}
          label={label}
          {...(inBase ? {} : { subtitle: gt`${{ role }} does not have this right.` })}
          disabled={disabled || !inBase}
          value={inBase && !deny.includes(capability)}
          onValueChange={(allowed) =>
            onChange({
              deny: allowed ? deny.filter((entry) => entry !== capability) : [...deny, capability],
            })
          }
        />
      ))}
    </SettingsSection>
  );
}

/** The fixed rights of a built-in role. */
export function RoleRightsPart({ role }: { readonly role: BuiltInRole }) {
  const gt = useGT();
  const { canWrite, canMerge, canSpawn } = resolveEffectiveAuthority(role.baseRole);
  const rights = [
    [gt`Write`, canWrite],
    [gt`Merge`, canMerge],
    [gt`Start threads`, canSpawn],
  ] as const;
  return (
    <SettingsSection title={gt`What it may do`}>
      <View className="flex-row flex-wrap gap-x-5 gap-y-2 px-4 py-3">
        {rights.map(([label, allowed]) => (
          <View
            key={label}
            accessible
            accessibilityLabel={allowed ? gt`${{ label }}, allowed` : gt`${{ label }}, not allowed`}
            className="flex-row items-center gap-1.5"
          >
            <SymbolView
              name={allowed ? "checkmark" : "xmark"}
              size={14}
              tintColorClassName={allowed ? "accent-adaptive-emerald-600-400" : "accent-icon-muted"}
            />
            <Text className={allowed ? "text-foreground" : "text-foreground-muted"}>{label}</Text>
          </View>
        ))}
      </View>
    </SettingsSection>
  );
}

const DIFF_LINES = {
  same: ["  ", "text-foreground-muted"],
  added: ["+ ", "text-adaptive-emerald-600-400"],
  removed: ["- ", "text-danger-foreground"],
} as const;

/** The role prompt. A built-in role compares its text with the shipped one and can take it back. */
export function RolePromptPart(
  props: RolePermissionPartProps & {
    readonly builtIn: BuiltInRole | null;
    readonly sharedWith: ReadonlyArray<string>;
  },
) {
  const { value, disabled, builtIn, sharedWith, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const [comparing, setComparing] = useState(false);
  if (builtIn?.hasPrompt === false) {
    return (
      <SettingsSection title={gt`Role prompt`}>
        <Text className="px-4 py-3 text-foreground-muted">
          <T>Threads with this role get no role prompt.</T>
        </Text>
      </SettingsSection>
    );
  }
  const changed = builtIn !== null && value.prompt !== builtIn.shippedPrompt;
  const footer = [
    gt`New threads start with this text. A thread that has the role keeps its own copy.`,
    ...(sharedWith.length > 0
      ? [gt`This text is also the prompt of ${{ names: sharedWith.join(", ") }}.`]
      : []),
  ].join(" ");
  return (
    <SettingsSection footer={footer}>
      <RoleInputRow
        label={gt`Role prompt`}
        value={value.prompt}
        multiline
        disabled={disabled}
        placeholder={
          builtIn
            ? gt`No prompt.`
            : gt`Empty uses the prompt of ${{ role: m(ROLE_LABELS[value.baseRole]) }}.`
        }
        onChangeText={(prompt) => onChange({ prompt })}
      />
      {builtIn ? (
        <View className="flex-row flex-wrap gap-2 px-4 pb-3">
          <Button
            label={gt`Compare`}
            tone="text"
            disabled={!changed}
            onPress={() => setComparing(!comparing)}
          />
          <Button
            label={gt`Set back`}
            disabled={disabled || !changed}
            // A settings patch cannot delete one prompt, so the save writes the shipped text.
            onPress={() => onChange({ prompt: builtIn.shippedPrompt })}
          />
        </View>
      ) : null}
      {comparing && changed ? (
        <View className="mx-4 mb-3 gap-0.5 rounded-lg bg-subtle px-2 py-1.5">
          {computePromptLineDiff(builtIn.shippedPrompt, value.prompt).map((line, index) => (
            <Text
              // Diff lines have no identity beyond their position.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              className={`font-mono text-xs ${DIFF_LINES[line.kind][1]}`}
            >
              {DIFF_LINES[line.kind][0] + line.text}
            </Text>
          ))}
        </View>
      ) : null}
    </SettingsSection>
  );
}

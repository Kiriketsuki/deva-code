import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { TEMPLATE_HIERARCHY_ROLE_OPTIONS } from "@deva/client-runtime/state/role-draft";
import {
  AuthOrchestrationOperateScope,
  roleDefaultSettlePolicy,
  THREAD_SETTLE_POLICIES,
  type ScopedThreadRef,
  type ThreadHierarchyRole,
  type ThreadSettlePolicy,
} from "@deva/contracts";
import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { policySubtitle, policyTitle } from "./threadSettlePolicyMenu";

export function decisionChoices(gt: ReturnType<typeof useGT>) {
  return [
    ["ask-first", gt`Ask first`, gt`Ask before making decisions on your behalf.`],
    ["act-and-log", gt`Act on routine and log`, gt`Handle routine work and record each choice.`],
    [
      "autonomous",
      gt`Decide within limits`,
      gt`Make decisions within the assigned scope and permissions. This never allows merges.`,
    ],
  ] as const;
}

export function ConstitutionChoices<T extends string>(props: {
  label: string;
  options: ReadonlyArray<readonly [T, string, string]>;
  selected: T;
  disabled: boolean;
  onSelect: (value: T) => void;
}) {
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={props.label}
      className="overflow-hidden rounded-2xl"
    >
      {props.options.map(([value, title, subtitle], index) => (
        <SelectionRow
          key={value}
          title={title}
          subtitle={subtitle}
          multilineSubtitle
          keepCheckmarkClearWhenDisabled
          isFirst={index === 0}
          isLast={index === props.options.length - 1}
          selected={value === props.selected}
          disabled={props.disabled}
          onPress={() => {
            if (!props.disabled && value !== props.selected) props.onSelect(value);
          }}
        />
      ))}
    </View>
  );
}

export function inheritedPolicyLabel(
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
  role: ThreadHierarchyRole | null | undefined,
) {
  const source = TEMPLATE_HIERARCHY_ROLE_OPTIONS.find((option) => option.value === role);
  const policy = policyTitle(gt, roleDefaultSettlePolicy(role));
  return source
    ? gt`${{ policy }} from ${{ role: m(source.label) }}`
    : gt`${{ policy }} from role default`;
}

export function SettlePolicyChoices({
  environmentId,
  threadId,
  selected,
  inherited,
  disabled,
}: ScopedThreadRef & {
  selected: ThreadSettlePolicy;
  inherited: string;
  disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [saving, setSaving] = useState(false);
  const update = useAtomCommand(threadEnvironment.setSettlePolicy, { reportFailure: false });
  const save = async (settlePolicy: ThreadSettlePolicy) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    setSaving(true);
    void Haptics.selectionAsync();
    const result = await update({ environmentId, input: { threadId, settlePolicy } });
    setSaving(false);
    if (result._tag !== "Success") {
      Dialog.alert(
        gt`Could not update the settle policy`,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`The settle policy could not be changed.`,
      );
    }
  };
  return (
    <>
      {!disabled ? <Text textRole="footnote">{gt`Saves immediately`}</Text> : null}
      <ConstitutionChoices
        label={gt`Settle policy`}
        options={THREAD_SETTLE_POLICIES.map(
          (value) =>
            [
              value,
              policyTitle(gt, value),
              value === "inherit" ? inherited : policySubtitle(gt, value),
            ] as const,
        )}
        selected={selected}
        disabled={saving || disabled}
        onSelect={(value) => void save(value)}
      />
      <Text className="text-sm text-foreground-muted">
        {gt`Pins, open child threads, open waits and Needs You cards also keep it open.`}
      </Text>
    </>
  );
}

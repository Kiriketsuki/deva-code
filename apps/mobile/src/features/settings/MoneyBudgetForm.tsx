import type { MoneySummary, SpendBudget } from "@deva/contracts";
import {
  budgetDraft,
  budgetIssues,
  budgetLimitMessage,
  budgetTargets,
  spendUsd,
} from "@deva/client-runtime/state/usage";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ComponentProps } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { Notice } from "../../components/ui/Notice";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { SaveMoney } from "./useMoney";
import { useMoneyLabels } from "./useMoneyLabels";

const SCOPES = ["global", "provider", "project", "owner", "thread"] as const;
const PERIODS = ["daily", "weekly", "monthly", "session"] as const;

export function MoneyBudgetForm({
  rows,
  nameOf,
  pending,
  blocked,
  save,
  onClose,
}: {
  readonly rows: MoneySummary["rows"];
  readonly nameOf: (group: string, id: string) => string;
  readonly pending: boolean;
  /** Why Save must wait. Editing goes on meanwhile. */
  readonly blocked: "offline" | "unavailable" | "readOnly" | null;
  readonly save: SaveMoney;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { groups, periods } = useMoneyLabels();
  const [scope, setScope] = useState<SpendBudget["scope"]>("global");
  const [target, setTarget] = useState("");
  // Only the user changes this. Live rows come and go while the form is open.
  const [typed, setTyped] = useState(false);
  const [period, setPeriod] = useState<SpendBudget["period"]>("monthly");
  const [amount, setAmount] = useState("");
  const [thresholds, setThresholds] = useState("75,90");
  const [hard, setHard] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [failed, setFailed] = useState(false);

  const targets = budgetTargets(rows, scope);
  const manual = typed || (target !== "" && !targets.some((row) => row.name === target));
  const issues = budgetIssues(scope, target, amount, thresholds);
  const targetError = attempted && issues.target;
  const submit = async () => {
    setAttempted(true);
    const budget = budgetDraft(scope, target, period, amount, hard, thresholds);
    if (!budget) return;
    setFailed(false);
    const saved = await save({ type: "save", budget });
    if (saved) onClose();
    else if (saved === false) setFailed(true);
  };
  return (
    <>
      <SettingsSection title={gt`Budget scope`}>
        {SCOPES.map((key, index) => (
          <ListChoiceRow
            key={key}
            label={groups[key]}
            selected={scope === key}
            separated={index > 0}
            disabled={pending}
            onPress={() => {
              if (key === scope) return;
              setScope(key);
              // An ID of one scope means nothing in another.
              setTarget("");
              setTyped(budgetTargets(rows, key).length === 0);
            }}
          />
        ))}
      </SettingsSection>
      {scope === "global" ? null : (
        <SettingsSection title={gt`Budget target`}>
          {targets.map((row, index) => {
            const name = nameOf(row.group, row.name);
            return (
              <ListChoiceRow
                key={row.name}
                label={name}
                description={
                  name === row.name ? spendUsd(row.usd) : `${row.name}\n${spendUsd(row.usd)}`
                }
                selected={!manual && target === row.name}
                separated={index > 0}
                disabled={pending}
                onPress={() => {
                  setTarget(row.name);
                  setTyped(false);
                }}
              />
            );
          })}
          {targets.length > 0 || !manual ? (
            <ListChoiceRow
              label={gt`Enter an ID`}
              selected={manual}
              separated={targets.length > 0}
              disabled={pending}
              onPress={() => {
                if (manual) return;
                setTarget("");
                setTyped(true);
              }}
            />
          ) : null}
          {manual ? (
            <Field
              label={gt`Target ID`}
              value={target}
              editable={!pending}
              onChangeText={(value) => {
                setTarget(value);
                setTyped(true);
              }}
              error={targetError ? gt`Enter a target ID.` : null}
            />
          ) : targetError ? (
            <FieldError message={gt`Select a target.`} />
          ) : null}
        </SettingsSection>
      )}
      <SettingsSection title={gt`Budget period`}>
        {PERIODS.map((key, index) => (
          <ListChoiceRow
            key={key}
            label={periods[key]}
            selected={period === key}
            separated={index > 0}
            disabled={pending}
            onPress={() => setPeriod(key)}
          />
        ))}
      </SettingsSection>
      <SettingsSection title={gt`Budget limit`}>
        <Field
          label={gt`Limit in USD`}
          keyboardType="decimal-pad"
          value={amount}
          editable={!pending}
          onChangeText={setAmount}
          error={issues.limit && (attempted || amount !== "") ? m(budgetLimitMessage) : null}
        />
        <Field
          label={gt`Warning percentages`}
          // The number pads of some devices have no comma.
          keyboardType="numbers-and-punctuation"
          value={thresholds}
          editable={!pending}
          onChangeText={setThresholds}
          error={
            issues.thresholds
              ? gt`Enter percentages from 1 to 100, separated by commas. Example: 75,90.`
              : null
          }
        />
        <SettingsSwitchRow
          label={gt`Hard cap`}
          subtitle={gt`Stop new turns when the budget is exhausted.`}
          value={hard}
          disabled={pending}
          onValueChange={setHard}
        />
      </SettingsSection>
      {failed ? <Notice tone="danger" message={gt`Could not update money settings.`} /> : null}
      <View className="gap-2">
        {blocked ? (
          <Text textRole="footnote" className="px-4 text-foreground-muted">
            {blocked === "offline"
              ? gt`Reconnect to save this budget.`
              : blocked === "readOnly"
                ? gt`This session cannot change budgets.`
                : gt`Spend is not available, so you cannot save this budget now.`}
          </Text>
        ) : attempted && Object.values(issues).some(Boolean) ? (
          <FieldError message={gt`Complete the marked fields to save.`} />
        ) : null}
        <Button
          tone="primary"
          fullWidth
          label={gt`Save budget`}
          loading={pending}
          disabled={blocked !== null}
          onPress={() => void submit()}
        />
        <Button tone="text" fullWidth label={gt`Cancel`} disabled={pending} onPress={onClose} />
      </View>
    </>
  );
}

function Field({
  label,
  error,
  ...input
}: Pick<
  ComponentProps<typeof AppTextInput>,
  "value" | "onChangeText" | "keyboardType" | "editable"
> & {
  readonly label: string;
  readonly error: string | null;
}) {
  return (
    <View className="gap-2 pt-3">
      <Text textRole="footnote" className="px-4 text-foreground-muted">
        {label}
      </Text>
      <View className="px-4 pb-1">
        <AppTextInput
          {...input}
          accessibilityLabel={label}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
        />
      </View>
      {error ? <FieldError message={error} /> : null}
    </View>
  );
}

function FieldError({ message }: { readonly message: string }) {
  return (
    <Text
      textRole="footnote"
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className="px-4 pb-3 text-danger-foreground"
    >
      {message}
    </Text>
  );
}

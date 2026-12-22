import type { EnvironmentId, MoneySummary } from "@deva/contracts";
import { spendUsd } from "@deva/client-runtime/state/usage";
import type { StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments } from "../../state/environments";
import { MoneyBudgetForm } from "./MoneyBudgetForm";
import { MoneyBudgetSection } from "./MoneyBudgetSection";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useMoneyAllowed, useMoneySummary, useMoneyUpdate } from "./useMoney";
import { useMoneyLabels, useMoneyNames } from "./useMoneyLabels";
import { useSpendDisclosure } from "./useSpendDisclosure";

export function SettingsMoneyManagerRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environmentId } = route.params;
  const allowed = useMoneyAllowed(environmentId);
  const content = (
    <ScreenScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerClassName="gap-6 px-5 pt-4"
      // On Android the bottom inset already covers the New thread button.
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
    >
      {allowed ? (
        <MachineMoney key={environmentId} environmentId={environmentId} />
      ) : (
        <Text className="px-2 text-foreground-muted">{gt`Spend unavailable`}</Text>
      )}
    </ScreenScrollView>
  );
  return (
    <SettingsScreen title={gt`Money Manager`}>
      {Platform.OS === "android" ? (
        // Android draws the app edge to edge, so the window does not shrink for the keyboard.
        <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1">
          {content}
        </KeyboardAvoidingView>
      ) : (
        content
      )}
    </SettingsScreen>
  );
}

function MachineMoney({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const summary = useMoneySummary(environmentId);
  if (summary._tag !== "Success") {
    return (
      <Text className="px-2 text-foreground-muted">
        {summary._tag === "Failure" ? gt`Spend unavailable` : gt`Loading spend…`}
      </Text>
    );
  }
  return <MachineMoneySections environmentId={environmentId} data={summary.value} />;
}

function MachineMoneySections({
  environmentId,
  data,
}: {
  readonly environmentId: EnvironmentId;
  readonly data: MoneySummary;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const label = environments.find((entry) => entry.environmentId === environmentId)?.label;
  const { writable, pending, failed, save } = useMoneyUpdate(environmentId);
  const nameOf = useMoneyNames(environmentId);
  const [adding, setAdding] = useState(false);
  const failure = <Notice tone="danger" message={gt`Could not update money settings.`} />;
  const notes = [
    data.unpriced > 0 ? gt`Unpriced turns (${{ count: data.unpriced }}). Totals may be low.` : null,
    data.freeOrSubscriptionTurns
      ? gt`Free or subscription turns (${{ count: data.freeOrSubscriptionTurns }}). Actual charges may be lower.`
      : null,
  ].filter((note) => note !== null);
  return (
    <>
      <SettingsSection
        title={label ?? gt`Spend`}
        {...(notes.length > 0 ? { footer: notes.join("\n") } : {})}
      >
        <ListRowLayout label={gt`Total`} detail={spendUsd(data.total)} />
        <ListRowLayout label={gt`Last hour`} detail={spendUsd(data.hour)} />
      </SettingsSection>
      {writable || data.balances.length > 0 ? (
        <SettingsSection title={gt`Balances`}>
          {writable ? (
            <SettingsSwitchRow
              label={gt`Check balances`}
              value={data.polling}
              disabled={pending}
              onValueChange={(enabled) => void save({ type: "poll", enabled })}
            />
          ) : null}
          {data.balances.map((balance) => (
            <ListRowLayout
              key={balance.name}
              label={balance.name}
              detail={balance.usd === null ? gt`Unavailable` : spendUsd(balance.usd)}
            />
          ))}
        </SettingsSection>
      ) : null}
      {failed === "poll" ? failure : null}
      <BreakdownSection data={data} nameOf={nameOf} />
      {data.statuses.map((budget, index) => (
        <MoneyBudgetSection
          key={budget.id}
          {...(index === 0 ? { title: gt`Budgets` } : {})}
          budget={budget}
          name={nameOf(budget.scope, budget.target)}
          writable={writable}
          pending={pending}
          save={save}
        />
      ))}
      {failed === "topUp" || failed === "remove" ? failure : null}
      {writable && adding ? (
        <MoneyBudgetForm
          rows={data.rows}
          nameOf={nameOf}
          pending={pending}
          failed={failed === "save"}
          save={save}
          onClose={() => setAdding(false)}
        />
      ) : writable ? (
        <SettingsSection {...(data.statuses.length === 0 ? { title: gt`Budgets` } : {})}>
          <ListActionRow icon="plus" label={gt`Add budget`} onPress={() => setAdding(true)} />
        </SettingsSection>
      ) : null}
    </>
  );
}

function BreakdownSection({
  data,
  nameOf,
}: {
  readonly data: MoneySummary;
  readonly nameOf: (group: string, id: string) => string;
}) {
  const gt = useGT();
  const { groups } = useMoneyLabels();
  const { expanded, toggle } = useSpendDisclosure(data);
  if (data.rows.length === 0) return null;
  return (
    <SettingsSection title={gt`Breakdown`}>
      <ListActionRow
        icon={expanded ? "chevron.up" : "chevron.down"}
        label={expanded ? gt`Hide breakdown` : gt`Show breakdown`}
        onPress={toggle}
      />
      {expanded
        ? data.rows.map((row) => (
            <ListRowLayout
              key={row.group + row.name}
              label={nameOf(row.group, row.name)}
              description={groups[row.group]}
              detail={spendUsd(row.usd)}
            />
          ))
        : null}
    </SettingsSection>
  );
}

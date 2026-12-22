import type { MoneySummary } from "@deva/contracts";
import { spendUsd } from "@deva/client-runtime/state/usage";
import { useGT } from "gt-react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SettingsSection } from "./components/SettingsSection";
import type { SaveMoney } from "./useMoney";
import { useMoneyLabels } from "./useMoneyLabels";

export function MoneyBudgetSection({
  title,
  budget,
  name,
  writable,
  disabled,
  save,
}: {
  readonly title?: string;
  readonly budget: MoneySummary["statuses"][number];
  readonly name: string;
  readonly writable: boolean;
  readonly disabled: boolean;
  readonly save: SaveMoney;
}) {
  const gt = useGT();
  const { groups, periods } = useMoneyLabels();
  const details = [
    budget.scope === "global" || name === budget.target ? null : name,
    budget.scope === "global" ? null : budget.target,
    gt`${{ used: spendUsd(budget.spent) }} of ${{ limit: spendUsd(budget.limit) }}`,
    budget.blocked ? gt`Budget exhausted` : budget.hard ? gt`Hard cap` : gt`Warnings only`,
    budget.warning ? gt`Reached ${{ percent: budget.warning }}%` : null,
    budget.resetAt === undefined
      ? null
      : gt`Resets ${{ time: new Date(budget.resetAt).toLocaleString() }}`,
  ].filter((detail) => detail !== null);
  return (
    <SettingsSection {...(title ? { title } : {})}>
      <ListRowLayout
        label={`${groups[budget.scope]} · ${periods[budget.period]}`}
        description={details.join("\n")}
      />
      {writable ? (
        <>
          <ListActionRow
            icon="plus"
            label={gt`Add $5 this period`}
            disabled={disabled}
            onPress={() => void save({ type: "topUp", id: budget.id, amount: 5 })}
          />
          <ListActionRow
            icon="trash"
            tone="danger"
            label={gt`Remove budget`}
            disabled={disabled}
            onPress={() => void save({ type: "remove", id: budget.id })}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

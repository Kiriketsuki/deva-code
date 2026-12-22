import { AuthDiagnosticsReadScope, type EnvironmentId } from "@deva/contracts";
import { spendCue, spendUsd } from "@deva/client-runtime/state/usage";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ListRow } from "../../components/ui/ListRow";
import { useEnvironmentsWithScope } from "../../state/session";
import { SettingsSection } from "./components/SettingsSection";
import type { SettingsTarget } from "./settings-environment-filter";
import { useMoneySummary } from "./useMoney";

/** One spend row per machine; each opens that machine's Money Manager. */
export function MoneyManagerSection({ targets }: { readonly targets: readonly SettingsTarget[] }) {
  const gt = useGT();
  const readable = useEnvironmentsWithScope(targets, AuthDiagnosticsReadScope);
  const machines = targets.filter(
    (target) =>
      target.serverConfig.environment.capabilities.moneyManager === true &&
      readable.has(target.environmentId),
  );
  if (machines.length === 0) return null;
  return (
    <SettingsSection title={gt`Money Manager`}>
      {machines.map((machine) => (
        <MachineSpendRow
          key={machine.environmentId}
          environmentId={machine.environmentId}
          label={machine.label}
        />
      ))}
    </SettingsSection>
  );
}

function MachineSpendRow({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const summary = useMoneySummary(environmentId);
  const cue =
    summary._tag === "Success" ? spendCue(summary.value.metered, summary.value.statuses) : "hidden";
  const notice =
    cue === "blocked" || cue === "override"
      ? gt`Budget exhausted`
      : cue === "warning"
        ? gt`Budget near its limit`
        : null;
  const spend =
    summary._tag === "Success"
      ? gt`Total ${{ total: spendUsd(summary.value.total) }} · Last hour ${{ spend: spendUsd(summary.value.hour) }}`
      : summary._tag === "Failure"
        ? gt`Spend unavailable`
        : gt`Loading spend…`;
  return (
    <ListRow
      {...(notice
        ? {
            leading: (
              <SymbolView
                name="exclamationmark.triangle"
                size={22}
                tintColorClassName={
                  cue === "warning" ? "accent-warning-foreground" : "accent-danger-foreground"
                }
                type="monochrome"
              />
            ),
          }
        : { icon: "server.rack" as const })}
      label={label}
      description={notice ? `${notice}\n${spend}` : spend}
      onPress={() => navigation.navigate("SettingsMoneyManager", { environmentId })}
    />
  );
}

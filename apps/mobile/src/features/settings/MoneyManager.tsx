import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type MoneyMutation,
  type MoneySummary,
  type SpendBudget,
} from "@deva/contracts";
import { useSpendDisclosure } from "./useSpendDisclosure";
import { budgetDraft, spendUsd } from "@deva/client-runtime/state/usage";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useGT } from "gt-react-native";
import { View, ScrollView } from "react-native";
import { Button } from "../../components/ui/Button";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
type FieldProps = { label: string; value: string; onChange: (s: string) => void };
type ActionProps = { label: string; active?: boolean; disabled?: boolean; onPress: () => void };
function Action({ label, active, disabled, onPress }: ActionProps) {
  return (
    <Button
      label={label}
      size="compact"
      tone={active ? "primary" : "secondary"}
      disabled={!!disabled}
      onPress={onPress}
    />
  );
}
function Field({ label, value, onChange }: FieldProps) {
  return (
    <View className="gap-1">
      <Text>{label}</Text>
      <AppTextInput
        accessibilityLabel={label}
        className="rounded-lg border border-subtle p-2 text-foreground"
        value={value}
        onChangeText={onChange}
      />
    </View>
  );
}

type Props = { environmentId: EnvironmentId; threadId?: string; label?: string };
export function MoneyManager(props: Props) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const allowed = useEnvironmentScope(props.environmentId, AuthDiagnosticsReadScope);
  if (!allowed || !config?.environment.capabilities.moneyManager) return null;
  return <MoneyView {...props} />;
}

function MoneyView({ environmentId, threadId, label }: Props) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const query = useAtomValue(
    serverEnvironment.moneySummary({ environmentId, input: threadId ? { threadId } : {} }),
  );
  const writable = useAtomValue(serverEnvironment.moneyUpdate.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.moneyUpdate);
  const save = async (input: MoneyMutation) => {
    setPending(true);
    const result = await update({ environmentId, input });
    setFailed(result._tag !== "Success");
    setPending(false);
  };
  if (query._tag !== "Success")
    return threadId ? null : (
      <Text>{query._tag === "Failure" ? gt`Spend unavailable` : gt`Loading spend…`}</Text>
    );
  return (
    <MoneyPanel
      {...(threadId ? { threadId } : {})}
      {...(label ? { label } : {})}
      writable={writable}
      pending={pending}
      failed={failed}
      save={save}
      data={query.value}
    />
  );
}

function MoneyPanel({
  threadId,
  label,
  writable,
  pending,
  failed,
  save,
  data,
}: Omit<Props, "environmentId"> & {
  writable: boolean;
  pending: boolean;
  failed: boolean;
  save: (change: MoneyMutation) => void;
  data: MoneySummary;
}) {
  const gt = useGT();
  const { cue, expanded, toggle } = useSpendDisclosure(data, threadId);
  const [scope, setScope] = useState<SpendBudget["scope"]>("global");
  const [target, setTarget] = useState("");
  const [period, setPeriod] = useState<SpendBudget["period"]>("monthly");
  const [amount, setAmount] = useState("");
  const [thresholds, setThresholds] = useState("75,90");
  const [hard, setHard] = useState(false);

  if (threadId && cue === "hidden" && !data.waitingForBudget) return null;
  const notice =
    cue === "blocked"
      ? gt`Budget exhausted`
      : cue === "override"
        ? gt`One override available`
        : cue === "warning"
          ? gt`Budget warning`
          : "";
  const groups = {
    global: gt`Global`,
    owner: gt`Owner`,
    provider: gt`Provider`,
    thread: gt`Thread`,
    project: gt`Project`,
    model: gt`Model`,
    run: gt`Run`,
  };
  const periods = {
    daily: gt`Daily`,
    weekly: gt`Weekly`,
    monthly: gt`Monthly`,
    session: gt`Server session`,
  };
  const draft = budgetDraft(scope, target, period, amount, hard, thresholds);
  const warning =
    data.unpriced > 0 ? (
      <Text>{gt`Unpriced turns (${{ count: data.unpriced }}). Totals may be low.`}</Text>
    ) : null;
  const routes = data.freeOrSubscriptionTurns ? (
    <Text>{gt`Free or subscription turns (${{ count: data.freeOrSubscriptionTurns }}). Actual charges may be lower.`}</Text>
  ) : null;
  const breakdown = (
    <View className="gap-2 px-2">
      {data.rows.map((row) => (
        <View className="flex-row flex-wrap items-center gap-2" key={row.group + row.name}>
          <Text>{groups[row.group]}</Text>
          <Text selectable className="flex-1 text-xs">
            {row.name}
          </Text>
          <Text>{spendUsd(row.usd)}</Text>
        </View>
      ))}
    </View>
  );
  if (threadId)
    return (
      <View className="gap-2 px-2">
        <View className="flex-row flex-wrap items-center gap-2">
          {data.metered ? <Action label={spendUsd(data.total)} onPress={toggle} /> : null}
          {notice ? <Text>{notice}</Text> : null}
        </View>
        {data.waitingForBudget ? <Text>{gt`Waiting for budget`}</Text> : null}
        {writable && data.statuses.some((b) => b.blocked) ? (
          <Text>{gt`The override applies to the next human message or “Send now” in this thread.`}</Text>
        ) : null}
        {writable
          ? data.statuses
              .filter((b) => b.blocked)
              .map((b) => (
                <Action
                  key={b.id}
                  disabled={pending}
                  label={b.override ? gt`Cancel override` : gt`Allow one human turn`}
                  onPress={() =>
                    void save({ type: "override", threadId, id: b.id, enabled: !b.override })
                  }
                />
              ))
          : null}
        {failed ? <Text>{gt`Could not update money settings.`}</Text> : null}
        {warning}
        {routes}
        {expanded ? <ScrollView className="max-h-40">{breakdown}</ScrollView> : null}
      </View>
    );
  return (
    <View className="gap-2 px-2">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text>{label}</Text>
        <Text>{gt`Total ${{ total: spendUsd(data.total) }}`}</Text>
        <Text>{gt`Last hour ${{ spend: spendUsd(data.hour) }}`}</Text>
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        <Action label={expanded ? gt`Hide breakdown` : gt`Show breakdown`} onPress={toggle} />
        {writable ? (
          <Action
            disabled={pending}
            label={data.polling ? gt`Stop balance checks` : gt`Check balances`}
            onPress={() => void save({ type: "poll", enabled: !data.polling })}
          />
        ) : null}
      </View>
      {warning}
      {routes}
      {data.balances.map((b) => (
        <View className="flex-row flex-wrap items-center gap-2" key={b.name}>
          <Text>{b.name}</Text>
          <Text>{b.usd === null ? gt`Unavailable` : spendUsd(b.usd)}</Text>
        </View>
      ))}
      {expanded ? breakdown : null}
      {data.statuses.map((b) => (
        <View className="gap-2 px-2" key={b.id}>
          <View className="flex-row flex-wrap items-center gap-2">
            <Text>{groups[b.scope]}</Text>
            {b.scope !== "global" ? (
              <Text selectable className="flex-1 text-xs">
                {b.target}
              </Text>
            ) : null}
            {b.resetAt !== undefined ? (
              <Text>{gt`Resets ${{ time: new Date(b.resetAt).toLocaleString() }}`}</Text>
            ) : null}
            <Text>{periods[b.period]}</Text>
            <Text>{gt`${{ used: spendUsd(b.spent) }} of ${{ limit: spendUsd(b.limit) }}`}</Text>
            <Text>
              {b.blocked ? gt`Budget exhausted` : b.hard ? gt`Hard cap` : gt`Warnings only`}
            </Text>
            {b.warning ? <Text>{gt`Reached ${{ percent: b.warning }}%`}</Text> : null}
          </View>
          {writable ? (
            <View className="flex-row flex-wrap items-center gap-2">
              <Action
                disabled={pending}
                label={gt`Add $5 this period`}
                onPress={() => void save({ type: "topUp", id: b.id, amount: 5 })}
              />
              <Action
                disabled={pending}
                label={gt`Remove budget`}
                onPress={() => void save({ type: "remove", id: b.id })}
              />
            </View>
          ) : null}
        </View>
      ))}
      {failed ? <Text>{gt`Could not update money settings.`}</Text> : null}
      {writable ? (
        <View className="gap-2 px-2">
          <Text>{gt`Set a budget in USD`}</Text>
          <View className="flex-row flex-wrap items-center gap-2">
            {(["global", "provider", "project", "owner", "thread"] as const).map((key) => (
              <Action
                key={key}
                active={scope === key}
                label={groups[key]}
                onPress={() => setScope(key)}
              />
            ))}
          </View>
          {scope !== "global" ? (
            <Field value={target} onChange={setTarget} label={gt`Target ID from breakdown`} />
          ) : null}
          <View className="flex-row flex-wrap items-center gap-2">
            {(["daily", "weekly", "monthly", "session"] as const).map((key) => (
              <Action
                key={key}
                active={period === key}
                label={periods[key]}
                onPress={() => setPeriod(key)}
              />
            ))}
          </View>
          <Field value={amount} onChange={setAmount} label={gt`Limit in USD`} />
          <Field value={thresholds} onChange={setThresholds} label={gt`Warning percentages`} />
          <View className="flex-row flex-wrap items-center gap-2">
            <Action
              active={hard}
              label={hard ? gt`Hard cap on` : gt`Hard cap off`}
              onPress={() => setHard(!hard)}
            />
            <Action
              disabled={pending || !draft}
              label={gt`Save budget`}
              onPress={() => {
                if (draft) void save({ type: "save", budget: draft });
              }}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

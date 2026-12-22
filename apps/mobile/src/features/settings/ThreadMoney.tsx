import type { EnvironmentId, MoneySummary } from "@deva/contracts";
import { spendUsd } from "@deva/client-runtime/state/usage";
import { useGT } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useMoneyAllowed, useMoneySummary, useMoneyUpdate } from "./useMoney";
import { useMoneyLabels } from "./useMoneyLabels";
import { useSpendDisclosure } from "./useSpendDisclosure";

interface Props {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}

/** A thread's spend above the composer. It stays hidden until the thread has spend or a cue. */
export function ThreadMoney(props: Props) {
  return useMoneyAllowed(props.environmentId) ? <ThreadMoneyQuery {...props} /> : null;
}

function ThreadMoneyQuery(props: Props) {
  const summary = useMoneySummary(props.environmentId, props.threadId);
  return summary._tag === "Success" ? <ThreadMoneyPanel {...props} data={summary.value} /> : null;
}

function ThreadMoneyPanel({
  environmentId,
  threadId,
  data,
}: Props & { readonly data: MoneySummary }) {
  const gt = useGT();
  const { groups } = useMoneyLabels();
  const { writable, pending, failed, save } = useMoneyUpdate(environmentId);
  const { cue, expanded, toggle } = useSpendDisclosure(data, threadId);
  if (cue === "hidden" && !data.waitingForBudget) return null;
  const notice =
    cue === "blocked"
      ? gt`Budget exhausted`
      : cue === "override"
        ? gt`One override available`
        : cue === "warning"
          ? gt`Budget warning`
          : null;
  const blocked = writable ? data.statuses.filter((budget) => budget.blocked) : [];
  return (
    <View className="gap-2 px-4 py-2">
      <View className="flex-row flex-wrap items-center gap-2">
        {data.metered ? (
          <Button size="compact" label={spendUsd(data.total)} onPress={toggle} />
        ) : null}
        {notice ? <Text>{notice}</Text> : null}
      </View>
      {data.waitingForBudget ? <Text>{gt`Waiting for budget`}</Text> : null}
      {blocked.length > 0 ? (
        <Text>{gt`The override applies to the next human message or “Send now” in this thread.`}</Text>
      ) : null}
      {blocked.map((budget) => (
        <Button
          key={budget.id}
          size="compact"
          tone={budget.override ? "secondary" : "primary"}
          disabled={pending}
          label={budget.override ? gt`Cancel override` : gt`Allow one human turn`}
          onPress={() =>
            void save({ type: "override", threadId, id: budget.id, enabled: !budget.override })
          }
        />
      ))}
      {failed ? <Text>{gt`Could not update money settings.`}</Text> : null}
      {data.unpriced > 0 ? (
        <Text>{gt`Unpriced turns (${{ count: data.unpriced }}). Totals may be low.`}</Text>
      ) : null}
      {data.freeOrSubscriptionTurns ? (
        <Text>{gt`Free or subscription turns (${{ count: data.freeOrSubscriptionTurns }}). Actual charges may be lower.`}</Text>
      ) : null}
      {expanded ? (
        <ScrollView className="max-h-40">
          <View className="gap-2">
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
        </ScrollView>
      ) : null}
    </View>
  );
}

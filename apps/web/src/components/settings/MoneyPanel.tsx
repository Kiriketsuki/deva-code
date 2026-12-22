import type { MoneyMutation, MoneySummary, SpendBudget } from "@deva/contracts";
import {
  budgetDraft,
  budgetIssues,
  budgetLimitMessage,
  spendCue,
  spendUsd,
} from "@deva/client-runtime/state/usage";
import { useState } from "react";
import { useGT, useMessages } from "gt-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
type FieldProps = {
  label: string;
  value: string;
  error?: string | null;
  onChange: (s: string) => void;
};
type ActionProps = { label: string; active?: boolean; disabled?: boolean; onPress: () => void };
function Action({ label, active, disabled, onPress }: ActionProps) {
  return (
    <Button
      size="compact"
      variant={active ? "default" : "outline"}
      aria-pressed={active}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </Button>
  );
}
function Field({ label, value, error, onChange }: FieldProps) {
  return (
    <div className="grid gap-1 text-xs text-muted-foreground">
      <label className="grid gap-1">
        {label}
        <Input
          aria-invalid={error ? true : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      {error ? (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function MoneyPanel({
  threadId,
  label,
  writable,
  pending,
  failed,
  save,
  data,
}: { threadId?: string; label?: string } & {
  writable: boolean;
  pending: boolean;
  failed: boolean;
  save: (change: MoneyMutation) => void;
  data: MoneySummary;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const [scope, setScope] = useState<SpendBudget["scope"]>("global");
  const [target, setTarget] = useState("");
  const [period, setPeriod] = useState<SpendBudget["period"]>("monthly");
  const [amount, setAmount] = useState("");
  const [thresholds, setThresholds] = useState("75,90");
  const [hard, setHard] = useState(false);
  const cue = spendCue(data.metered, data.statuses);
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
      <span>{gt`Unpriced turns (${{ count: data.unpriced }}). Totals may be low.`}</span>
    ) : null;
  const routes = data.freeOrSubscriptionTurns ? (
    <span>{gt`Free or subscription turns (${{ count: data.freeOrSubscriptionTurns }}). Actual charges may be lower.`}</span>
  ) : null;
  const breakdown = (
    <div className="grid max-h-60 gap-2 overflow-y-auto text-sm">
      {data.rows.map((row) => (
        <div className="flex flex-wrap items-center gap-2" key={row.group + row.name}>
          <span>{groups[row.group]}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{row.name}</span>
          <span>{spendUsd(row.usd)}</span>
        </div>
      ))}
    </div>
  );
  if (threadId)
    return (
      <div className="grid min-w-0 gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {data.metered ? (
            <Action label={spendUsd(data.total)} onPress={() => setExpanded(!expanded)} />
          ) : null}
          {notice ? <span>{notice}</span> : null}
        </div>
        {data.waitingForBudget ? <span>{gt`Waiting for budget`}</span> : null}
        {writable && data.statuses.some((b) => b.blocked) ? (
          <span>{gt`The override applies to the next human message or “Send now” in this thread.`}</span>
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
        {failed ? <span>{gt`Could not update money settings.`}</span> : null}
        {warning}
        {routes}
        {expanded && data.metered ? breakdown : null}
      </div>
    );
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span>{label}</span>
        <span>{gt`Total ${{ total: spendUsd(data.total) }}`}</span>
        <span>{gt`Last hour ${{ spend: spendUsd(data.hour) }}`}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Action
          label={expanded ? gt`Hide breakdown` : gt`Show breakdown`}
          onPress={() => setExpanded(!expanded)}
        />
        {writable ? (
          <Action
            disabled={pending}
            label={data.polling ? gt`Stop balance checks` : gt`Check balances`}
            onPress={() => void save({ type: "poll", enabled: !data.polling })}
          />
        ) : null}
      </div>
      {warning}
      {routes}
      {data.balances.map((b) => (
        <div className="flex flex-wrap items-center gap-2" key={b.name}>
          <span>{b.name}</span>
          <span>{b.usd === null ? gt`Unavailable` : spendUsd(b.usd)}</span>
        </div>
      ))}
      {expanded ? breakdown : null}
      {data.statuses.map((b) => (
        <div className="grid gap-2 border-t py-2" key={b.id}>
          <div className="flex flex-wrap items-center gap-2">
            <span>{groups[b.scope]}</span>
            {b.scope !== "global" ? (
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{b.target}</span>
            ) : null}
            {b.resetAt !== undefined ? (
              <span>{gt`Resets ${{ time: new Date(b.resetAt).toLocaleString() }}`}</span>
            ) : null}
            <span>{periods[b.period]}</span>
            <span>{gt`${{ used: spendUsd(b.spent) }} of ${{ limit: spendUsd(b.limit) }}`}</span>
            <span>
              {b.blocked ? gt`Budget exhausted` : b.hard ? gt`Hard cap` : gt`Warnings only`}
            </span>
            {b.warning ? <span>{gt`Reached ${{ percent: b.warning }}%`}</span> : null}
          </div>
          {writable ? (
            <div className="flex flex-wrap items-center gap-2">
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
            </div>
          ) : null}
        </div>
      ))}
      {failed ? <span>{gt`Could not update money settings.`}</span> : null}
      {writable ? (
        <div className="grid min-w-0 gap-2 text-sm">
          <span>{gt`Set a budget in USD`}</span>
          <div className="flex flex-wrap items-center gap-2">
            {(["global", "provider", "project", "owner", "thread"] as const).map((key) => (
              <Action
                key={key}
                active={scope === key}
                label={groups[key]}
                onPress={() => setScope(key)}
              />
            ))}
          </div>
          {scope !== "global" ? (
            <Field value={target} onChange={setTarget} label={gt`Target ID from breakdown`} />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {(["daily", "weekly", "monthly", "session"] as const).map((key) => (
              <Action
                key={key}
                active={period === key}
                label={periods[key]}
                onPress={() => setPeriod(key)}
              />
            ))}
          </div>
          <Field
            value={amount}
            onChange={setAmount}
            label={gt`Limit in USD`}
            error={
              amount !== "" && budgetIssues(scope, target, amount, thresholds).limit
                ? m(budgetLimitMessage)
                : null
            }
          />
          <Field value={thresholds} onChange={setThresholds} label={gt`Warning percentages`} />
          <div className="flex flex-wrap items-center gap-2">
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
          </div>
        </div>
      ) : null}
    </div>
  );
}

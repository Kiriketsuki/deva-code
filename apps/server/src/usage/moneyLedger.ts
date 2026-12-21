import * as DateTime from "effect/DateTime";
import type { BudgetExhausted, MoneyMutation, SpendBudget, TurnTokenUsage } from "@deva/contracts";
import { priceUsage, type RateTable } from "./usagePricing.ts";

export interface AccountThread {
  readonly id: string;
  readonly project: string;
  readonly provider: string;
  readonly parent: string | null;
}
export interface Charge {
  readonly thread: string;
  readonly provider: string;
  readonly run: string;
  readonly model: string;
  readonly at: number;
  readonly usage: Pick<
    TurnTokenUsage,
    | "inputTokens"
    | "outputTokens"
    | "cachedInputTokens"
    | "cacheCreationTokens"
    | "reasoningTokens"
    | "otherUsage"
    | "localCommand"
  >;
}

export function periodStart(period: SpendBudget["period"], now: number, session: number) {
  if (period === "session") return session;
  const unit = period === "monthly" ? "month" : period === "weekly" ? "week" : "day";
  return DateTime.toEpochMillis(
    DateTime.startOf(DateTime.makeUnsafe(now), unit, { weekStartsOn: 1 }),
  );
}

export function adjustBudget(
  budgets: readonly SpendBudget[],
  change: MoneyMutation,
  now: number,
  session: number,
) {
  if (change.type === "save")
    return [...budgets.filter((b) => b.id !== change.budget.id), change.budget];
  if (change.type === "remove") return budgets.filter((b) => b.id !== change.id);
  if (change.type !== "topUp") return budgets;
  return budgets.map((b) => {
    if (b.id !== change.id) return b;
    const start = periodStart(b.period, now, session);
    return {
      ...b,
      topUp: { start, amount: change.amount + (b.topUp?.start === start ? b.topUp.amount : 0) },
    };
  });
}

export function ledger(
  threads: readonly AccountThread[],
  turns: readonly Charge[],
  rates: RateTable,
  overrides: RateTable,
  budgets: readonly SpendBudget[],
  now: number,
  session: number,
  filter?: string,
) {
  const index = new Map(threads.map((t) => [t.id, t]));
  const owners = (id: string) => {
    const chain = new Set<string>();
    let key: string | null = id;
    while (key && !chain.has(key)) {
      chain.add(key);
      key = index.get(key)?.parent ?? null;
    }
    return chain;
  };
  const applies = (b: SpendBudget, id: string, provider: string) => {
    switch (b.scope) {
      case "global":
        return true;
      case "thread":
        return b.target === id;
      case "provider":
        return b.target === provider;
      case "project":
        return b.target === index.get(id)?.project;
      case "owner":
        return owners(id).has(b.target);
    }
  };
  const groups = {
    owner: new Map<string, number>(),
    project: new Map<string, number>(),
    thread: new Map<string, number>(),
    model: new Map<string, number>(),
    run: new Map<string, number>(),
    provider: new Map<string, number>(),
  };
  const sums = budgets.map((b) => ({ b, start: periodStart(b.period, now, session), spent: 0 }));
  let total = 0,
    hour = 0,
    unpriced = 0;
  for (const turn of turns) {
    const u = turn.usage;
    if (u.localCommand || turn.at > now) continue;
    const read = u.cachedInputTokens ?? 0;
    const write = u.cacheCreationTokens ?? 0;
    const priced = priceUsage(
      rates,
      {
        model: turn.model,
        reportedCostUsd: null,
        speed: "standard",
        totals: {
          uncachedInputTokens:
            Math.max(0, (u.inputTokens ?? 0) - read - write) + (u.otherUsage?.inputTokens ?? 0),
          cachedInputTokens: read,
          cacheCreationTokens: write,
          outputTokens: (u.outputTokens ?? 0) + (u.otherUsage?.outputTokens ?? 0),
          reasoningTokens: u.reasoningTokens ?? 0,
        },
      },
      overrides,
    );
    const usd = priced.costUsd;
    for (const entry of sums) {
      if (turn.at >= entry.start && applies(entry.b, turn.thread, turn.provider))
        entry.spent += usd;
    }
    if (filter !== undefined && filter !== turn.thread) continue;
    if (priced.costSource === "unpriced") unpriced++;
    total += usd;
    if (turn.at > now - 3600000) hour += usd;
    const add = (group: keyof typeof groups, key: string) =>
      groups[group].set(key, (groups[group].get(key) ?? 0) + usd);
    add("thread", turn.thread);
    add("run", turn.run);
    add("provider", turn.provider);
    add("model", turn.model);
    add("project", index.get(turn.thread)?.project ?? turn.thread);
    for (const id of owners(turn.thread)) add("owner", id);
  }
  const statuses = sums.map(({ b, start, spent }) => {
    const limit = b.limit + (b.topUp?.start === start ? b.topUp.amount : 0);
    const used = Math.round(spent * 1e10) / 1e10;
    return {
      ...b,
      limit,
      spent: used,
      warning: Math.max(0, ...b.thresholds.filter((p) => used * 100 >= limit * p)),
      blocked: b.hard && used >= limit,
    };
  });
  return { total, hour, unpriced, groups, statuses, applies, index };
}

export function checkSpend(
  result: ReturnType<typeof ledger>,
  id: string,
  provider: string,
  operation: "message.dispatch" | "delegate_task" | "deva_thread_launch",
  human: boolean,
  grants: Set<string>,
  destination?: { project: string; parent?: string | undefined },
): BudgetExhausted | undefined {
  const blocked = result.statuses.filter(
    (b) =>
      b.blocked &&
      (result.applies(b, id, provider) ||
        (operation !== "message.dispatch" &&
          b.scope === "provider" &&
          result.index.get(id)?.provider === b.target) ||
        (b.scope === "project" && destination?.project === b.target) ||
        (b.scope === "owner" &&
          destination?.parent !== undefined &&
          result.applies(b, destination.parent, provider))),
  );
  const denied = blocked.find(
    (b) => operation !== "message.dispatch" || !human || !grants.has(b.id),
  );
  if (denied) {
    const { scope, period, limit, spent, target } = denied;
    return { code: "budget_exhausted", scope, period, limit, spent, target };
  }
  for (const b of blocked) grants.delete(b.id);
  return undefined;
}

export function pollBalance(http: typeof fetch) {
  const cache = new Map<string, { until: number; value: Promise<number | null> }>();
  return (
    enabled: boolean,
    name: "openrouter" | "deepseek",
    key: string | undefined,
    now: number,
  ) => {
    if (!enabled || !key?.trim()) return Promise.resolve(null);
    const cached = cache.get(name);
    if (cached && cached.until > now) return cached.value;
    const value = (async () => {
      try {
        const response = await http(
          name === "deepseek"
            ? "https://api.deepseek.com/user/balance"
            : "https://openrouter.ai/api/v1/credits",
          {
            headers: { Authorization: "Bearer " + key },
            redirect: "error",
            signal: AbortSignal.timeout(4000),
          },
        );
        if (!response.ok) return null;
        const body = (await response.json()) as {
          data: { total_credits: number; total_usage: number };
          balance_infos: { currency: string; total_balance: string }[];
        };
        const usd =
          name === "deepseek"
            ? Number(body.balance_infos.find((item) => item.currency === "USD")?.total_balance)
            : body.data.total_credits - body.data.total_usage;
        return Number.isFinite(usd) ? usd : null;
      } catch {
        return null;
      }
    })();
    cache.set(name, { until: now + 60000, value });
    return value;
  };
}

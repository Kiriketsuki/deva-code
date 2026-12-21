import * as DateTime from "effect/DateTime";
import type { BudgetExhausted, MoneyMutation, SpendBudget, TurnTokenUsage } from "@deva/contracts";
import { priceUsage, type RateTable } from "./usagePricing.ts";

export interface AccountThread {
  readonly id: string;
  readonly project: string;
  readonly provider: string;
  readonly parent: string | null;
  readonly launcher?: string | null;
}
export interface Charge {
  readonly thread: string;
  readonly provider: string;
  readonly run: string;
  readonly model: string;
  readonly rateModel?: string;
  readonly at: number;
  readonly freeOrSubscription?: boolean;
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

export function windowFor(
  period: SpendBudget["period"],
  now: number,
  session: number,
  timeZone?: string,
) {
  if (period === "session") return { start: session };
  const unit = period === "monthly" ? "month" : period === "weekly" ? "week" : "day";
  const local = DateTime.makeZonedUnsafe(now, { timeZone: timeZone ?? DateTime.zoneMakeLocal() });
  const start = DateTime.startOf(local, unit, { weekStartsOn: 1 });
  const next = DateTime.add(
    start,
    unit === "month" ? { months: 1 } : { days: unit === "week" ? 7 : 1 },
  );
  return { start: DateTime.toEpochMillis(start), resetAt: DateTime.toEpochMillis(next) };
}

export function periodStart(
  period: SpendBudget["period"],
  now: number,
  session: number,
  timeZone?: string,
) {
  return windowFor(period, now, session, timeZone).start;
}

export function adjustBudget(
  budgets: readonly SpendBudget[],
  change: MoneyMutation,
  now: number,
  session: number,
) {
  if (change.type === "save") {
    const { topUp: _ignored, ...budget } = change.budget;
    const previous = budgets.find((b) => b.id === budget.id);
    const topUp =
      previous?.period === budget.period &&
      previous.scope === budget.scope &&
      previous.target === budget.target &&
      previous.topUp?.start === periodStart(previous.period, now, session, previous.timeZone)
        ? {
            amount: previous.topUp.amount,
            start: periodStart(budget.period, now, session, budget.timeZone),
          }
        : undefined;
    return [...budgets.filter((b) => b.id !== budget.id), topUp ? { ...budget, topUp } : budget];
  }
  if (change.type === "remove") return budgets.filter((b) => b.id !== change.id);
  if (change.type !== "topUp") return budgets;
  return budgets.map((b) => {
    if (b.id !== change.id) return b;
    const start = periodStart(b.period, now, session, b.timeZone);
    return {
      ...b,
      topUp: { start, amount: change.amount + (b.topUp?.start === start ? b.topUp.amount : 0) },
    };
  });
}

export function createLedger(
  index: ReadonlyMap<string, AccountThread>,
  rates: RateTable,
  overrides: RateTable,
  budgets: readonly SpendBudget[],
  now: number,
  session: number,
) {
  const owners = (id: string) => {
    const chain = new Set<string>();
    const pending = [id];
    for (const key of pending) {
      if (chain.has(key)) continue;
      chain.add(key);
      const thread = index.get(key);
      if (thread?.parent) pending.push(thread.parent);
      if (thread?.launcher) pending.push(thread.launcher);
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
  const bucket = () => ({
    total: 0,
    unpriced: 0,
    freeOrSubscriptionTurns: 0,
    recent: new Map<string, { at: number; usd: number }>(),
    groups: {
      owner: new Map<string, number>(),
      project: new Map<string, number>(),
      thread: new Map<string, number>(),
      model: new Map<string, number>(),
      run: new Map<string, number>(),
      provider: new Map<string, number>(),
    },
  });
  const all = bucket();
  const byThread = new Map<string, ReturnType<typeof bucket>>();
  const sums = budgets.map((b) => ({
    b,
    ...windowFor(b.period, now, session, b.timeZone),
    spent: 0,
  }));
  let expires = Math.min(Infinity, ...sums.map((s) => s.resetAt ?? Infinity));
  const entries = new Map<string, { turn: Charge; cost: number; unpriced: boolean }>();
  function apply(id: string, turn: Charge, cost: number, unpriced: boolean, sign: 1 | -1) {
    const usd = cost * sign;
    for (const entry of sums) {
      if (turn.at >= entry.start && applies(entry.b, turn.thread, turn.provider))
        entry.spent += usd;
    }
    const local = byThread.get(turn.thread) ?? bucket();
    byThread.set(turn.thread, local);
    for (const target of [all, local]) {
      target.total += usd;
      if (unpriced) target.unpriced += sign;
      if (turn.freeOrSubscription) target.freeOrSubscriptionTurns += sign;
      if (sign === -1) target.recent.delete(id);
      else if (turn.at > now - 3600000) target.recent.set(id, { at: turn.at, usd });
      const add = (group: keyof typeof target.groups, key: string) => {
        const map = target.groups[group];
        const next = (map.get(key) ?? 0) + usd;
        if (sign === -1 && Math.abs(next) < 1e-12) map.delete(key);
        else map.set(key, next);
      };
      add("provider", turn.provider);
      add("model", turn.model);
      if (target === local) add("run", turn.run);
      if (target === all) {
        add("thread", turn.thread);
        add("project", index.get(turn.thread)?.project ?? turn.thread);
        for (const owner of owners(turn.thread)) add("owner", owner);
      }
    }
  }
  function replace(id: string, turn: Charge | undefined, at: number) {
    const old = entries.get(id);
    if (old) {
      apply(id, old.turn, old.cost, old.unpriced, -1);
      entries.delete(id);
    }
    if (!turn || turn.usage.localCommand) return;
    if (turn.at > at) {
      expires = Math.min(expires, turn.at);
      return;
    }
    const u = turn.usage;
    const read = u.cachedInputTokens ?? 0;
    const write = u.cacheCreationTokens ?? 0;
    const priced = priceUsage(
      rates,
      {
        model: turn.model,
        ...(turn.rateModel === undefined ? {} : { rateModel: turn.rateModel }),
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
    const unpriced = priced.costSource === "unpriced";
    entries.set(id, { turn, cost: priced.costUsd, unpriced });
    apply(id, turn, priced.costUsd, unpriced, 1);
  }
  function report(at: number, filter?: string, includeHour = true) {
    const { total, unpriced, freeOrSubscriptionTurns, groups, recent } =
      filter === undefined ? all : (byThread.get(filter) ?? bucket());
    let hour = 0;
    if (includeHour)
      for (const [id, charge] of recent) {
        if (charge.at <= at - 3600000) recent.delete(id);
        else hour += charge.usd;
      }
    const statuses = sums.map(({ b, start, spent, resetAt }) => {
      const limit = b.limit + (b.topUp?.start === start ? b.topUp.amount : 0);
      const used = Math.round(spent * 1e10) / 1e10;
      return {
        ...b,
        ...(resetAt === undefined ? {} : { resetAt }),
        limit,
        spent: used,
        warning: Math.max(0, ...b.thresholds.filter((p) => used * 100 >= limit * p)),
        blocked: b.hard && used >= limit,
      };
    });
    return { total, hour, unpriced, freeOrSubscriptionTurns, groups, statuses, applies, index };
  }
  return { replace, report, expired: (at: number) => at >= expires };
}

export function checkSpend(
  result: ReturnType<ReturnType<typeof createLedger>["report"]>,
  id: string,
  provider: string,
  operation: "message.dispatch" | "delegate_task" | "deva_thread_launch",
  human: boolean,
  grants: ReadonlySet<string>,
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
    return { code: "budget_exhausted", budgetId: denied.id, scope, period, limit, spent, target };
  }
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

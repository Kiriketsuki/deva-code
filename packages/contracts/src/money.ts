import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const amount = Schema.Finite.check(Schema.isGreaterThan(0));
const scope = Schema.Literals(["global", "project", "owner", "provider", "thread"]);
const period = Schema.Literals(["daily", "weekly", "monthly", "session"]);
export const SpendBudget = Schema.Struct({
  id: TrimmedNonEmptyString,
  scope,
  target: TrimmedNonEmptyString,
  period,
  timeZone: Schema.optionalKey(
    TrimmedNonEmptyString.check(
      Schema.makeFilter((zone) => {
        try {
          new Intl.DateTimeFormat(undefined, { timeZone: zone }).resolvedOptions();
          return !/^[+-]/.test(zone);
        } catch {
          return false;
        }
      }),
    ),
  ),
  limit: amount,
  thresholds: Schema.Array(
    Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([75, 90]))),
  hard: Schema.Boolean,
  topUp: Schema.optionalKey(Schema.Struct({ start: Schema.Number, amount })),
});
export type SpendBudget = typeof SpendBudget.Type;
export const MoneyMutation = Schema.Union([
  Schema.Struct({ type: Schema.Literal("save"), budget: SpendBudget }),
  Schema.Struct({ type: Schema.Literal("remove"), id: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("topUp"), id: TrimmedNonEmptyString, amount }),
  Schema.Struct({
    type: Schema.Literal("override"),
    threadId: TrimmedNonEmptyString,
    id: TrimmedNonEmptyString,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("poll"), enabled: Schema.Boolean }),
]);
export type MoneyMutation = typeof MoneyMutation.Type;
export const BudgetExhausted = Schema.Struct({
  code: Schema.Literal("budget_exhausted"),
  budgetId: Schema.optionalKey(Schema.String),
  scope,
  period,
  target: Schema.String,
  limit: Schema.Number,
  spent: Schema.Number,
});
export type BudgetExhausted = typeof BudgetExhausted.Type;
const row = Schema.Struct({
  group: Schema.Literals(["owner", "project", "provider", "model", "thread", "run"]),
  name: Schema.String,
  usd: Schema.Number,
});
export const MoneySummary = Schema.Struct({
  total: Schema.Number,
  hour: Schema.Number,
  unpriced: Schema.Number,
  freeOrSubscriptionTurns: Schema.optionalKey(Schema.Number),
  metered: Schema.Boolean,
  waitingForBudget: Schema.optionalKey(Schema.Boolean),
  rows: Schema.Array(row),
  statuses: Schema.Array(
    Schema.Struct({
      ...SpendBudget.fields,
      resetAt: Schema.optionalKey(Schema.Number),
      spent: Schema.Number,
      warning: Schema.Number,
      blocked: Schema.Boolean,
      override: Schema.Boolean,
    }),
  ),
  polling: Schema.Boolean,
  balances: Schema.Array(Schema.Struct({ name: Schema.String, usd: Schema.NullOr(Schema.Number) })),
});
export type MoneySummary = typeof MoneySummary.Type;

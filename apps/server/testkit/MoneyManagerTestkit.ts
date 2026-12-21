import type { BudgetExhausted } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { MoneyManager } from "../src/usage/MoneyManager.ts";

export const exhausted = {
  code: "budget_exhausted",
  budgetId: "cap",
  scope: "global",
  target: "global",
  period: "daily",
  spent: 10,
  limit: 10,
} as const satisfies BudgetExhausted;

export const layer = (check: MoneyManager["Service"]["check"] = () => Effect.succeed(exhausted)) =>
  Layer.succeed(MoneyManager, {
    check,
    watch: () => Stream.empty,
    update: () => Effect.void,
  });

import { DecisionEngineTier, type DecisionEngineSettingsPatch } from "@deva/contracts";

export function routingCascade(order: readonly DecisionEngineTier[]) {
  return [...new Set([...order, ...DecisionEngineTier.literals])];
}

export function moveRoutingTier(
  order: readonly DecisionEngineTier[],
  index: number,
  offset: -1 | 1,
) {
  const next = routingCascade(order);
  const tier = next[index];
  const other = next[index + offset];
  if (tier && other) {
    next[index] = other;
    next[index + offset] = tier;
  }
  return next;
}

export const routingLimits = {
  confidenceThreshold: [50, 99, 100],
  scopeThreshold: [50, 99, 100],
  timeoutMs: [200, 5000, 1],
  cooldownSeconds: [5, 600, 1],
} as const;

export function routingNumberPatch(
  key: keyof typeof routingLimits,
  text: string,
): DecisionEngineSettingsPatch | null {
  const [min, max, scale] = routingLimits[key];
  const value = Number(text);
  return Number.isInteger(value) && value >= min && value <= max ? { [key]: value / scale } : null;
}

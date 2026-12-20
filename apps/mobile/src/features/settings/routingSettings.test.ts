import { DEFAULT_SERVER_SETTINGS, DEVA_TOOLKIT_IDS } from "@deva/contracts";
import { moveRoutingTier, routingCascade, routingNumberPatch } from "@deva/client-runtime/routing";
import { expect, it } from "vite-plus/test";
import { DEVA_TOOLKIT_LABELS } from "./environment-template-helpers";

it("keeps the routing toolkit and each cascade tier available on mobile", () => {
  expect(Object.keys(DEVA_TOOLKIT_LABELS).sort()).toEqual([...DEVA_TOOLKIT_IDS].sort());
  const order = routingCascade(["localLlm", "localLlm"]);
  expect(order).toEqual(["localLlm", "dekide", "textGeneration", "deterministic"]);
  expect(moveRoutingTier(order, 1, -1)).toEqual(
    DEFAULT_SERVER_SETTINGS.decisionEngine.cascadeOrder,
  );
  expect(moveRoutingTier(order, 0, -1)).toEqual(order);
});

it("converts percentages into sparse settings patches and rejects invalid safety limits", () => {
  expect(routingNumberPatch("confidenceThreshold", "99")).toEqual({ confidenceThreshold: 0.99 });
  expect(routingNumberPatch("scopeThreshold", "50")).toEqual({ scopeThreshold: 0.5 });
  expect(routingNumberPatch("cooldownSeconds", "5")).toEqual({ cooldownSeconds: 5 });
  expect(routingNumberPatch("timeoutMs", "5000")).toEqual({ timeoutMs: 5000 });
  expect(routingNumberPatch("timeoutMs", "199")).toBeNull();
  expect(routingNumberPatch("confidenceThreshold", "100")).toBeNull();
  expect(routingNumberPatch("scopeThreshold", "")).toBeNull();
  expect(routingNumberPatch("cooldownSeconds", "5.2")).toBeNull();
});

import { describe, expect, it } from "vite-plus/test";

import {
  buildSettlePolicyMenuAction,
  selectedThreadSettlePolicy,
  settlePolicyFromMenuEvent,
} from "./threadSettlePolicyMenu";

const gt = ((strings: TemplateStringsArray | { readonly context: string }) =>
  Array.isArray(strings)
    ? strings.join("")
    : (inner: TemplateStringsArray) => inner.join("")) as unknown as Parameters<
  typeof buildSettlePolicyMenuAction
>[0];

describe("selectedThreadSettlePolicy", () => {
  it("reads an override, the legacy opt-out, then inherit", () => {
    expect(selectedThreadSettlePolicy({ settlePolicy: "auto", autoSettleDisabledAt: null })).toBe(
      "auto",
    );
    expect(selectedThreadSettlePolicy({ autoSettleDisabledAt: "2026-12-20T00:00:00Z" })).toBe(
      "explicit",
    );
    expect(selectedThreadSettlePolicy({})).toBe("inherit");
  });
});

describe("settlePolicyFromMenuEvent", () => {
  it("maps policy events and ignores the rest", () => {
    expect(settlePolicyFromMenuEvent("settle-policy:immune")).toBe("immune");
    expect(settlePolicyFromMenuEvent("settle-policy:inherit")).toBe("inherit");
    expect(settlePolicyFromMenuEvent("settle-policy:bogus")).toBeNull();
    expect(settlePolicyFromMenuEvent("settle-policy-protections")).toBeNull();
    expect(settlePolicyFromMenuEvent("pin")).toBeNull();
  });
});

describe("buildSettlePolicyMenuAction", () => {
  it("shows what an Owner inherits and checks the stored choice", () => {
    const action = buildSettlePolicyMenuAction(gt, "inherit", "owner");
    expect(action.subtitle).toBe("Immune");
    expect(action.subactions?.map((item) => [item.id, item.state])).toEqual([
      ["settle-policy:inherit", "on"],
      ["settle-policy:immune", "off"],
      ["settle-policy:explicit", "off"],
      ["settle-policy:auto", "off"],
      ["settle-policy-protections", undefined],
    ]);
    expect(action.subactions?.at(-1)?.attributes?.disabled).toBe(true);
  });

  it("lets an override win over the Orch default", () => {
    const action = buildSettlePolicyMenuAction(gt, "auto", "orch");
    expect(action.subtitle).toBe("Auto");
    expect(action.subactions?.[0]?.subtitle).toBe("Explicit only");
  });
});

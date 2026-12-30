import { describe, expect, it } from "vite-plus/test";

import { buildSettlePolicyMenuAction, selectedThreadSettlePolicy } from "./threadSettlePolicyMenu";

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

describe("buildSettlePolicyMenuAction", () => {
  it("shows what an Owner inherits and links to the only editor", () => {
    const action = buildSettlePolicyMenuAction(gt, "inherit", "owner");
    expect(action.subtitle).toBe("Immune");
    expect(action.id).toBe("settle-policy");
    expect(action.subactions).toBeUndefined();
  });

  it("lets an override win over the Orch default", () => {
    const action = buildSettlePolicyMenuAction(gt, "auto", "orch");
    expect(action.subtitle).toBe("Auto");
    expect(buildSettlePolicyMenuAction(gt, "inherit", "orch").subtitle).toBe("Explicit only");
  });
});

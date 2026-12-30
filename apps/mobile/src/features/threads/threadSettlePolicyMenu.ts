import {
  roleDefaultSettlePolicy,
  type ThreadHierarchyRole,
  type ThreadSettlePolicy,
  type ThreadSettlePolicyOverride,
} from "@deva/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import type { useGT } from "gt-react-native";

type Gt = ReturnType<typeof useGT>;

/** The stored choice. The legacy auto-settle opt-out reads as Explicit only. */
export function selectedThreadSettlePolicy(thread: {
  readonly settlePolicy?: ThreadSettlePolicyOverride | null | undefined;
  readonly autoSettleDisabledAt?: string | null | undefined;
}): ThreadSettlePolicy {
  return thread.settlePolicy ?? (thread.autoSettleDisabledAt == null ? "inherit" : "explicit");
}

export function policyTitle(gt: Gt, policy: ThreadSettlePolicy): string {
  switch (policy) {
    case "inherit":
      return gt`Inherit from role`;
    case "immune":
      return gt({ context: "thread settle policy" })`Immune`;
    case "explicit":
      return gt({ context: "thread settle policy" })`Explicit only`;
    case "auto":
      return gt({ context: "thread settle policy" })`Auto`;
  }
}

export function policySubtitle(gt: Gt, policy: ThreadSettlePolicyOverride): string {
  switch (policy) {
    case "immune":
      return gt`Stays open after merges and inactivity. Agents cannot settle it.`;
    case "explicit":
      return gt`Settles only when someone settles it.`;
    case "auto":
      return gt`Follows the auto-settle settings.`;
  }
}

/** Owner threads inherit Immune and Orch threads inherit Explicit only. Other roles inherit Auto. */
export function buildSettlePolicyMenuAction(
  gt: Gt,
  selected: ThreadSettlePolicy,
  role: ThreadHierarchyRole | null | undefined,
): MenuAction {
  const roleDefault = roleDefaultSettlePolicy(role);
  const effective = selected === "inherit" ? roleDefault : selected;
  return {
    id: "settle-policy",
    title: gt`Settle policy`,
    subtitle: policyTitle(gt, effective),
    image: "timer",
  };
}

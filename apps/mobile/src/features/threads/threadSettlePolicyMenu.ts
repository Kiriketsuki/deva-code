import {
  roleDefaultSettlePolicy,
  THREAD_SETTLE_POLICIES,
  type ThreadHierarchyRole,
  type ThreadSettlePolicy,
  type ThreadSettlePolicyOverride,
} from "@deva/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import type { useGT } from "gt-react-native";

type Gt = ReturnType<typeof useGT>;

const MENU_EVENT_PREFIX = "settle-policy:";

/** The stored choice. The legacy auto-settle opt-out reads as Explicit only. */
export function selectedThreadSettlePolicy(thread: {
  readonly settlePolicy?: ThreadSettlePolicyOverride | null | undefined;
  readonly autoSettleDisabledAt?: string | null | undefined;
}): ThreadSettlePolicy {
  return thread.settlePolicy ?? (thread.autoSettleDisabledAt == null ? "inherit" : "explicit");
}

export function settlePolicyFromMenuEvent(event: string): ThreadSettlePolicy | null {
  if (!event.startsWith(MENU_EVENT_PREFIX)) return null;
  const policy = event.slice(MENU_EVENT_PREFIX.length);
  return THREAD_SETTLE_POLICIES.find((candidate) => candidate === policy) ?? null;
}

function policyTitle(gt: Gt, policy: ThreadSettlePolicy): string {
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

function policySubtitle(gt: Gt, policy: ThreadSettlePolicyOverride): string {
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
    subactions: [
      ...THREAD_SETTLE_POLICIES.map((policy): MenuAction => ({
        id: `${MENU_EVENT_PREFIX}${policy}`,
        title: policyTitle(gt, policy),
        subtitle: policy === "inherit" ? policyTitle(gt, roleDefault) : policySubtitle(gt, policy),
        state: policy === selected ? "on" : "off",
      })),
      {
        id: "settle-policy-protections",
        title: gt`Pins, open child threads, open waits and Needs You cards also keep it open.`,
        attributes: { disabled: true },
      },
    ],
  };
}

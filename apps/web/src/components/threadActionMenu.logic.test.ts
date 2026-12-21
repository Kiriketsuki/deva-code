import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@deva/contracts";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  settlePolicyFromMenuId,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  settlePolicy: "inherit",
  roleSettlePolicy: "auto",
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    settlePolicy: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it("offers broadcasts only on parents and locks them for readers", () => {
    const action = (hasHierarchyChildren: boolean, canOperate: boolean) =>
      buildThreadActionMenuItems({ ...baseState, hasHierarchyChildren, canOperate }).find(
        (item) => item.id === "broadcast",
      );
    expect(action(false, true)).toBeUndefined();
    expect(action(true, false)?.disabled).toBe(true);
    expect(action(true, true)).toMatchObject({ label: "Broadcast to active children" });
  });

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "priority",
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "settle-policy",
            "archive",
            "delete",
          ]
        : [
            "priority",
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "settle-policy",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("settle policy menu", () => {
  it("checks the stored choice and shows what an Owner inherits", () => {
    const item = buildThreadActionMenuItems({ ...baseState, roleSettlePolicy: "immune" }).find(
      (entry) => entry.id === "settle-policy",
    );
    expect(item?.detail).toBe("Immune");
    expect(item?.children?.map((child) => [child.id, child.checked === true])).toEqual([
      ["settle-policy:inherit", true],
      ["settle-policy:immune", false],
      ["settle-policy:explicit", false],
      ["settle-policy:auto", false],
      ["settle-policy:protections", false],
    ]);
    expect(item?.children?.[0]?.detail).toBe("Immune");
    expect(item?.children?.at(-1)?.disabled).toBe(true);
  });

  it("shows an override over the role default", () => {
    const item = buildThreadActionMenuItems({
      ...baseState,
      settlePolicy: "auto",
      roleSettlePolicy: "explicit",
    }).find((entry) => entry.id === "settle-policy");
    expect(item?.detail).toBe("Auto");
    expect(item?.children?.find((child) => child.checked)?.id).toBe("settle-policy:auto");
  });

  it("hides the menu when the server has no settle policies", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      supports: { ...baseState.supports, settlePolicy: false },
    });
    expect(items.some((entry) => entry.id === "settle-policy")).toBe(false);
  });

  it("maps each menu id to its policy", () => {
    expect(settlePolicyFromMenuId("settle-policy:inherit")).toBe("inherit");
    expect(settlePolicyFromMenuId("settle-policy:immune")).toBe("immune");
    expect(settlePolicyFromMenuId("settle-policy:explicit")).toBe("explicit");
    expect(settlePolicyFromMenuId("settle-policy:auto")).toBe("auto");
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "priority",
      "priority:P0",
      "priority:P1",
      "priority:P2",
      "priority:P3",
      "priority:hold",
      "priority:clear",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});

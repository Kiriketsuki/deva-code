import { describe, expect, it } from "vite-plus/test";

import { resolveExpandedDelegatedTaskKeys } from "./delegatedTaskExpansion";

const task = (threadKey: string, parentKey: string) =>
  ({ threadKey, parentKey }) as { threadKey: string; parentKey: string };

// root -> child -> grandchild
const tasksByParent = new Map([
  ["env:root", [task("env:child", "env:root")]],
  ["env:child", [task("env:grandchild", "env:child")]],
]);

describe("resolveExpandedDelegatedTaskKeys", () => {
  it("opens every ancestor of an open task, so the task row is listed", () => {
    expect([
      ...resolveExpandedDelegatedTaskKeys("env:grandchild", tasksByParent, new Map()),
    ]).toEqual(["env:child", "env:root"]);
  });

  it("opens nothing for a thread that is not a task, or when nothing is open", () => {
    expect(resolveExpandedDelegatedTaskKeys("env:root", tasksByParent, new Map()).size).toBe(0);
    expect(resolveExpandedDelegatedTaskKeys(null, tasksByParent, new Map()).size).toBe(0);
  });

  it("lets a tap close an automatic row and open any other", () => {
    const overrides = new Map([
      ["env:root", false],
      ["env:other", true],
    ]);
    const expanded = resolveExpandedDelegatedTaskKeys("env:grandchild", tasksByParent, overrides);
    expect(expanded.has("env:root")).toBe(false);
    expect(expanded.has("env:child")).toBe(true);
    expect(expanded.has("env:other")).toBe(true);
  });
});

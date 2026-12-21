import { EnvironmentId, ProjectId, ThreadId } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  collectDelegatedTaskAncestorKeys,
  collectDelegatedTaskAncestorKeysFromTasks,
  delegatedTaskMapsEqual,
  delegatedTaskParentKeyOf,
  delegatedTasksCoverCoordination,
  delegatedTasksEqual,
  isAppOwnedDelegatedThread,
  isProviderNativeSubagentLike,
  resolveDelegatedTaskSummary,
  resolveDelegatedTasksByParent,
  withDelegatedTaskDescendants,
} from "./threadDelegatedTasks.ts";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

type ShellOverrides = Partial<EnvironmentThreadShell> & {
  readonly creationSource?: "web" | "provider" | "server";
  readonly env?: EnvironmentId;
};

function keyOf(id: string, env: EnvironmentId = ENV_A): string {
  return scopedThreadKey(scopeThreadRef(env, ThreadId.make(id)));
}

/** Builds a shell the way the store does: `creationSource` lives on `source`, not on the row. */
function shell(id: string, overrides: ShellOverrides = {}): EnvironmentThreadShell {
  const { creationSource, env, ...rest } = overrides;
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: env ?? ENV_A,
    projectId: ProjectId.make("project-a"),
    title: id,
    createdAt: "2026-04-10T00:00:00.000Z",
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    delegatedFrom: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    latestRun: null,
    source: { ...v2ThreadShell, creationSource: creationSource ?? "web" },
    ...rest,
  };
  return thread as EnvironmentThreadShell;
}

function subagentShell(
  id: string,
  parentId: string,
  overrides: ShellOverrides & {
    readonly lineageExtra?: { sideChat?: boolean; workflowStep?: boolean };
  } = {},
): EnvironmentThreadShell {
  const { lineageExtra, ...rest } = overrides;
  return shell(id, {
    lineage: {
      parentThreadId: ThreadId.make(parentId),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make(parentId),
      ...lineageExtra,
    },
    ...rest,
  });
}

function running(): EnvironmentThreadShell["runtime"] {
  return { status: "running" } as unknown as EnvironmentThreadShell["runtime"];
}

describe("delegated task classification", () => {
  it("treats a provider-created subagent as a provider-native lookup", () => {
    const lookup = subagentShell("lookup", "parent", { creationSource: "provider" });
    expect(isProviderNativeSubagentLike(lookup)).toBe(true);
    expect(isAppOwnedDelegatedThread(lookup)).toBe(false);
    expect(delegatedTaskParentKeyOf(lookup)).toBeNull();
  });

  it("treats a delegate_task subagent as an app-owned delegated task", () => {
    const task = subagentShell("task", "parent", { creationSource: "server" });
    expect(isProviderNativeSubagentLike(task)).toBe(false);
    expect(isAppOwnedDelegatedThread(task)).toBe(true);
    expect(delegatedTaskParentKeyOf(task)).toBe(keyOf("parent"));
  });

  it("reads creationSource from the shell source when the row has none", () => {
    const lookup = subagentShell("lookup", "parent", { creationSource: "provider" });
    expect("creationSource" in lookup).toBe(false);
    expect(lookup.source.creationSource).toBe("provider");
    expect(isProviderNativeSubagentLike(lookup)).toBe(true);
  });

  it("treats a cross-environment delegatedFrom thread as app-owned", () => {
    const task = shell("remote-task", {
      env: ENV_B,
      delegatedFrom: {
        environmentId: ENV_A,
        threadId: ThreadId.make("parent"),
        title: "Parent",
      },
    });
    expect(isAppOwnedDelegatedThread(task)).toBe(true);
    expect(delegatedTaskParentKeyOf(task)).toBe(keyOf("parent", ENV_A));
  });

  it("excludes side chats, workflow steps, archived and deleted threads", () => {
    expect(
      isAppOwnedDelegatedThread(subagentShell("c", "p", { lineageExtra: { sideChat: true } })),
    ).toBe(false);
    expect(
      isAppOwnedDelegatedThread(subagentShell("w", "p", { lineageExtra: { workflowStep: true } })),
    ).toBe(false);
    expect(
      isAppOwnedDelegatedThread(subagentShell("a", "p", { archivedAt: "2026-04-11T00:00:00Z" })),
    ).toBe(false);
    expect(
      isAppOwnedDelegatedThread(subagentShell("d", "p", { deletedAt: "2026-04-11T00:00:00Z" })),
    ).toBe(false);
  });

  it("does not classify an ordinary or forked thread as a delegated task", () => {
    expect(isAppOwnedDelegatedThread(shell("plain"))).toBe(false);
    expect(
      isAppOwnedDelegatedThread(
        shell("fork", {
          lineage: {
            parentThreadId: ThreadId.make("p"),
            relationshipToParent: "fork",
            rootThreadId: ThreadId.make("p"),
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("resolveDelegatedTasksByParent", () => {
  it("maps present parents to app-owned children and leaves provider lookups out", () => {
    const threads = [
      shell("parent"),
      subagentShell("task-1", "parent", { creationSource: "server" }),
      subagentShell("lookup-1", "parent", { creationSource: "provider" }),
      subagentShell("orphan", "missing-parent", { creationSource: "server" }),
    ];
    const byParent = resolveDelegatedTasksByParent(threads);
    expect([...byParent.keys()]).toEqual([keyOf("parent")]);
    expect(byParent.get(keyOf("parent"))!.map((item) => item.threadKey)).toEqual([keyOf("task-1")]);
  });

  it("leaves settled tasks out of the nest", () => {
    const threads = [
      shell("parent"),
      subagentShell("open-task", "parent", { creationSource: "server" }),
      subagentShell("settled-task", "parent", {
        creationSource: "server",
        settledOverride: "settled",
      }),
    ];
    const items = resolveDelegatedTasksByParent(threads).get(keyOf("parent"))!;
    expect(items.map((item) => item.threadKey)).toEqual([keyOf("open-task")]);
  });

  it("nests grandchildren under their own delegated parent", () => {
    const threads = [
      shell("root"),
      subagentShell("child", "root", { creationSource: "server" }),
      subagentShell("grandchild", "child", { creationSource: "server" }),
    ];
    const byParent = resolveDelegatedTasksByParent(threads);
    expect(byParent.get(keyOf("child"))!.map((item) => item.threadKey)).toEqual([
      keyOf("grandchild"),
    ]);
  });

  it("sorts attention first, then working, then done, then newest, then key", () => {
    const threads = [
      shell("parent"),
      subagentShell("done-old", "parent", {
        creationSource: "server",
        updatedAt: "2026-04-10T00:00:00.000Z",
      }),
      subagentShell("done-new", "parent", {
        creationSource: "server",
        updatedAt: "2026-04-12T00:00:00.000Z",
      }),
      subagentShell("working", "parent", { creationSource: "server", runtime: running() }),
      subagentShell("approval", "parent", { creationSource: "server", hasPendingApprovals: true }),
    ];
    const items = resolveDelegatedTasksByParent(threads).get(keyOf("parent"))!;
    expect(items.map((item) => item.threadKey)).toEqual([
      keyOf("approval"),
      keyOf("working"),
      keyOf("done-new"),
      keyOf("done-old"),
    ]);
    expect(items.map((item) => item.bucket)).toEqual([
      "needs_attention",
      "working",
      "idle",
      "idle",
    ]);
    expect(items[0]!.status).toBe("approval");
  });

  it("ignores a rolled-up child request when it resolves the task's own status", () => {
    const threads = [
      shell("parent"),
      subagentShell("task", "parent", {
        creationSource: "server",
        pendingSubagentRequest: "approval",
        remoteWorking: true,
      }),
    ];
    const [item] = resolveDelegatedTasksByParent(threads).get(keyOf("parent"))!;
    expect(item!.bucket).toBe("idle");
  });

  it("is cycle safe", () => {
    const threads = [
      subagentShell("a", "b", { creationSource: "server" }),
      subagentShell("b", "a", { creationSource: "server" }),
      subagentShell("self", "self", { creationSource: "server" }),
    ];
    expect(() => resolveDelegatedTasksByParent(threads)).not.toThrow();
    expect(resolveDelegatedTasksByParent(threads).has(keyOf("self"))).toBe(false);
  });

  it("is deterministic across input order", () => {
    const threads = [
      shell("parent"),
      subagentShell("x", "parent", { creationSource: "server" }),
      subagentShell("y", "parent", { creationSource: "server" }),
    ];
    const forward = resolveDelegatedTasksByParent(threads).get(keyOf("parent"))!;
    const backward = resolveDelegatedTasksByParent([...threads].reverse()).get(keyOf("parent"))!;
    expect(backward.map((item) => item.threadKey)).toEqual(forward.map((item) => item.threadKey));
  });
});

describe("delegated task summary and equality", () => {
  it("counts running, attention and completed tasks", () => {
    const threads = [
      shell("parent"),
      subagentShell("a", "parent", { creationSource: "server", hasPendingApprovals: true }),
      subagentShell("b", "parent", { creationSource: "server", runtime: running() }),
      subagentShell("c", "parent", {
        creationSource: "server",
        latestRun: { status: "completed" } as unknown as EnvironmentThreadShell["latestRun"],
      }),
    ];
    const summary = resolveDelegatedTaskSummary(
      resolveDelegatedTasksByParent(threads).get(keyOf("parent"))!,
    );
    expect(summary).toEqual({
      totalCount: 3,
      runningCount: 1,
      attentionCount: 1,
      completedCount: 1,
    });
  });

  it("compares task lists by what a row shows, not by thread identity", () => {
    const before = resolveDelegatedTasksByParent([
      shell("parent"),
      subagentShell("a", "parent", { creationSource: "server" }),
    ]).get(keyOf("parent"))!;
    const sameContent = resolveDelegatedTasksByParent([
      shell("parent"),
      subagentShell("a", "parent", { creationSource: "server" }),
    ]).get(keyOf("parent"))!;
    const renamed = resolveDelegatedTasksByParent([
      shell("parent"),
      subagentShell("a", "parent", { creationSource: "server", title: "Renamed" }),
    ]).get(keyOf("parent"))!;
    expect(delegatedTasksEqual(before, sameContent)).toBe(true);
    expect(delegatedTasksEqual(before, renamed)).toBe(false);
    expect(delegatedTasksEqual(before, undefined)).toBe(false);
    expect(delegatedTasksEqual(undefined, undefined)).toBe(true);
  });
});

describe("collectDelegatedTaskAncestorKeys", () => {
  it("returns the delegated ancestor chain, nearest first", () => {
    const threads = [
      shell("root"),
      subagentShell("child", "root", { creationSource: "server" }),
      subagentShell("grandchild", "child", { creationSource: "server" }),
    ];
    expect(collectDelegatedTaskAncestorKeys(keyOf("grandchild"), threads)).toEqual([
      keyOf("child"),
      keyOf("root"),
    ]);
    expect(collectDelegatedTaskAncestorKeys(keyOf("root"), threads)).toEqual([]);
  });

  it("stops at a cycle and at the depth cap", () => {
    const cyclic = [
      subagentShell("a", "b", { creationSource: "server" }),
      subagentShell("b", "a", { creationSource: "server" }),
    ];
    expect(collectDelegatedTaskAncestorKeys(keyOf("a"), cyclic)).toEqual([keyOf("b")]);

    const chain = [shell("n0")];
    for (let i = 1; i <= 12; i += 1) {
      chain.push(subagentShell(`n${i}`, `n${i - 1}`, { creationSource: "server" }));
    }
    expect(collectDelegatedTaskAncestorKeys(keyOf("n12"), chain)).toHaveLength(8);
  });

  it("does not walk through a provider-native lookup", () => {
    const threads = [
      shell("root"),
      subagentShell("lookup", "root", { creationSource: "provider" }),
      subagentShell("below", "lookup", { creationSource: "server" }),
    ];
    expect(collectDelegatedTaskAncestorKeys(keyOf("below"), threads)).toEqual([keyOf("lookup")]);
    expect(collectDelegatedTaskAncestorKeys(keyOf("lookup"), threads)).toEqual([]);
  });
});

describe("withDelegatedTaskDescendants", () => {
  const group = (id: string) =>
    ({ id, name: id }) as unknown as NonNullable<EnvironmentThreadShell["group"]>;

  it("adds ungrouped delegated descendants of the selected threads, in input order", () => {
    const parent = shell("parent", { group: group("g1") });
    const child = subagentShell("child", "parent", { creationSource: "server" });
    const grandchild = subagentShell("grandchild", "child", { creationSource: "server" });
    const lookup = subagentShell("lookup", "parent", { creationSource: "provider" });
    const stranger = shell("stranger");
    const all = [stranger, grandchild, lookup, child, parent];
    const result = withDelegatedTaskDescendants(all, [parent]);
    expect(result.map((thread) => thread.id)).toEqual(["grandchild", "child", "parent"]);
  });

  it("leaves a task that sits in another group out", () => {
    const parent = shell("parent", { group: group("g1") });
    const elsewhere = subagentShell("elsewhere", "parent", {
      creationSource: "server",
      group: group("g2"),
    });
    expect(withDelegatedTaskDescendants([parent, elsewhere], [parent])).toEqual([parent]);
  });

  it("returns the selection itself when nothing is added", () => {
    const parent = shell("parent");
    const selected = [parent];
    expect(withDelegatedTaskDescendants([parent], selected)).toBe(selected);
  });

  it("is cycle safe", () => {
    const a = subagentShell("a", "b", { creationSource: "server" });
    const b = subagentShell("b", "a", { creationSource: "server" });
    expect(withDelegatedTaskDescendants([a, b], [a]).map((thread) => thread.id)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("collectDelegatedTaskAncestorKeysFromTasks", () => {
  it("walks the task map up from a task, nearest first", () => {
    const threads = [
      shell("root"),
      subagentShell("child", "root", { creationSource: "server" }),
      subagentShell("grandchild", "child", { creationSource: "server" }),
    ];
    const byParent = resolveDelegatedTasksByParent(threads);
    expect(collectDelegatedTaskAncestorKeysFromTasks(keyOf("grandchild"), byParent)).toEqual([
      keyOf("child"),
      keyOf("root"),
    ]);
    expect(collectDelegatedTaskAncestorKeysFromTasks(keyOf("root"), byParent)).toEqual([]);
    expect(collectDelegatedTaskAncestorKeysFromTasks(null, byParent)).toEqual([]);
  });

  it("stops at a cycle and at the depth cap", () => {
    const cyclic = resolveDelegatedTasksByParent([
      subagentShell("a", "b", { creationSource: "server" }),
      subagentShell("b", "a", { creationSource: "server" }),
    ]);
    expect(collectDelegatedTaskAncestorKeysFromTasks(keyOf("a"), cyclic)).toEqual([keyOf("b")]);

    const chain = [shell("n0")];
    for (let i = 1; i <= 12; i += 1) {
      chain.push(subagentShell(`n${i}`, `n${i - 1}`, { creationSource: "server" }));
    }
    expect(
      collectDelegatedTaskAncestorKeysFromTasks(keyOf("n12"), resolveDelegatedTasksByParent(chain)),
    ).toHaveLength(8);
  });
});

describe("delegatedTaskMapsEqual", () => {
  const build = (title: string, runtime?: EnvironmentThreadShell["runtime"]) =>
    resolveDelegatedTasksByParent([
      shell("root"),
      subagentShell("child", "root", { creationSource: "server", title, runtime: runtime ?? null }),
    ]);

  it("treats two builds of the same content as equal", () => {
    expect(delegatedTaskMapsEqual(build("Task"), build("Task"))).toBe(true);
  });

  it("detects a changed title, status or parent set", () => {
    expect(delegatedTaskMapsEqual(build("Task"), build("Renamed"))).toBe(false);
    expect(delegatedTaskMapsEqual(build("Task"), build("Task", running()))).toBe(false);
    expect(delegatedTaskMapsEqual(build("Task"), new Map())).toBe(false);
  });
});

describe("delegatedTasksCoverCoordination", () => {
  const coordination = (total: number) =>
    ({ totalActiveChildCount: total }) as Parameters<typeof delegatedTasksCoverCoordination>[0];
  const summary = (running: number, attention: number) => ({
    totalCount: running + attention,
    runningCount: running,
    attentionCount: attention,
    completedCount: 0,
  });

  it("covers a pill when the tasks account for every active child", () => {
    expect(delegatedTasksCoverCoordination(coordination(2), summary(1, 1))).toBe(true);
    expect(
      delegatedTasksCoverCoordination(
        { totalActiveChildCount: 2, nestedActiveCount: 1 },
        summary(1, 1),
      ),
    ).toBe(false);
  });

  it("does not cover a pill that counts more children than the tasks", () => {
    expect(delegatedTasksCoverCoordination(coordination(3), summary(1, 1))).toBe(false);
  });

  it("does not cover without tasks or without coordination", () => {
    expect(delegatedTasksCoverCoordination(coordination(1), undefined)).toBe(false);
    expect(delegatedTasksCoverCoordination(undefined, summary(1, 0))).toBe(false);
  });
});

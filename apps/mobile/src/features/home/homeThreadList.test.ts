import type { EnvironmentProject, EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildHomeProjectScopes } from "./homeThreadList";
import { buildNexus, initialNexusPosition, nexusFrame, showNexusParent } from "./nexus.logic";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems } from "../threads/threadList";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

describe("home project scopes", () => {
  it("filters threads across both scratch hosts while retaining the selected environment boundary", () => {
    const localEnvironmentId = EnvironmentId.make("local");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("scratch-local"),
        title: "No project",
        workspaceRoot: "/local/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("scratch-remote"),
        title: "No project",
        workspaceRoot: "/remote/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("ordinary"),
        title: "No project",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.id,
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "separate",
    });
    expect(scopes).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch)!;
    const filtered = buildThreadListItems({
      threads,
      environmentId: null,
      projectRefs: scratchScope.projectRefs,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(filtered.items.map((item) => item.thread.id).sort()).toEqual(
      threads
        .slice(0, 2)
        .map((thread) => thread.id)
        .sort(),
    );
    const remoteScopes = buildHomeProjectScopes({
      projects,
      environmentId: remoteEnvironmentId,
      projectGroupingMode: "separate",
    });
    const remoteScratch = remoteScopes.find((scope) => scope.representative.isScratch)!;
    expect(remoteScratch.key).toBe(scratchScope.key);
    expect(remoteScratch.projectRefs).toEqual([
      { environmentId: remoteEnvironmentId, projectId: projects[1]!.id },
    ]);
    expect(
      buildThreadListItems({
        threads,
        environmentId: remoteEnvironmentId,
        projectRefs: remoteScratch.projectRefs,
        searchQuery: "",
        now: "2026-06-01T00:00:00.000Z",
      }).items.map((item) => item.thread.id),
    ).toEqual([threads[1]!.id]);
  });

  it("does not merge unrelated repositories that share a title", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const projects = ["one", "two"].map((name) =>
      makeProject({
        environmentId,
        id: ProjectId.make(`project-${name}`),
        title: "app",
        repositoryIdentity: {
          canonicalKey: `github.com/example/${name}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${name}.git`,
          },
        },
      }),
    );

    expect(
      buildHomeProjectScopes({
        projects,
        environmentId: null,
        projectGroupingMode: "repository",
      }),
    ).toHaveLength(2);
  });
});

describe("Nexus navigation", () => {
  const node = (id: string, parent?: string, environment = "local") =>
    makeThread({
      id: ThreadId.make(id),
      environmentId: EnvironmentId.make(environment),
      projectId: ProjectId.make("project"),
      title: id,
      hierarchyParentThreadId: parent ? ThreadId.make(parent) : null,
    });

  it("keeps missing parents separate from another environment with the same thread id", () => {
    const owner = node("owner");
    const local = node("worker", "owner");
    const remote = node("worker", "owner", "remote");
    const index = buildNexus([[owner], [local, remote]]);
    const frame = nexusFrame(index, initialNexusPosition(index));
    expect(frame.points.map(({ node }) => node.thread)).toEqual([owner, local]);
    const roots = nexusFrame(index, showNexusParent(index, frame.branch!));
    expect(roots.points.map(({ node }) => node.thread)).toEqual([owner, remote]);
    expect(roots.selected?.thread).toBe(owner);
  });

  it("finds the right page when returning from a deep branch and clamps after a refresh", () => {
    const owner = node("owner");
    const workers = Array.from({ length: 1000 }, (_, i) => node(`worker-${i}`, "owner"));
    const leaf = node("leaf", "worker-999");
    const index = buildNexus([[owner], workers, [leaf]]);
    const last = Array.from(index.nodesByKey.values()).find(
      ({ thread }) => thread === workers[999],
    )!;
    const position = showNexusParent(index, last);
    const frame = nexusFrame(index, position);
    expect(frame.page).toBe(333);
    expect(frame.selected?.thread).toBe(workers[999]);
    expect(frame.points.map(({ node }) => node.thread)).toEqual([owner, workers[999], leaf]);
    const updated = nexusFrame(buildNexus([[owner], workers.slice(0, 2)]), position);
    expect(updated.page).toBe(0);
    expect(updated.selected?.thread).toBe(owner);
    expect(nexusFrame(buildNexus([]), position).points).toEqual([]);
  });

  it("shows roots once after a reporting loop and never draws a partial third row", () => {
    const cycle = buildNexus([[node("one", "two"), node("two", "one")]]);
    const loop = nexusFrame(cycle, initialNexusPosition(cycle));
    expect(loop.points).toHaveLength(2);
    expect(loop.branch?.threadKey).toBe(cycle.brokenCycleKeys[0]);
    const index = buildNexus([
      [node("owner"), node("lead", "owner")],
      Array.from({ length: 10 }, (_, i) => node(`worker-${i}`, "lead")),
    ]);
    const frame = nexusFrame(index, initialNexusPosition(index));
    expect(frame.points.map(({ node }) => node.thread.title)).toEqual(["owner", "lead"]);
  });
});

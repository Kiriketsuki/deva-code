import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  type SirkeLoop,
} from "@deva/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Layer from "effect/Layer";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createMemoryEnvironmentAtoms, pickActiveSirkeLoopForThread } from "./memory.ts";

function makeLoop(overrides: Partial<SirkeLoop> = {}): SirkeLoop {
  return {
    sirkeId: "srk_01",
    title: "Auth middleware loop",
    slug: "auth-middleware",
    status: "open",
    depth: 1,
    maxDepth: 3,
    budget: 6,
    author: "orch",
    summary: "Investigate auth loop",
    account: "personal",
    repo: "owner/deva-code",
    problemId: null,
    attemptId: null,
    winnerRecordId: null,
    bestRecordId: null,
    openFindings: ["missing guard"],
    axesUsedByDepth: { "1": ["A", "B"] },
    spokes: [],
    statusLine: "1 open finding",
    escalated: false,
    created: "2026-12-19T00:00:00.000Z",
    updated: "2026-12-19T01:00:00.000Z",
    threadId: null,
    ...overrides,
  };
}

describe("pickActiveSirkeLoopForThread", () => {
  it("prefers direct threadId matches over repo or slug matches", () => {
    const repoMatch = makeLoop({
      sirkeId: "srk_repo",
      repo: "owner/deva-code",
      updated: "2026-12-19T03:00:00.000Z",
    });
    const threadMatch = makeLoop({
      sirkeId: "srk_thread",
      repo: "other/repo",
      threadId: "thread-42",
      updated: "2026-12-19T02:00:00.000Z",
    });

    const picked = pickActiveSirkeLoopForThread([repoMatch, threadMatch], {
      threadId: "thread-42",
      repoName: "deva-code",
    });

    expect(picked?.sirkeId).toBe("srk_thread");
  });

  it("matches spoke threadId as a direct match", () => {
    const spokeMatch = makeLoop({
      sirkeId: "srk_spoke",
      repo: "other/repo",
      spokes: [
        {
          id: "rec_1",
          depth: 1,
          axis: "A",
          status: "running",
          author: "worker-1",
          summary: "Spoke A",
          branch: "fix/a",
          threadId: "thread-spoke-a",
        },
      ],
    });

    const picked = pickActiveSirkeLoopForThread([spokeMatch], {
      threadId: "thread-spoke-a",
    });

    expect(picked?.sirkeId).toBe("srk_spoke");
  });

  it("falls back to repo leaf name or slug match in branch/title and skips inactive loops", () => {
    const closedLoop = makeLoop({
      sirkeId: "srk_closed",
      status: "closed",
      threadId: "thread-99",
    });
    const slugLoop = makeLoop({
      sirkeId: "srk_slug",
      repo: "unrelated/repo",
      slug: "kioku-memory",
    });

    expect(
      pickActiveSirkeLoopForThread([closedLoop, slugLoop], {
        threadId: "thread-99",
        branch: "feature/46-kioku-memory",
      })?.sirkeId,
    ).toBe("srk_slug");
  });
});

describe("createMemoryEnvironmentAtoms", () => {
  it("exposes all memory RPC queries and guarded commands with permission scopes", () => {
    const runtime = Atom.runtime(Layer.empty as unknown as Layer.Layer<EnvironmentRegistry>);
    const memory = createMemoryEnvironmentAtoms(runtime);

    expect(typeof memory.memoryGraphGet).toBe("function");
    expect(typeof memory.memoryGitStatus).toBe("function");
    expect(typeof memory.memorySirkeList).toBe("function");
    expect(typeof memory.memorySirkeGet).toBe("function");

    expect(memory.memoryGitSync.requiredScopes()).toEqual([AuthSourceControlWriteScope]);
    expect(typeof memory.memoryGitSync.permissionAtom).toBe("function");

    const orchestrationCommands = [
      memory.memoryFactUpsert,
      memory.memoryFactRetire,
      memory.memoryFactLink,
      memory.memoryFactUnlink,
      memory.memorySimCite,
      memory.memorySimPredict,
      memory.memorySimObserve,
      memory.memoryProblemMerge,
      memory.memorySirkeOpen,
      memory.memorySirkeVerdict,
      memory.memorySirkeSpoke,
      memory.memorySirkeCompare,
      memory.memorySirkeDecide,
      memory.memorySirkeEscalate,
    ];
    for (const command of orchestrationCommands) {
      expect(command.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      expect(typeof command.permissionAtom).toBe("function");
    }
  });
});

import type {
  KiokuAttempt,
  KiokuFact,
  KiokuFactLink,
  KiokuGitSyncStatus,
  KiokuMemoryGraphSnapshot,
  MemoryGraphProblem,
  KiokuSirkeLoop,
  KiokuSirkeRecord,
} from "@deva/contracts";

export const FALLBACK_GIT_SYNC: KiokuGitSyncStatus = {
  configured: false,
  repoDir: null,
  isGitRepo: false,
  branch: null,
  dirtyCount: 0,
  aheadCount: 0,
  behindCount: 0,
  hasRemote: false,
  lastError: null,
};

const TS1 = "2026-12-18T09:00:00.000Z";
const TS2 = "2026-12-18T14:30:00.000Z";
const TS3 = "2026-12-19T08:15:00.000Z";

interface SampleScope {
  readonly account: string;
  readonly repo: string;
}

function sampleFacts({ account, repo }: SampleScope): ReadonlyArray<KiokuFact> {
  const base = { account, repo, status: "active", source: null } as const;
  return [
    {
      ...base,
      id: "F-001",
      type: "project",
      name: "Keep raw RPC clients inside rpc/",
      description: "Architecture rule",
      body: "UI state and screens call runtime commands instead of accessing RpcSession directly.",
      retired: null,
      actor: "arch-lead",
      created: TS1,
      updated: TS2,
    },
    {
      ...base,
      id: "F-002",
      type: "project",
      name: "Force layout must settle to 0 FPS",
      description: "Performance rule",
      body: "Once kinetic energy and max displacement cross threshold, stop ticking until dragged or reheated.",
      retired: null,
      actor: "ui-eng",
      created: TS1,
      updated: TS3,
    },
    {
      ...base,
      id: "F-003",
      type: "reference",
      name: "Independent judge invariant for SIM",
      description: "Kioku gate",
      body: "Observing an attempt requires a judge distinct from the attempt author and non-empty evidence.",
      retired: null,
      actor: "sim-owner",
      created: TS1,
      updated: TS2,
    },
    {
      ...base,
      id: "F-004",
      type: "user",
      name: "Prefer calm neutral surfaces with semantic accents",
      description: "Design preference",
      body: "Reserve strong accent color for active focus, winners, and warning states.",
      repo: "",
      retired: null,
      actor: "owner",
      created: TS1,
      updated: TS1,
    },
    {
      ...base,
      id: "F-005",
      type: "project",
      name: "Check memory write scopes",
      description: "Auth seam",
      body: "Use the shared RPC permissions for memory writes.",
      retired: null,
      actor: "arch-lead",
      created: TS2,
      updated: TS3,
    },
    {
      ...base,
      id: "F-006",
      type: "project",
      name: "Legacy continuous requestAnimationFrame spring loop",
      description: "Superseded prototype",
      body: "Superseded because un-damped continuous frames pegged 120Hz laptops.",
      status: "retired",
      retired: "Superseded by damped settle",
      actor: "ui-eng",
      created: TS1,
      updated: TS3,
    },
  ];
}

function sampleProblems({ account, repo }: SampleScope): ReadonlyArray<MemoryGraphProblem> {
  return [
    {
      id: "P-001",
      slug: "gpu-peg-on-large-graph",
      name: "Large memory graph pegs GPU at 120Hz",
      notes: "Continuous un-damped physics ticks with O(N^2) repulsion over 250 nodes.",
      status: "open",
      actor: "owner",
      domain: "",
      openedRound: "",
      statusReason: "",
      cites: 0,
      aliases: ["P-000"],
      account,
      repo,
      created: TS1,
      updated: TS3,
    },
    {
      id: "P-002",
      slug: "read-only-write-leak",
      name: "Read-only session attempted memory mutation",
      notes: "Write commands lacked client-side permissionAtom and scope guard.",
      status: "closed",
      actor: "owner",
      domain: "",
      openedRound: "",
      statusReason: "",
      cites: 0,
      aliases: [],
      account,
      repo,
      created: TS1,
      updated: TS2,
    },
  ];
}

function sampleAttempts({ account, repo }: SampleScope): ReadonlyArray<KiokuAttempt> {
  const base = {
    account,
    repo,
    domain: "",
    round: "",
    sample: "",
    axis: "",
    assumption: "",
    accepted: true,
    backfilled: false,
    predicted: [],
  } as const;
  return [
    {
      ...base,
      id: "A-001",
      problem: "P-001",
      author: "agent-alpha",
      what: "Throttle requestAnimationFrame to 30fps without settling",
      files: ["packages/client-runtime/src/state/memoryGraphLayout.ts"],
      created: TS1,
      observation: {
        judge: "reviewer-beta",
        evidence: "Idle tab still redraws every 33ms after layout stops moving.",
        fixed: [],
        missed: ["idle repaint"],
        passed: 1,
        total: 3,
        ts: TS2,
        eid: "",
      },
      status: "observed",
    },
    {
      ...base,
      id: "A-002",
      problem: "P-002",
      author: "agent-alpha",
      what: "Guard memory.* write methods with AuthOrchestrationOperateScope",
      files: ["packages/contracts/src/clientRpcPermissions.ts"],
      created: TS1,
      observation: {
        judge: "reviewer-beta",
        evidence: "Read-only session permissionAtom evaluates false and rejects writes.",
        fixed: ["write leak"],
        missed: [],
        passed: 4,
        total: 4,
        ts: TS2,
        eid: "",
      },
      status: "observed",
    },
    {
      ...base,
      id: "A-003",
      problem: "P-001",
      author: "agent-gamma",
      what: "Damped spatial-grid layout settles to 0 ticks under 240 steps for 250 nodes",
      files: ["packages/client-runtime/src/state/memoryGraphLayout.ts"],
      created: TS3,
      observation: null,
      status: "pending",
    },
  ];
}

function sampleLinks({ account, repo }: SampleScope): ReadonlyArray<KiokuFactLink> {
  const base = { account, repo, actor: "owner" } as const;
  return [
    {
      ...base,
      fromId: "F-002",
      toId: "F-006",
      edgeType: "supersedes",
      note: "Damped settle replaces continuous rAF loop",
      weight: 1.2,
      created: TS2,
      updated: TS3,
    },
    {
      ...base,
      fromId: "F-002",
      toId: "P-001",
      edgeType: "belongs_to",
      note: "Design constraint for GPU peg fix",
      weight: 1.0,
      created: TS2,
      updated: TS2,
    },
    {
      ...base,
      fromId: "F-005",
      toId: "F-001",
      edgeType: "relates_to",
      note: "Keeps permission seam aligned with RPC boundary",
      weight: 1.0,
      created: TS2,
      updated: TS2,
    },
    {
      ...base,
      fromId: "F-005",
      toId: "P-002",
      edgeType: "belongs_to",
      note: "",
      weight: 1.0,
      created: TS2,
      updated: TS2,
    },
  ];
}

function sampleLoops({ account, repo }: SampleScope): ReadonlyArray<KiokuSirkeLoop> {
  return [
    {
      id: "S-001",
      slug: "graph-settle-beam",
      title: "Orthogonal beam for 250-node graph settling",
      status: "open",
      account,
      repo,
      author: "orch-1",
      summary: "Compare damping + spatial grid against pure radial tree and quadtree.",
      problemId: "P-001",
      attemptId: "A-003",
      maxDepth: 3,
      maxDepthSeen: 2,
      budget: 6,
      spokeCount: 4,
      recordCount: 5,
      winnerRecordId: "R-003",
      bestRecordId: "R-005",
      created: TS2,
      updated: TS3,
    },
  ];
}

const NO_LINKS = {
  assumption: null,
  scores: null,
  attemptId: null,
  winnerRecordId: null,
  bestRecordId: null,
} as const;

function sampleRecords(): ReadonlyArray<KiokuSirkeRecord> {
  const base = { sirkeId: "S-001", problemId: "P-001" } as const;
  return [
    {
      ...base,
      ...NO_LINKS,
      id: "R-001",
      parentRecordId: null,
      op: "spoke",
      kind: "spoke",
      depth: 0,
      axis: "",
      axisLabel: "",
      status: "no-go",
      author: "agent-alpha",
      summary: "Baseline O(N^2) pairwise repulsion without settle gate",
      findings: ["Excessive idle repaints"],
      evidence: ["250-node step cost scales quadratically"],
      attemptId: "A-001",
      created: TS2,
    },
    {
      ...base,
      ...NO_LINKS,
      id: "R-002",
      parentRecordId: "R-001",
      op: "probe",
      kind: "spoke",
      depth: 1,
      axis: "A",
      axisLabel: "premise",
      status: "no-go",
      author: "probe-a",
      summary: "Static precomputed grid without spring relaxation",
      findings: ["Hides cluster topology"],
      evidence: ["Edges cross densely across unrelated clusters"],
      assumption: "Users do not need force clustering",
      scores: { readability: 0.4, speed: 1.0 },
      created: TS2,
    },
    {
      ...base,
      ...NO_LINKS,
      id: "R-003",
      parentRecordId: "R-001",
      op: "probe",
      kind: "spoke",
      depth: 1,
      axis: "B",
      axisLabel: "approach",
      status: "winner",
      author: "probe-b",
      summary: "Damped velocity + spatial hash grid culling (>60 nodes) + zero-tick settle",
      findings: ["Converges under 180 iterations for 250 nodes", "Zero ticks after settle"],
      evidence: ["Referential identity preserved on post-settle steps"],
      scores: { readability: 0.92, speed: 0.96 },
      attemptId: "A-003",
      winnerRecordId: "R-003",
      created: TS2,
    },
    {
      ...base,
      ...NO_LINKS,
      id: "R-004",
      parentRecordId: "R-001",
      op: "probe",
      kind: "spoke",
      depth: 1,
      axis: "C",
      axisLabel: "scope",
      status: "pruned",
      author: "probe-c",
      summary: "Hard-cap graph at 50 nodes",
      findings: ["Drops legitimate workspace memory"],
      evidence: ["Fails 250-node target"],
      created: TS2,
    },
    {
      ...base,
      ...NO_LINKS,
      id: "R-005",
      parentRecordId: "R-003",
      op: "turn",
      kind: "turn",
      depth: 2,
      axis: "B",
      axisLabel: "approach",
      status: "passed",
      author: "probe-b",
      summary: "Add viewport culling and interactive node pin/release reheat",
      findings: ["Dragging re-settles cleanly without pegging GPU"],
      evidence: ["250-node viewport culling trims off-screen nodes"],
      scores: { readability: 0.95, speed: 0.98 },
      bestRecordId: "R-005",
      created: TS3,
    },
  ];
}

export function createSampleMemoryGraphSnapshot(scope?: {
  readonly account?: string;
  readonly repo?: string;
}): KiokuMemoryGraphSnapshot {
  const resolved: SampleScope = {
    account: scope?.account?.trim() || "personal",
    repo: scope?.repo?.trim() || "deva-code",
  };
  return {
    schemaVersion: 1,
    scope: { ...resolved, allScopes: true },
    facts: sampleFacts(resolved),
    problems: sampleProblems(resolved),
    attempts: sampleAttempts(resolved),
    factLinks: sampleLinks(resolved),
    sirkeLoops: sampleLoops(resolved),
    sirkeRecords: sampleRecords(),
    gitSync: { ...FALLBACK_GIT_SYNC },
    source: "fallback",
    generatedAt: TS3,
  };
}

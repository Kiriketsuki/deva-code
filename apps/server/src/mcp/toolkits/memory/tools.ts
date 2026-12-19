import {
  KiokuAttempt,
  KiokuFact,
  KiokuFactEdgeType,
  KiokuFactLink,
  KiokuFactType,
  KiokuProblem,
  MemoryFactUnlinkResult,
  MemorySirkeGetResult,
  MemorySirkeListResult,
  OrchestratorMcpFailure,
  SirkeAxisOrEmpty,
  SirkeCompareStatus,
  SirkeDecideStatus,
  SirkeDepth,
  SirkeEscalateStatus,
  SirkeLoop,
  SirkeRecord,
  SirkeSpokeKind,
  SirkeSpokeStatus,
  SirkeStatus,
  SirkeVerdictStatus,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as KiokuMemoryService from "../../../memory/KiokuMemoryService.ts";
import * as SirkeEngineService from "../../../memory/SirkeEngineService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const sharedMemory = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    KiokuMemoryService.KiokuMemoryService,
  ],
};

const sharedSirke = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SirkeEngineService.SirkeEngineService,
  ],
};

const scopeFields = {
  account: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(Schema.String),
  actor: Schema.optionalKey(Schema.String),
};

const queryScopeFields = {
  account: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(Schema.String),
  allScopes: Schema.optionalKey(Schema.Boolean),
};

const sirkeContextFields = {
  parentRecordId: Schema.optionalKey(Schema.String),
  problemId: Schema.optionalKey(Schema.String),
  attemptId: Schema.optionalKey(Schema.String),
  assumption: Schema.optionalKey(Schema.String),
  ...scopeFields,
};

const FactAddTool = Tool.make("deva_fact_add", {
  ...sharedMemory,
  description: "Save a new memory fact (user, project, reference, or decision).",
  parameters: Schema.Struct({
    type: KiokuFactType,
    name: Schema.String,
    body: Schema.String,
    description: Schema.optionalKey(Schema.String),
    ...scopeFields,
  }),
  success: Schema.Struct({ fact: KiokuFact }),
})
  .annotate(Tool.Title, "Save memory fact")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const FactUpdateTool = Tool.make("deva_fact_update", {
  ...sharedMemory,
  description: "Update an existing memory fact by id.",
  parameters: Schema.Struct({
    id: Schema.String,
    type: KiokuFactType,
    name: Schema.String,
    body: Schema.String,
    description: Schema.optionalKey(Schema.String),
    reactivate: Schema.optionalKey(Schema.Boolean),
    ...scopeFields,
  }),
  success: Schema.Struct({ fact: KiokuFact }),
})
  .annotate(Tool.Title, "Update memory fact")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const FactSearchTool = Tool.make("deva_fact_search", {
  ...sharedMemory,
  description: "Full-text search memory facts.",
  parameters: Schema.Struct({
    query: Schema.String,
    ...queryScopeFields,
    type: Schema.optionalKey(KiokuFactType),
    includeRetired: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int),
  }),
  success: Schema.Struct({ facts: Schema.Array(KiokuFact) }),
})
  .annotate(Tool.Title, "Search memory facts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const FactListTool = Tool.make("deva_fact_list", {
  ...sharedMemory,
  description: "List memory facts by scope or type.",
  parameters: Schema.Struct({
    ...queryScopeFields,
    type: Schema.optionalKey(KiokuFactType),
    includeRetired: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int),
  }),
  success: Schema.Struct({ facts: Schema.Array(KiokuFact) }),
})
  .annotate(Tool.Title, "List memory facts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const FactRetireTool = Tool.make("deva_fact_retire", {
  ...sharedMemory,
  description: "Retire an obsolete memory fact with a reason.",
  parameters: Schema.Struct({
    id: Schema.String,
    reason: Schema.String,
    ...scopeFields,
  }),
  success: Schema.Struct({ fact: KiokuFact }),
})
  .annotate(Tool.Title, "Retire memory fact")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const FactLinkTool = Tool.make("deva_fact_link", {
  ...sharedMemory,
  description: "Link two memory facts with a typed edge.",
  parameters: Schema.Struct({
    fromId: Schema.String,
    toId: Schema.String,
    edgeType: KiokuFactEdgeType,
    note: Schema.optionalKey(Schema.String),
    weight: Schema.optionalKey(Schema.Finite),
    ...scopeFields,
  }),
  success: Schema.Struct({ link: KiokuFactLink }),
})
  .annotate(Tool.Title, "Link memory facts")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const FactUnlinkTool = Tool.make("deva_fact_unlink", {
  ...sharedMemory,
  description: "Remove a typed edge between two memory facts.",
  parameters: Schema.Struct({
    fromId: Schema.String,
    toId: Schema.String,
    edgeType: KiokuFactEdgeType,
    reason: Schema.optionalKey(Schema.String),
    ...scopeFields,
  }),
  success: MemoryFactUnlinkResult,
})
  .annotate(Tool.Title, "Unlink memory facts")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SimSearchTool = Tool.make("deva_sim_search", {
  ...sharedMemory,
  description: "Search SIM problems by query or touched files.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    files: Schema.optionalKey(Schema.Array(Schema.String)),
    ...queryScopeFields,
    includeClosed: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int),
  }),
  success: Schema.Struct({ problems: Schema.Array(KiokuProblem) }),
})
  .annotate(Tool.Title, "Search SIM problems")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SimCiteTool = Tool.make("deva_sim_cite", {
  ...sharedMemory,
  description: "Cite a recurring SIM problem by id or slug.",
  parameters: Schema.Struct({
    problem: Schema.String,
    note: Schema.optionalKey(Schema.String),
    ...scopeFields,
  }),
  success: Schema.Struct({ problem: KiokuProblem }),
})
  .annotate(Tool.Title, "Cite SIM problem")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SimPredictTool = Tool.make("deva_sim_predict", {
  ...sharedMemory,
  description: "Record a SIM attempt hypothesis before testing.",
  parameters: Schema.Struct({
    problem: Schema.String,
    author: Schema.String,
    what: Schema.String,
    newProblemName: Schema.optionalKey(Schema.String),
    newProblemNotes: Schema.optionalKey(Schema.String),
    round: Schema.optionalKey(Schema.String),
    sample: Schema.optionalKey(Schema.String),
    accepted: Schema.optionalKey(Schema.Boolean),
    backfilled: Schema.optionalKey(Schema.Boolean),
    files: Schema.optionalKey(Schema.Array(Schema.String)),
    predicted: Schema.optionalKey(Schema.Array(Schema.String)),
    domain: Schema.optionalKey(Schema.String),
    axis: Schema.optionalKey(SirkeAxisOrEmpty),
    assumption: Schema.optionalKey(Schema.String),
    ...scopeFields,
  }),
  success: Schema.Struct({ attempt: KiokuAttempt }),
})
  .annotate(Tool.Title, "Record SIM prediction")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SimObserveTool = Tool.make("deva_sim_observe", {
  ...sharedMemory,
  description: "Record an independent judge observation for a pending SIM attempt.",
  parameters: Schema.Struct({
    attempt: Schema.String,
    judge: Schema.String,
    evidence: Schema.String,
    passed: Schema.Int,
    total: Schema.Int,
    fixed: Schema.optionalKey(Schema.Array(Schema.String)),
    missed: Schema.optionalKey(Schema.Array(Schema.String)),
    ...scopeFields,
  }),
  success: Schema.Struct({ attempt: KiokuAttempt }),
})
  .annotate(Tool.Title, "Observe SIM attempt")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SimPendingTool = Tool.make("deva_sim_pending", {
  ...sharedMemory,
  description: "List pending SIM attempts awaiting observation.",
  parameters: Schema.Struct({
    problemId: Schema.optionalKey(Schema.String),
    ...queryScopeFields,
  }),
  success: Schema.Struct({ attempts: Schema.Array(KiokuAttempt) }),
})
  .annotate(Tool.Title, "List pending SIM attempts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SimMergeTool = Tool.make("deva_sim_merge", {
  ...sharedMemory,
  description: "Merge a duplicate SIM problem into another.",
  parameters: Schema.Struct({
    from: Schema.String,
    into: Schema.String,
    ...scopeFields,
  }),
  success: Schema.Struct({ problem: KiokuProblem }),
})
  .annotate(Tool.Title, "Merge SIM problems")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SirkeOpenTool = Tool.make("deva_sirke_open", {
  ...sharedSirke,
  description: "Open a Sirke search-tree loop.",
  parameters: Schema.Struct({
    title: Schema.String,
    author: Schema.String,
    summary: Schema.String,
    slug: Schema.optionalKey(Schema.String),
    problemId: Schema.optionalKey(Schema.String),
    attemptId: Schema.optionalKey(Schema.String),
    assumption: Schema.optionalKey(Schema.String),
    findings: Schema.optionalKey(Schema.Array(Schema.String)),
    evidence: Schema.optionalKey(Schema.Array(Schema.String)),
    maxDepth: Schema.optionalKey(SirkeDepth),
    budget: Schema.optionalKey(Schema.Int),
    threadId: Schema.optionalKey(Schema.String),
    ...scopeFields,
  }),
  success: Schema.Struct({ loop: SirkeLoop }),
})
  .annotate(Tool.Title, "Open Sirke loop")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SirkeVerdictTool = Tool.make("deva_sirke_verdict", {
  ...sharedSirke,
  description: "Record a go or no-go verdict with evidence on a Sirke loop.",
  parameters: Schema.Struct({
    sirkeId: Schema.String,
    status: SirkeVerdictStatus,
    depth: SirkeDepth,
    author: Schema.String,
    summary: Schema.String,
    findings: Schema.Array(Schema.String),
    evidence: Schema.Array(Schema.String),
    ...sirkeContextFields,
  }),
  success: Schema.Struct({ record: SirkeRecord }),
})
  .annotate(Tool.Title, "Record Sirke verdict")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SirkeSpokeTool = Tool.make("deva_sirke_spoke", {
  ...sharedSirke,
  description: "Record a Sirke spoke, idea, turn, or postmortem along axis A-F.",
  parameters: Schema.Struct({
    sirkeId: Schema.String,
    depth: SirkeDepth,
    axis: SirkeAxisOrEmpty,
    status: SirkeSpokeStatus,
    author: Schema.String,
    summary: Schema.String,
    kind: Schema.optionalKey(SirkeSpokeKind),
    findings: Schema.optionalKey(Schema.Array(Schema.String)),
    evidence: Schema.optionalKey(Schema.Array(Schema.String)),
    branch: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(Schema.String),
    ...sirkeContextFields,
  }),
  success: Schema.Struct({ record: SirkeRecord }),
})
  .annotate(Tool.Title, "Record Sirke spoke")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SirkeCompareTool = Tool.make("deva_sirke_compare", {
  ...sharedSirke,
  description: "Compare Sirke spokes on one fixed test with scores and evidence.",
  parameters: Schema.Struct({
    sirkeId: Schema.String,
    depth: SirkeDepth,
    author: Schema.String,
    summary: Schema.String,
    evidence: Schema.Array(Schema.String),
    scores: Schema.Record(Schema.String, Schema.Unknown),
    status: Schema.optionalKey(SirkeCompareStatus),
    findings: Schema.optionalKey(Schema.Array(Schema.String)),
    ...sirkeContextFields,
  }),
  success: Schema.Struct({ record: SirkeRecord }),
})
  .annotate(Tool.Title, "Compare Sirke spokes")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SirkeDecideTool = Tool.make("deva_sirke_decide", {
  ...sharedSirke,
  description: "Record the winning spoke or loop decision with evidence.",
  parameters: Schema.Struct({
    sirkeId: Schema.String,
    depth: SirkeDepth,
    status: SirkeDecideStatus,
    author: Schema.String,
    summary: Schema.String,
    evidence: Schema.Array(Schema.String),
    winnerRecordId: Schema.optionalKey(Schema.String),
    scores: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    findings: Schema.optionalKey(Schema.Array(Schema.String)),
    ...sirkeContextFields,
  }),
  success: Schema.Struct({ record: SirkeRecord }),
})
  .annotate(Tool.Title, "Decide Sirke winner")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SirkeEscalateTool = Tool.make("deva_sirke_escalate", {
  ...sharedSirke,
  description: "Escalate or park a Sirke loop with evidence and best candidate.",
  parameters: Schema.Struct({
    sirkeId: Schema.String,
    depth: SirkeDepth,
    author: Schema.String,
    summary: Schema.String,
    evidence: Schema.Array(Schema.String),
    status: Schema.optionalKey(SirkeEscalateStatus),
    bestRecordId: Schema.optionalKey(Schema.String),
    findings: Schema.optionalKey(Schema.Array(Schema.String)),
    ...sirkeContextFields,
  }),
  success: Schema.Struct({ record: SirkeRecord }),
})
  .annotate(Tool.Title, "Escalate Sirke loop")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

const SirkeStatusTool = Tool.make("deva_sirke_status", {
  ...sharedSirke,
  description: "Read one Sirke loop by sirkeId or list loops.",
  parameters: Schema.Struct({
    sirkeId: Schema.optionalKey(Schema.String),
    account: Schema.optionalKey(Schema.String),
    repo: Schema.optionalKey(Schema.String),
    status: Schema.optionalKey(SirkeStatus),
    threadId: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Union([MemorySirkeGetResult, MemorySirkeListResult]),
})
  .annotate(Tool.Title, "Check Sirke loop status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileKiokuMemoryOff);

export const MemoryToolkit = Toolkit.make(
  FactAddTool,
  FactUpdateTool,
  FactSearchTool,
  FactListTool,
  FactRetireTool,
  FactLinkTool,
  FactUnlinkTool,
  SimSearchTool,
  SimCiteTool,
  SimPredictTool,
  SimObserveTool,
  SimPendingTool,
  SimMergeTool,
  SirkeOpenTool,
  SirkeVerdictTool,
  SirkeSpokeTool,
  SirkeCompareTool,
  SirkeDecideTool,
  SirkeEscalateTool,
  SirkeStatusTool,
);

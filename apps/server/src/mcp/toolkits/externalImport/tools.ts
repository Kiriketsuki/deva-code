import {
  AgentSessionImportInput,
  AgentSessionImportResult,
  AgentSessionScanResult,
  ExternalThreadImportBatchResult,
  LocalT3ImportThreadsInput,
  LocalT3ListThreadsInput,
  LocalT3ListThreadsResult,
  LocalT3ScanInput,
  LocalT3ScanResult,
  OrchestratorMcpFailure,
  PeerImportListProjectsInput,
  PeerImportListProjectsResult,
  PeerImportListThreadsInput,
  PeerImportListThreadsResult,
  PeerImportThreadsInput,
} from "@deva/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as AgentSessionImporter from "../../../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../../../project/AgentSessionScanner.ts";
import * as ExternalThreadImportService from "../../../project/ExternalThreadImportService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// One-time migrations run from Settings or the CLI, so no agent thread is offered them.
const LocalT3ScanTool = Tool.make("deva_import_local_t3_scan", {
  description: "Scan a local T3 Code statev2.sqlite database read-only and list its projects.",
  parameters: LocalT3ScanInput,
  success: LocalT3ScanResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ExternalThreadImportService.ExternalThreadImportService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const LocalT3ListTool = Tool.make("deva_import_local_t3_list", {
  description: "List threads in a local T3 Code SQLite database read-only.",
  parameters: LocalT3ListThreadsInput,
  success: LocalT3ListThreadsResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ExternalThreadImportService.ExternalThreadImportService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const LocalT3RunTool = Tool.make("deva_import_local_t3_run", {
  description: "Import selected threads from a local T3 Code SQLite database without modifying it.",
  parameters: LocalT3ImportThreadsInput,
  success: ExternalThreadImportBatchResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ExternalThreadImportService.ExternalThreadImportService,
  ],
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const PeerImportProjectsTool = Tool.make("deva_import_peer_projects", {
  description: "List projects on a linked machine and match them to local repositories.",
  parameters: PeerImportListProjectsInput,
  success: PeerImportListProjectsResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ExternalThreadImportService.ExternalThreadImportService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const PeerImportListTool = Tool.make("deva_import_peer_list", {
  description: "List threads on a linked machine for non-destructive pull.",
  parameters: PeerImportListThreadsInput,
  success: PeerImportListThreadsResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ExternalThreadImportService.ExternalThreadImportService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const PeerImportPullTool = Tool.make("deva_import_peer_pull", {
  description: "Pull selected threads from a linked machine without altering the remote copy.",
  parameters: PeerImportThreadsInput,
  success: ExternalThreadImportBatchResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ExternalThreadImportService.ExternalThreadImportService,
  ],
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const CliImportScanTool = Tool.make("deva_import_cli_scan", {
  description: "Scan local Claude Code, Codex, and Pi CLI transcripts.",
  success: AgentSessionScanResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    AgentSessionScanner.AgentSessionScanner,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

const CliImportRunTool = Tool.make("deva_import_cli_run", {
  description: "Import recent Claude Code, Codex, or Pi CLI sessions into a project.",
  parameters: AgentSessionImportInput,
  success: AgentSessionImportResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    AgentSessionImporter.AgentSessionImporter,
  ],
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

export const ExternalImportToolkit = Toolkit.make(
  LocalT3ScanTool,
  LocalT3ListTool,
  LocalT3RunTool,
  PeerImportProjectsTool,
  PeerImportListTool,
  PeerImportPullTool,
  CliImportScanTool,
  CliImportRunTool,
);

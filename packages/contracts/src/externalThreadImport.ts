import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestratorMcpThreadStatus, clampedPositiveInt } from "./orchestratorMcp.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export class ExternalThreadImportError extends Schema.TaggedError<ExternalThreadImportError>()(
  "ExternalThreadImportError",
  {
    reason: Schema.Literals([
      "not_found",
      "incompatible_database",
      "peer_unavailable",
      "project_required",
      "project_not_found",
      "import_failed",
    ]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export const LocalT3ProjectSummary = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  workspaceRoot: Schema.String,
  threadCount: NonNegativeInt,
  lastThreadAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
  localProjectId: Schema.NullOr(ProjectId),
});
export type LocalT3ProjectSummary = typeof LocalT3ProjectSummary.Type;

export const LocalT3ScanInput = Schema.Struct({
  databasePath: Schema.optional(TrimmedNonEmptyString),
});
export type LocalT3ScanInput = typeof LocalT3ScanInput.Type;

export const LocalT3ScanResult = Schema.Struct({
  databasePath: Schema.String,
  available: Schema.Boolean,
  reason: Schema.optional(Schema.String),
  migrationHead: Schema.NullOr(NonNegativeInt),
  projects: Schema.Array(LocalT3ProjectSummary),
});
export type LocalT3ScanResult = typeof LocalT3ScanResult.Type;

export const LocalT3ThreadSummary = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  workspaceRoot: Schema.String,
  title: Schema.String,
  providerInstanceId: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
  settled: Schema.Boolean,
  pinned: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  alreadyImported: Schema.Boolean,
  importedThreadId: Schema.NullOr(ThreadId),
});
export type LocalT3ThreadSummary = typeof LocalT3ThreadSummary.Type;

export const LocalT3ListThreadsInput = Schema.Struct({
  databasePath: Schema.optional(TrimmedNonEmptyString),
  projectId: Schema.optional(ProjectId),
  search: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  includeArchived: Schema.optional(Schema.Boolean),
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(clampedPositiveInt(100)),
});
export type LocalT3ListThreadsInput = typeof LocalT3ListThreadsInput.Type;

export const LocalT3ListThreadsResult = Schema.Struct({
  threads: Schema.Array(LocalT3ThreadSummary),
  nextCursor: Schema.NullOr(NonNegativeInt),
  total: NonNegativeInt,
});
export type LocalT3ListThreadsResult = typeof LocalT3ListThreadsResult.Type;

export const LocalT3ImportThreadsInput = Schema.Struct({
  databasePath: Schema.optional(TrimmedNonEmptyString),
  threadIds: Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  targetProjectId: Schema.optional(ProjectId),
  createMissingProjects: Schema.optional(Schema.Boolean),
});
export type LocalT3ImportThreadsInput = typeof LocalT3ImportThreadsInput.Type;

export const PeerImportProjectSummary = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  workspaceRoot: Schema.String,
  repositoryKey: Schema.NullOr(Schema.String),
  localProjectId: Schema.NullOr(ProjectId),
});
export type PeerImportProjectSummary = typeof PeerImportProjectSummary.Type;

export const PeerImportListProjectsInput = Schema.Struct({
  peerEnvironmentId: EnvironmentId,
});
export type PeerImportListProjectsInput = typeof PeerImportListProjectsInput.Type;

export const PeerImportListProjectsResult = Schema.Struct({
  projects: Schema.Array(PeerImportProjectSummary),
});
export type PeerImportListProjectsResult = typeof PeerImportListProjectsResult.Type;

export const PeerImportThreadSummary = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  status: OrchestratorMcpThreadStatus,
  settled: Schema.Boolean,
  pinned: Schema.Boolean,
  itemCount: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  alreadyImported: Schema.Boolean,
  importedThreadId: Schema.NullOr(ThreadId),
});
export type PeerImportThreadSummary = typeof PeerImportThreadSummary.Type;

export const PeerImportListThreadsInput = Schema.Struct({
  peerEnvironmentId: EnvironmentId,
  projectId: Schema.optional(ProjectId),
  search: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(clampedPositiveInt(100)),
});
export type PeerImportListThreadsInput = typeof PeerImportListThreadsInput.Type;

export const PeerImportListThreadsResult = Schema.Struct({
  threads: Schema.Array(PeerImportThreadSummary),
  nextCursor: Schema.NullOr(NonNegativeInt),
  total: NonNegativeInt,
});
export type PeerImportListThreadsResult = typeof PeerImportListThreadsResult.Type;

export const PeerImportThreadsInput = Schema.Struct({
  peerEnvironmentId: EnvironmentId,
  threadIds: Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  targetProjectId: Schema.optional(ProjectId),
  createMissingProjects: Schema.optional(Schema.Boolean),
});
export type PeerImportThreadsInput = typeof PeerImportThreadsInput.Type;

export const ExternalThreadImportItemResult = Schema.Struct({
  sourceThreadId: ThreadId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  created: Schema.Boolean,
});
export type ExternalThreadImportItemResult = typeof ExternalThreadImportItemResult.Type;

export const ExternalThreadImportSkippedItem = Schema.Struct({
  sourceThreadId: ThreadId,
  reason: Schema.String,
});
export type ExternalThreadImportSkippedItem = typeof ExternalThreadImportSkippedItem.Type;

export const ExternalThreadImportBatchResult = Schema.Struct({
  imported: Schema.Array(ExternalThreadImportItemResult),
  skipped: Schema.Array(ExternalThreadImportSkippedItem),
});
export type ExternalThreadImportBatchResult = typeof ExternalThreadImportBatchResult.Type;

import type {
  KiokuAttempt,
  KiokuFact,
  KiokuFactLink,
  KiokuGitSyncStatus,
  MemoryGraphProblem,
} from "@deva/contracts";

/**
 * What the UI gets back from a memory write. The server returns the bare record, so the live
 * path wraps it and the fallback store builds the same shape.
 */
export interface MemoryFactWriteResult {
  readonly fact: KiokuFact;
}

export interface MemoryFactLinkWriteResult {
  readonly link: KiokuFactLink;
}

export interface MemoryFactUnlinkWriteResult {
  readonly removed: boolean;
}

export interface MemoryObserveWriteResult {
  readonly attempt: KiokuAttempt;
}

export interface MemoryMergeWriteResult {
  readonly targetProblem: MemoryGraphProblem;
  readonly mergedProblemId: string;
}

export interface MemoryGitSyncWriteResult {
  readonly gitSync: KiokuGitSyncStatus;
}

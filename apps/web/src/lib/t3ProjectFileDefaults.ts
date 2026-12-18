import {
  LEGACY_T3_PROJECT_FILE_NAME,
  T3_PROJECT_FILE_NAME,
  type EnvironmentId,
  type ProjectReadFileResult,
  type T3ProjectFile,
} from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function resolveProjectFileResult(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  relativePath: string,
  result: ProjectReadFileResult | null,
): { readonly missing: boolean; readonly file: T3ProjectFile | null } {
  const data = resolveProjectFileQueryData(environmentId, workspaceRoot, relativePath, result);
  if (data === null || data.exists === false) return { missing: true, file: null };
  if (data.truncated) return { missing: false, file: null };
  return { missing: false, file: parseT3ProjectFile(data.contents) };
}

// Matches the destination read bound used when a draft changes project or machine.
const REFRESH_WAIT_MS = 5_000;

async function readProjectFileCandidate(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  relativePath: string,
  signal?: AbortSignal,
): Promise<{ readonly missing: boolean; readonly file: T3ProjectFile | null }> {
  const query = getProjectFileQueryAtom(environmentId, workspaceRoot, relativePath);
  // A refresh that fails, or stalls on a reconnecting host, keeps the last file read.
  const lastRead = Option.getOrNull(AsyncResult.value(appAtomRegistry.get(query)));
  const refreshWait = AbortSignal.timeout(REFRESH_WAIT_MS);
  const result = await executeAtomQuery(appAtomRegistry, query, {
    reportDefect: false,
    reportFailure: false,
    signal:
      lastRead === null ? signal : AbortSignal.any(signal ? [signal, refreshWait] : [refreshWait]),
  });
  return resolveProjectFileResult(
    environmentId,
    workspaceRoot,
    relativePath,
    result._tag === "Success" ? result.value : lastRead,
  );
}

export async function readT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<T3ProjectFile | null> {
  const primary = await readProjectFileCandidate(
    environmentId,
    workspaceRoot,
    T3_PROJECT_FILE_NAME,
    signal,
  );
  if (!primary.missing) return primary.file;
  const legacy = await readProjectFileCandidate(
    environmentId,
    workspaceRoot,
    LEGACY_T3_PROJECT_FILE_NAME,
    signal,
  );
  return legacy.file;
}

/** The project's settled deva.json (or legacy t3.json), or `undefined` while none has loaded or a refresh is in flight. */
export function peekT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): T3ProjectFile | null | undefined {
  const primaryResult = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, T3_PROJECT_FILE_NAME),
  );
  if (!AsyncResult.isSuccess(primaryResult) || primaryResult.waiting) return undefined;
  const primary = resolveProjectFileResult(
    environmentId,
    workspaceRoot,
    T3_PROJECT_FILE_NAME,
    primaryResult.value,
  );
  if (!primary.missing) return primary.file;
  const legacyResult = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, LEGACY_T3_PROJECT_FILE_NAME),
  );
  if (!AsyncResult.isSuccess(legacyResult) || legacyResult.waiting) return undefined;
  return resolveProjectFileResult(
    environmentId,
    workspaceRoot,
    LEGACY_T3_PROJECT_FILE_NAME,
    legacyResult.value,
  ).file;
}

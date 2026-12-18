import {
  LEGACY_T3_PROJECT_FILE_NAME,
  T3_PROJECT_FILE_NAME,
  type EnvironmentId,
  type T3ProjectFile,
  type T3ProjectFileScript,
} from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<T3ProjectFileScript> = [];

export interface T3ProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: T3ProjectFile | null;
  scripts: ReadonlyArray<T3ProjectFileScript>;
  refresh: () => void;
}

export function useT3ProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): T3ProjectFileState {
  const primaryQuery = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    T3_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const shouldFallback =
    cwd !== null &&
    !primaryQuery.isPending &&
    primaryQuery.data === null &&
    primaryQuery.readError === null;
  const legacyQuery = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    LEGACY_T3_PROJECT_FILE_NAME,
    shouldFallback,
  );
  const activeQuery = shouldFallback ? legacyQuery : primaryQuery;
  const contents =
    activeQuery.data && !activeQuery.data.truncated ? activeQuery.data.contents : null;
  const isPending = primaryQuery.isPending || (shouldFallback && legacyQuery.isPending);
  const refresh = () => {
    primaryQuery.refresh();
    if (shouldFallback) legacyQuery.refresh();
  };
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseT3ProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}

import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

export type ImportThreadsTab = "local-t3" | "peer" | "cli";

export interface ImportThreadsDialogRequest {
  readonly id: number;
  readonly environmentId: EnvironmentId;
  readonly initialTab: ImportThreadsTab;
  readonly peerEnvironmentId?: EnvironmentId | undefined;
  readonly targetProjectId?: ProjectId | undefined;
}

let nextRequestId = 1;

export const importThreadsDialogAtom = Atom.make<ImportThreadsDialogRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("ui:import-threads-dialog"),
);

export function openImportThreadsDialog(input: {
  readonly environmentId: EnvironmentId;
  readonly initialTab?: ImportThreadsTab | undefined;
  readonly peerEnvironmentId?: EnvironmentId | undefined;
  readonly targetProjectId?: ProjectId | undefined;
}): void {
  appAtomRegistry.set(importThreadsDialogAtom, {
    id: nextRequestId++,
    environmentId: input.environmentId,
    initialTab: input.initialTab ?? "local-t3",
    peerEnvironmentId: input.peerEnvironmentId,
    targetProjectId: input.targetProjectId,
  });
}

export function closeImportThreadsDialog(): void {
  appAtomRegistry.set(importThreadsDialogAtom, null);
}

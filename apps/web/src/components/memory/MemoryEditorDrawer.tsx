import { isMemoryFactRetired, memoryAttemptState } from "@deva/client-runtime/state/memoryGraph";
import type { EnvironmentId, KiokuFact, KiokuMemoryGraphSnapshot } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MemoryFactEditorPanel } from "./MemoryFactEditorPanel";
import { AttemptInspector, ProblemInspector } from "./MemoryProblemInspectorPanel";
import { SirkeLoopInspector, SirkeRecordInspector } from "./MemorySirkeViews";
import type { MemoryGraphState } from "./memoryDisplay";

export type MemoryDrawerMode =
  | { readonly kind: "create-fact" }
  | { readonly kind: "node"; readonly nodeId: string };

export interface MemoryEditorDrawerProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly mode: MemoryDrawerMode;
  readonly defaultAccount: string;
  readonly defaultRepo: string;
  readonly memoryState: MemoryGraphState;
  readonly onClose: () => void;
  readonly onSelectNode: (nodeId: string) => void;
}

export function MemoryEditorDrawer({
  environmentId,
  snapshot,
  mode,
  defaultAccount,
  defaultRepo,
  memoryState,
  onClose,
  onSelectNode,
}: MemoryEditorDrawerProps) {
  const gt = useGT();
  const canUpsertFact = useAtomValue(memoryState.upsertFact.permissionAtom(environmentId));
  const canRetireFact = useAtomValue(memoryState.retireFact.permissionAtom(environmentId));
  const canLinkFacts = useAtomValue(memoryState.linkFacts.permissionAtom(environmentId));
  const canUnlinkFacts = useAtomValue(memoryState.unlinkFacts.permissionAtom(environmentId));
  const canObserveAttempt = useAtomValue(memoryState.observeAttempt.permissionAtom(environmentId));
  const canMergeProblems = useAtomValue(memoryState.mergeProblems.permissionAtom(environmentId));

  // The snapshot refetches after a write. This copy keeps the saved fact on screen until then.
  const [savedFact, setSavedFact] = useState<KiokuFact | null>(null);

  const nodeId = mode.kind === "node" ? mode.nodeId : null;
  const snapshotFact =
    nodeId === null ? null : (snapshot.facts.find((fact) => fact.id === nodeId) ?? null);
  const selectedFact =
    savedFact !== null &&
    savedFact.id === nodeId &&
    (snapshotFact === null || snapshotFact.updated < savedFact.updated)
      ? savedFact
      : snapshotFact;
  const selectedProblem =
    nodeId === null ? null : (snapshot.problems.find((problem) => problem.id === nodeId) ?? null);
  const selectedAttempt =
    nodeId === null ? null : (snapshot.attempts.find((attempt) => attempt.id === nodeId) ?? null);
  const selectedLoop =
    nodeId === null ? null : (snapshot.sirkeLoops.find((loop) => loop.id === nodeId) ?? null);
  const selectedRecord =
    nodeId === null ? null : (snapshot.sirkeRecords.find((record) => record.id === nodeId) ?? null);

  const isReadOnly =
    mode.kind === "create-fact" || selectedFact !== null
      ? !canUpsertFact
      : selectedAttempt !== null
        ? !canObserveAttempt
        : selectedProblem !== null
          ? !canMergeProblems && !canObserveAttempt
          : false;

  const factPanel = (fact: KiokuFact | null, key: string) => (
    <MemoryFactEditorPanel
      key={key}
      environmentId={environmentId}
      snapshot={snapshot}
      fact={fact}
      defaultAccount={defaultAccount}
      defaultRepo={defaultRepo}
      canUpsertFact={canUpsertFact}
      canRetireFact={canRetireFact}
      canLinkFacts={canLinkFacts}
      canUnlinkFacts={canUnlinkFacts}
      memoryState={memoryState}
      onSelectNode={onSelectNode}
      onSaved={setSavedFact}
    />
  );

  return (
    <aside
      aria-label={gt`Memory inspector`}
      data-testid="memory-editor-drawer"
      className="flex h-full w-96 shrink-0 flex-col border-l border-border bg-background xl:w-[28rem]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {nodeId !== null ? (
            <Badge variant="outline" size="sm">
              {nodeId}
            </Badge>
          ) : (
            <span className="text-sm font-semibold text-foreground">
              <T>New fact</T>
            </span>
          )}
          {selectedFact !== null && isMemoryFactRetired(selectedFact) ? (
            <Badge variant="warning" size="sm">
              <T>Retired</T>
            </Badge>
          ) : null}
          {isReadOnly ? (
            <Badge variant="secondary" size="sm">
              <T>Read-only</T>
            </Badge>
          ) : null}
        </div>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Close inspector`} onClick={onClose}>
          <XIcon />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {mode.kind === "create-fact" ? (
          factPanel(null, "create-fact")
        ) : selectedFact !== null ? (
          factPanel(selectedFact, selectedFact.id)
        ) : selectedProblem !== null ? (
          <ProblemInspector
            key={selectedProblem.id}
            environmentId={environmentId}
            snapshot={snapshot}
            problem={selectedProblem}
            canObserveAttempt={canObserveAttempt}
            canMergeProblems={canMergeProblems}
            memoryState={memoryState}
            onSelectNode={onSelectNode}
          />
        ) : selectedAttempt !== null ? (
          <AttemptInspector
            key={`${selectedAttempt.id}:${memoryAttemptState(selectedAttempt)}`}
            environmentId={environmentId}
            snapshot={snapshot}
            attempt={selectedAttempt}
            canObserveAttempt={canObserveAttempt}
            memoryState={memoryState}
            onSelectNode={onSelectNode}
          />
        ) : selectedLoop !== null ? (
          <SirkeLoopInspector
            key={selectedLoop.id}
            snapshot={snapshot}
            loop={selectedLoop}
            onSelectNode={onSelectNode}
          />
        ) : selectedRecord !== null ? (
          <SirkeRecordInspector
            key={selectedRecord.id}
            snapshot={snapshot}
            record={selectedRecord}
            onSelectNode={onSelectNode}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>This memory node is no longer in the current snapshot.</T>
          </p>
        )}
      </div>
    </aside>
  );
}

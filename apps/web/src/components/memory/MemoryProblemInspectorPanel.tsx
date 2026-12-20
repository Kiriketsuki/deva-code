import { thrownErrorMessage } from "@deva/client-runtime/errors";
import {
  memoryAttemptLabel,
  memoryAttemptState,
  memoryProblemLabel,
} from "@deva/client-runtime/state/memoryGraph";
import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  KiokuProblemId,
  type EnvironmentId,
  type KiokuAttempt,
  type KiokuMemoryGraphSnapshot,
  type MemoryGraphProblem,
} from "@deva/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { CombineIcon } from "lucide-react";
import { useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { MemoryJudgeForm } from "./MemoryJudgeForm";
import {
  attemptBadgeVariant,
  attemptPassRatio,
  problemStatusBadgeVariant,
  useMemoryLabels,
  type MemoryGraphState,
} from "./memoryDisplay";
import { ParentProblemLink, SirkeSpokesTable } from "./MemorySirkeViews";

interface AttemptSummaryBadgesProps {
  readonly attempt: KiokuAttempt;
}

function AttemptSummaryBadges({ attempt }: AttemptSummaryBadgesProps) {
  const labels = useMemoryLabels();
  const ratio = attemptPassRatio(attempt);
  const total = attempt.observation?.total ?? 0;
  const percent =
    ratio !== null && total > 0
      ? Math.round(((attempt.observation?.passed ?? 0) / total) * 100)
      : null;
  return (
    <>
      <Badge variant={attemptBadgeVariant(attempt)} size="sm">
        {labels.attemptState(memoryAttemptState(attempt))}
      </Badge>
      {ratio !== null ? (
        <Badge variant="outline" size="sm">
          {ratio}
        </Badge>
      ) : null}
      {percent !== null ? (
        <Badge variant="secondary" size="sm">
          {`${percent}%`}
        </Badge>
      ) : null}
    </>
  );
}

interface ProblemInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly problem: MemoryGraphProblem;
  readonly canObserveAttempt: boolean;
  readonly canMergeProblems: boolean;
  readonly memoryState: MemoryGraphState;
  readonly onSelectNode: (nodeId: string) => void;
}

export function ProblemInspector({
  environmentId,
  snapshot,
  problem,
  canObserveAttempt,
  canMergeProblems,
  memoryState,
  onSelectNode,
}: ProblemInspectorProps) {
  const gt = useGT();
  const messages = useMessages();
  const labels = useMemoryLabels();
  const mergeProblems = useAtomCommand(memoryState.mergeProblems, { reportFailure: false });

  const otherProblems = snapshot.problems.filter((candidate) => candidate.id !== problem.id);
  const [targetProblemId, setTargetProblemId] = useState(otherProblems[0]?.id ?? "");
  const [isMerging, setIsMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);

  const effectiveTargetId = otherProblems.some((candidate) => candidate.id === targetProblemId)
    ? targetProblemId
    : (otherProblems[0]?.id ?? "");
  const selectedTarget = otherProblems.find((candidate) => candidate.id === effectiveTargetId);

  const problemAttempts = snapshot.attempts.filter((attempt) => attempt.problem === problem.id);
  const problemLoops = snapshot.sirkeLoops.filter((loop) => loop.problemId === problem.id);

  const handleMerge = async () => {
    if (effectiveTargetId.length === 0) return;
    setMergeError(null);
    setIsMerging(true);
    const result = await mergeProblems({
      environmentId,
      input: {
        from: KiokuProblemId.make(problem.id),
        into: KiokuProblemId.make(effectiveTargetId),
      },
    });
    setIsMerging(false);

    if (result._tag === "Failure") {
      setMergeError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
          gt`Failed to merge problems.`,
      );
      return;
    }
    onSelectNode(result.value.targetProblem.id);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold text-foreground">{memoryProblemLabel(problem)}</h3>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge variant={problemStatusBadgeVariant(problem.status)} size="sm">
            {labels.problemStatus(problem.status)}
          </Badge>
          <span className="font-mono">{problem.slug}</span>
          {problem.repo ? <span>{`${problem.account}/${problem.repo}`}</span> : null}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          <T>Root cause</T>
        </span>
        <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 text-xs leading-relaxed text-foreground">
          {problem.notes || gt`No root cause recorded.`}
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          <T>Canonical aliases</T>
        </span>
        <div className="flex flex-wrap gap-1.5">
          {problem.aliases.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              <T>None</T>
            </span>
          ) : (
            problem.aliases.map((alias) => (
              <Badge key={alias} variant="outline" size="sm">
                {alias}
              </Badge>
            ))
          )}
        </div>
      </div>

      {otherProblems.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/15 p-3">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <CombineIcon className="size-3.5 text-muted-foreground" />
            <T>Merge duplicate problem</T>
          </div>
          <Select
            value={effectiveTargetId}
            disabled={!canMergeProblems || isMerging}
            onValueChange={(value) => {
              if (value !== null) setTargetProblemId(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Canonical target problem`}>
              <SelectValue>
                {selectedTarget
                  ? `${selectedTarget.id} · ${memoryProblemLabel(selectedTarget)}`
                  : effectiveTargetId}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {otherProblems.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {`${candidate.id} · ${memoryProblemLabel(candidate)}`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {mergeError !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {mergeError}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={!canMergeProblems || isMerging || effectiveTargetId.length === 0}
              onClick={() => void handleMerge()}
            >
              {isMerging ? <T>Merging…</T> : <T>Merge into target</T>}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
        <span className="text-xs font-semibold text-foreground">
          <T>
            Attempts timeline (<Var>{problemAttempts.length}</Var>)
          </T>
        </span>
        {problemAttempts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No attempts recorded for this problem.</T>
          </p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {problemAttempts.map((attempt) => (
              <div
                key={attempt.id}
                className="flex flex-col gap-2 rounded-lg border border-border/60 bg-background p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectNode(attempt.id)}
                    className="cursor-pointer font-mono font-semibold text-foreground underline-offset-2 hover:underline"
                  >
                    {attempt.id}
                  </button>
                  <div className="flex items-center gap-1">
                    <AttemptSummaryBadges attempt={attempt} />
                  </div>
                </div>
                <p className="text-foreground">{memoryAttemptLabel(attempt)}</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                  <span>
                    <T>
                      Author: <Var>{attempt.author}</Var>
                    </T>
                  </span>
                  {attempt.observation !== null ? (
                    <span>
                      <T>
                        Judge: <Var>{attempt.observation.judge}</Var>
                      </T>
                    </span>
                  ) : null}
                </div>
                {attempt.observation !== null && attempt.observation.evidence ? (
                  <p className="rounded-sm bg-muted/30 px-2 py-1.5 text-muted-foreground">
                    {attempt.observation.evidence}
                  </p>
                ) : null}
                {memoryAttemptState(attempt) === "pending" ? (
                  <MemoryJudgeForm
                    environmentId={environmentId}
                    attempt={attempt}
                    canObserve={canObserveAttempt}
                    memoryState={memoryState}
                  />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2.5 border-t border-border/60 pt-3">
        <span className="text-xs font-semibold text-foreground">
          <T>
            Sirke loops &amp; spokes (<Var>{problemLoops.length}</Var>)
          </T>
        </span>
        {problemLoops.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No Sirke loops attached to this problem.</T>
          </p>
        ) : (
          problemLoops.map((loop) => (
            <div key={loop.id} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectNode(loop.id)}
                  className="cursor-pointer truncate text-xs font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {`${loop.id} · ${loop.title}`}
                </button>
                <Badge variant="secondary" size="sm">
                  {labels.sirkeStatus(loop.status)}
                </Badge>
              </div>
              <SirkeSpokesTable
                records={snapshot.sirkeRecords.filter((record) => record.sirkeId === loop.id)}
                onSelectNode={onSelectNode}
              />
            </div>
          ))
        )}
      </div>
    </div>
  );
}

interface AttemptInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly attempt: KiokuAttempt;
  readonly canObserveAttempt: boolean;
  readonly memoryState: MemoryGraphState;
  readonly onSelectNode: (nodeId: string) => void;
}

export function AttemptInspector({
  environmentId,
  snapshot,
  attempt,
  canObserveAttempt,
  memoryState,
  onSelectNode,
}: AttemptInspectorProps) {
  const observation = attempt.observation;

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <AttemptSummaryBadges attempt={attempt} />
      </div>

      <ParentProblemLink
        problemId={attempt.problem}
        snapshot={snapshot}
        onSelectNode={onSelectNode}
      />

      <div className="flex flex-col gap-1">
        <span className="font-medium text-muted-foreground">
          <T>Prediction</T>
        </span>
        <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
          {memoryAttemptLabel(attempt)}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/60 bg-muted/15 p-2.5">
        <div>
          <span className="text-muted-foreground">
            <T>Author</T>
          </span>
          <p className="font-mono font-medium text-foreground">{attempt.author}</p>
        </div>
        <div>
          <span className="text-muted-foreground">
            <T>Judge</T>
          </span>
          <p className="font-mono font-medium text-foreground">{observation?.judge ?? "-"}</p>
        </div>
      </div>

      {observation !== null && observation.evidence ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Recorded evidence</T>
          </span>
          <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
            {observation.evidence}
          </p>
        </div>
      ) : null}

      {attempt.files.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Files</T>
          </span>
          <ul className="flex flex-col gap-1 font-mono text-2xs text-muted-foreground">
            {attempt.files.map((file) => (
              <li key={file} className="truncate">
                {file}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {memoryAttemptState(attempt) === "pending" ? (
        <MemoryJudgeForm
          environmentId={environmentId}
          attempt={attempt}
          canObserve={canObserveAttempt}
          memoryState={memoryState}
        />
      ) : null}
    </div>
  );
}

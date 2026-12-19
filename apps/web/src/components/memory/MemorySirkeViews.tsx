import type { KiokuMemoryGraphSnapshot, KiokuSirkeLoop, KiokuSirkeRecord } from "@deva/contracts";
import { memoryProblemLabel } from "@deva/client-runtime/state/memoryGraph";
import { T, Var } from "gt-react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import {
  formatScores,
  keyedLines,
  sirkeStatusBadgeVariant,
  useMemoryLabels,
  type MemoryLabels,
} from "./memoryDisplay";

interface SirkeSpokesTableProps {
  readonly records: ReadonlyArray<KiokuSirkeRecord>;
  readonly activeRecordId?: string;
  readonly onSelectNode: (nodeId: string) => void;
}

function axisText(record: KiokuSirkeRecord, labels: MemoryLabels): string {
  if (!record.axis) return record.id;
  const label = labels.axisLabel(record.axisLabel);
  return label ? `${record.axis} · ${label}` : record.axis;
}

export function SirkeSpokesTable({ records, activeRecordId, onSelectNode }: SirkeSpokesTableProps) {
  const labels = useMemoryLabels();
  if (records.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No Sirke spokes recorded yet.</T>
      </p>
    );
  }

  const ordered = [...records].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));

  return (
    <div className="overflow-x-auto rounded-lg border border-border/70">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="border-b border-border/70 bg-muted/40 text-muted-foreground">
          <tr>
            <th className="px-2 py-1.5 font-medium">
              <T>Axis</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Depth</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Kind</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Status</T>
            </th>
            <th className="px-2 py-1.5 font-medium">
              <T>Scores</T>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {ordered.map((record) => (
            <tr
              key={record.id}
              className={cn("align-top", activeRecordId === record.id && "bg-primary/5")}
            >
              <td className="px-2 py-2 font-mono whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => onSelectNode(record.id)}
                  className="cursor-pointer text-left font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {axisText(record, labels)}
                </button>
              </td>
              <td className="px-2 py-2 font-mono tabular-nums text-muted-foreground">
                {record.depth}
              </td>
              <td className="px-2 py-2 font-mono text-muted-foreground">{record.kind}</td>
              <td className="px-2 py-2">
                <Badge variant={sirkeStatusBadgeVariant(record.status)} size="sm">
                  {labels.sirkeStatus(record.status)}
                </Badge>
              </td>
              <td className="px-2 py-2">
                <div className="flex flex-col gap-1">
                  <span className="font-mono text-2xs text-muted-foreground">
                    {formatScores(record.scores)}
                  </span>
                  <span className="text-foreground">{record.summary}</span>
                  {record.findings.length > 0 ? (
                    <ul className="list-disc pl-4 text-muted-foreground">
                      {keyedLines(`${record.id}:finding`, record.findings).map((entry) => (
                        <li key={entry.key}>{entry.text}</li>
                      ))}
                    </ul>
                  ) : null}
                  {record.evidence.length > 0 ? (
                    <ul className="list-disc pl-4 text-muted-foreground/80">
                      {keyedLines(`${record.id}:evidence`, record.evidence).map((entry) => (
                        <li key={entry.key}>{entry.text}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface ProblemLinkProps {
  readonly problemId: string | null;
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly onSelectNode: (nodeId: string) => void;
}

function ParentProblemLink({ problemId, snapshot, onSelectNode }: ProblemLinkProps) {
  const problem =
    problemId === null ? undefined : snapshot.problems.find((item) => item.id === problemId);
  if (problem === undefined) return null;
  return (
    <div className="flex items-center gap-1.5 text-muted-foreground">
      <T>Problem:</T>
      <button
        type="button"
        onClick={() => onSelectNode(problem.id)}
        className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
      >
        {`${problem.id} · ${memoryProblemLabel(problem)}`}
      </button>
    </div>
  );
}

export { ParentProblemLink };

interface SirkeLoopInspectorProps {
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly loop: KiokuSirkeLoop;
  readonly onSelectNode: (nodeId: string) => void;
}

export function SirkeLoopInspector({ snapshot, loop, onSelectNode }: SirkeLoopInspectorProps) {
  const labels = useMemoryLabels();
  const records = snapshot.sirkeRecords.filter((record) => record.sirkeId === loop.id);

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-col gap-1.5">
        <h3 className="text-sm font-semibold text-foreground">{loop.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={sirkeStatusBadgeVariant(loop.status)} size="sm">
            {labels.sirkeStatus(loop.status)}
          </Badge>
          <span className="font-mono text-muted-foreground">{loop.slug}</span>
          <Badge variant="outline" size="sm">
            <T>
              Depth <Var>{loop.maxDepthSeen}</Var>/<Var>{loop.maxDepth}</Var>
            </T>
          </Badge>
          <Badge variant="outline" size="sm">
            <T>
              Spokes <Var>{loop.spokeCount}</Var>/<Var>{loop.budget}</Var>
            </T>
          </Badge>
        </div>
      </div>

      <ParentProblemLink
        problemId={loop.problemId}
        snapshot={snapshot}
        onSelectNode={onSelectNode}
      />

      {loop.summary ? (
        <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
          {loop.summary}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <span className="font-semibold text-foreground">
          <T>Spokes comparison</T>
        </span>
        <SirkeSpokesTable records={records} onSelectNode={onSelectNode} />
      </div>
    </div>
  );
}

interface SirkeRecordInspectorProps {
  readonly snapshot: KiokuMemoryGraphSnapshot;
  readonly record: KiokuSirkeRecord;
  readonly onSelectNode: (nodeId: string) => void;
}

export function SirkeRecordInspector({
  snapshot,
  record,
  onSelectNode,
}: SirkeRecordInspectorProps) {
  const labels = useMemoryLabels();
  const siblingRecords = snapshot.sirkeRecords.filter((item) => item.sirkeId === record.sirkeId);
  const parentLoop = snapshot.sirkeLoops.find((loop) => loop.id === record.sirkeId);

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        {record.axis ? (
          <Badge variant="outline" size="sm">
            {axisText(record, labels)}
          </Badge>
        ) : null}
        <Badge variant={sirkeStatusBadgeVariant(record.status)} size="sm">
          {labels.sirkeStatus(record.status)}
        </Badge>
        <Badge variant="secondary" size="sm">
          {`${record.kind} · d${record.depth}`}
        </Badge>
      </div>

      {parentLoop !== undefined ? (
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <T>Sirke loop:</T>
          <button
            type="button"
            onClick={() => onSelectNode(parentLoop.id)}
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
          >
            {`${parentLoop.id} · ${parentLoop.title}`}
          </button>
        </div>
      ) : null}

      <p className="rounded-lg border border-border/60 bg-muted/20 p-2.5 leading-relaxed text-foreground">
        {record.summary}
      </p>

      {record.assumption ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Assumption</T>
          </span>
          <p className="text-foreground">{record.assumption}</p>
        </div>
      ) : null}

      {record.scores !== null ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Scores</T>
          </span>
          <p className="font-mono text-foreground">{formatScores(record.scores)}</p>
        </div>
      ) : null}

      {record.findings.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Findings</T>
          </span>
          <ul className="list-disc space-y-1 pl-4 text-foreground">
            {keyedLines(`${record.id}:detail-finding`, record.findings).map((entry) => (
              <li key={entry.key}>{entry.text}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {record.evidence.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">
            <T>Evidence</T>
          </span>
          <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
            {keyedLines(`${record.id}:detail-evidence`, record.evidence).map((entry) => (
              <li key={entry.key}>{entry.text}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
        <span className="font-semibold text-foreground">
          <T>Loop spokes</T>
        </span>
        <SirkeSpokesTable
          records={siblingRecords}
          activeRecordId={record.id}
          onSelectNode={onSelectNode}
        />
      </div>
    </div>
  );
}

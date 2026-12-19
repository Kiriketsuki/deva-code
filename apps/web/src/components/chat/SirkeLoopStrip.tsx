import {
  SIRKE_AXIS_LABELS,
  type EnvironmentId,
  type SirkeAxis,
  type SirkeLoop,
} from "@deva/contracts";
import { pickActiveSirkeLoopForThread } from "@deva/client-runtime/state/memory";
import { T, Var, part, plural, useGT } from "gt-react";
import { AlertTriangleIcon, GitForkIcon, TrophyIcon } from "lucide-react";

import { memoryEnvironment } from "../../state/memory";
import { useEnvironmentQueryData } from "../../state/query";
import { Badge } from "../ui/badge";

function formatAxisLabel(axis: SirkeAxis): string {
  return `${axis} ${SIRKE_AXIS_LABELS[axis].replaceAll("_", " ")}`;
}

function activeAxesForLoop(loop: SirkeLoop): ReadonlyArray<SirkeAxis> {
  const depthAxes = loop.axesUsedByDepth[String(loop.depth)];
  if (depthAxes !== undefined && depthAxes.length > 0) {
    return depthAxes;
  }
  const seen = new Set<SirkeAxis>();
  for (const spoke of loop.spokes) {
    if (spoke.axis !== "" && spoke.depth === loop.depth) {
      seen.add(spoke.axis);
    }
  }
  if (seen.size > 0) return [...seen];
  for (const spoke of loop.spokes) {
    if (spoke.axis !== "") {
      seen.add(spoke.axis);
    }
  }
  return [...seen];
}

export function SirkeLoopStrip({
  environmentId,
  threadId,
  threadTitle,
  branch,
  repoName,
  enabled = true,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly threadTitle?: string | null;
  readonly branch?: string | null;
  readonly repoName?: string | null;
  readonly enabled?: boolean;
}) {
  const gt = useGT();
  const listResult = useEnvironmentQueryData(
    enabled ? memoryEnvironment.memorySirkeList({ environmentId, input: {} }) : null,
  );
  if (!enabled || listResult === null || listResult.loops.length === 0) {
    return null;
  }

  const loop = pickActiveSirkeLoopForThread(listResult.loops, {
    threadId,
    repoName,
    branch,
    threadTitle,
  });
  if (loop === null) {
    return null;
  }

  const axes = activeAxesForLoop(loop);
  const isDecided =
    loop.winnerRecordId !== null || loop.status === "winner" || loop.status === "go";
  const winnerSpoke = loop.winnerRecordId
    ? loop.spokes.find((spoke) => spoke.id === loop.winnerRecordId)
    : loop.spokes.find((spoke) => spoke.status === "winner");
  const isEscalated = loop.escalated || loop.status === "escalated";
  const openFindingsCount = loop.openFindings.length;

  return (
    <div
      data-slot="sirke-loop-strip"
      role="status"
      aria-label={gt`Active Sirke loop`}
      className="flex min-h-8 shrink-0 items-center gap-2 overflow-x-auto border-b border-border/60 bg-muted/25 px-3 py-1 text-xs sm:px-5"
    >
      <div className="flex shrink-0 items-center gap-1.5 text-foreground">
        <GitForkIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-48 truncate font-medium">{loop.title}</span>
      </div>

      <Badge size="sm" variant="outline">
        <T>
          Depth <Var>{loop.depth}</Var>/<Var>{loop.maxDepth}</Var>
        </T>
      </Badge>

      {axes.map((axis) => (
        <Badge key={axis} size="sm" variant="secondary">
          {formatAxisLabel(axis)}
        </Badge>
      ))}

      {isDecided ? (
        <Badge size="sm" variant="success">
          <TrophyIcon aria-hidden />
          {winnerSpoke && winnerSpoke.axis !== "" ? (
            <T>
              Winner: <Var>{formatAxisLabel(winnerSpoke.axis)}</Var>
            </T>
          ) : (
            <T>Winner decided</T>
          )}
        </Badge>
      ) : null}

      {isEscalated ? (
        <Badge size="sm" variant="warning">
          <AlertTriangleIcon aria-hidden />
          <T>Escalated</T>
        </Badge>
      ) : null}

      {openFindingsCount > 0 ? (
        <Badge size="sm" variant="warning">
          {gt`${plural(
            { count: openFindingsCount },
            {
              one: part`${{ count: openFindingsCount }} open finding`,
              other: part`${{ count: openFindingsCount }} open findings`,
            },
          )}`}
        </Badge>
      ) : null}

      {loop.statusLine ? (
        <span className="min-w-0 truncate text-muted-foreground">{loop.statusLine}</span>
      ) : null}
    </div>
  );
}

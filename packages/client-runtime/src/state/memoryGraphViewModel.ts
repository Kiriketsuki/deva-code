import type {
  KiokuAttempt,
  KiokuFact,
  KiokuFactLinkEdgeType,
  KiokuMemoryGraphSnapshot,
  KiokuProblem,
  KiokuSirkeAxis,
  KiokuSirkeLoop,
  KiokuSirkeRecord,
} from "@deva/contracts";

export type MemoryGraphLayer = "facts" | "attempts" | "combined";

export interface MemoryGraphFilter {
  readonly layer: MemoryGraphLayer;
  readonly query?: string;
  readonly account?: string;
  readonly repo?: string;
  /** Fact types are open strings on the wire, so the filter takes any string. */
  readonly factType?: string;
  readonly includeRetired?: boolean;
}

export type MemoryGraphNodeKind = "fact" | "problem" | "attempt" | "sirke_loop" | "sirke_record";

export type MemoryGraphEdgeKind =
  | KiokuFactLinkEdgeType
  | "problem_attempt"
  | "problem_sirke_loop"
  | "sirke_loop_record"
  | "sirke_record_parent";

interface MemoryGraphNodeBase {
  readonly id: string;
  readonly kind: MemoryGraphNodeKind;
  readonly label: string;
  readonly subtitle: string;
  readonly clusterKey: string;
  readonly radius: number;
  readonly retired: boolean;
  readonly depth: number;
  readonly axis: KiokuSirkeAxis;
}

export type MemoryGraphNode =
  | (MemoryGraphNodeBase & { readonly kind: "fact"; readonly fact: KiokuFact })
  | (MemoryGraphNodeBase & { readonly kind: "problem"; readonly problem: KiokuProblem })
  | (MemoryGraphNodeBase & { readonly kind: "attempt"; readonly attempt: KiokuAttempt })
  | (MemoryGraphNodeBase & { readonly kind: "sirke_loop"; readonly sirkeLoop: KiokuSirkeLoop })
  | (MemoryGraphNodeBase & {
      readonly kind: "sirke_record";
      readonly sirkeRecord: KiokuSirkeRecord;
    });

export interface MemoryGraphEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: MemoryGraphEdgeKind;
  readonly weight: number;
  readonly derived: boolean;
  readonly label?: string;
}

export interface MemoryGraphStats {
  readonly factCount: number;
  readonly retiredFactCount: number;
  readonly problemCount: number;
  readonly attemptCount: number;
  readonly sirkeLoopCount: number;
  readonly sirkeRecordCount: number;
  readonly edgeCount: number;
}

export interface MemoryGraphViewModel {
  readonly layer: MemoryGraphLayer;
  readonly nodes: ReadonlyArray<MemoryGraphNode>;
  readonly edges: ReadonlyArray<MemoryGraphEdge>;
  readonly nodeById: ReadonlyMap<string, MemoryGraphNode>;
  readonly availableAccounts: ReadonlyArray<string>;
  readonly availableRepos: ReadonlyArray<string>;
  readonly availableFactTypes: ReadonlyArray<string>;
  readonly stats: MemoryGraphStats;
}

export interface MemoryNeighborhood {
  readonly focusId: string | null;
  readonly neighborIds: ReadonlySet<string>;
  readonly edgeIds: ReadonlySet<string>;
}

export const isMemoryFactRetired = (fact: KiokuFact) => fact.retired !== null;

/** `#46` rejects an empty `account` or `repo`, so a blank form field becomes an omitted key. */
export const memoryWriteScope = (account: string, repo: string) => {
  const trimmedAccount = account.trim();
  const trimmedRepo = repo.trim();
  return {
    ...(trimmedAccount.length === 0 ? {} : { account: trimmedAccount }),
    ...(trimmedRepo.length === 0 ? {} : { repo: trimmedRepo }),
  };
};

/** Wire names can be `null`, so each label falls back to the next best text and then the ID. */
export const memoryFactLabel = (fact: KiokuFact) =>
  fact.name?.trim() || fact.description?.trim() || fact.id;
export const memoryProblemLabel = (problem: KiokuProblem) =>
  problem.name?.trim() || problem.slug.trim() || problem.id;
export const memoryAttemptLabel = (attempt: KiokuAttempt) => attempt.what?.trim() || attempt.id;

/** The wire omits `state` on older servers, so derive it from the observation. */
export const memoryAttemptState = (attempt: KiokuAttempt) =>
  attempt.state ?? (attempt.observation === null ? "pending" : "observed");

function matchesSearchText(
  fields: ReadonlyArray<string | null | undefined>,
  query: string,
): boolean {
  if (query.length === 0) return true;
  return fields.some((field) => field != null && field.toLowerCase().includes(query));
}

function sortedUniqueNonEmpty(values: Iterable<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) seen.add(trimmed);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

function clusterKeyForScope(account: string, repo: string, fallback: string): string {
  return repo.trim() || account.trim() || fallback;
}

function groupBy<T>(items: ReadonlyArray<T>, key: (item: T) => string): Map<string, Array<T>> {
  const groups = new Map<string, Array<T>>();
  for (const item of items) {
    const bucket = groups.get(key(item));
    if (bucket === undefined) groups.set(key(item), [item]);
    else bucket.push(item);
  }
  return groups;
}

export function buildMemoryGraphViewModel(
  snapshot: KiokuMemoryGraphSnapshot,
  filter: MemoryGraphFilter,
): MemoryGraphViewModel {
  const scoped = [...snapshot.facts, ...snapshot.problems, ...snapshot.sirkeLoops];
  const availableAccounts = sortedUniqueNonEmpty(scoped.map((item) => item.account));
  const availableRepos = sortedUniqueNonEmpty(scoped.map((item) => item.repo));
  const availableFactTypes = sortedUniqueNonEmpty(snapshot.facts.map((fact) => fact.type));

  const query = (filter.query ?? "").trim().toLowerCase();
  const accountFilter = (filter.account ?? "").trim();
  const repoFilter = (filter.repo ?? "").trim();
  const factTypeFilter = filter.factType ?? "all";
  const includeRetired = filter.includeRetired ?? false;
  const includeFacts = filter.layer === "facts" || filter.layer === "combined";
  const includeAttempts = filter.layer === "attempts" || filter.layer === "combined";

  const inScope = (item: { readonly account: string; readonly repo: string }) =>
    (accountFilter.length === 0 || item.account === accountFilter) &&
    (repoFilter.length === 0 || item.repo === repoFilter);

  const nodes: Array<MemoryGraphNode> = [];
  const nodeById = new Map<string, MemoryGraphNode>();
  const addNode = (node: MemoryGraphNode) => {
    nodes.push(node);
    nodeById.set(node.id, node);
  };

  let includedFactCount = 0;
  let retiredFactCount = 0;
  let problemCount = 0;
  let attemptCount = 0;
  let sirkeLoopCount = 0;
  let sirkeRecordCount = 0;

  if (includeFacts) {
    for (const fact of snapshot.facts) {
      const retired = isMemoryFactRetired(fact);
      if (!includeRetired && retired) continue;
      if (!inScope(fact)) continue;
      if (factTypeFilter !== "all" && fact.type !== factTypeFilter) continue;
      const searchable = [
        fact.id,
        fact.name,
        fact.description,
        fact.body,
        fact.type,
        fact.account,
        fact.repo,
        fact.retired,
      ];
      if (!matchesSearchText(searchable, query)) continue;

      includedFactCount += 1;
      if (retired) retiredFactCount += 1;
      addNode({
        id: fact.id,
        kind: "fact",
        label: memoryFactLabel(fact),
        subtitle: fact.repo || fact.account || fact.type,
        clusterKey: clusterKeyForScope(fact.account, fact.repo, fact.type),
        radius: 15,
        retired,
        depth: 0,
        axis: "",
        fact,
      });
    }
  }

  if (includeAttempts) {
    const attemptsByProblem = groupBy(snapshot.attempts, (attempt) => attempt.problem);
    const recordsByLoop = groupBy(snapshot.sirkeRecords, (record) => record.sirkeId);
    const loopsByProblem = new Map<string, Array<KiokuSirkeLoop>>();
    const standaloneLoops: Array<KiokuSirkeLoop> = [];
    for (const loop of snapshot.sirkeLoops) {
      if (loop.problemId === null) {
        standaloneLoops.push(loop);
        continue;
      }
      const bucket = loopsByProblem.get(loop.problemId);
      if (bucket === undefined) loopsByProblem.set(loop.problemId, [loop]);
      else bucket.push(loop);
    }

    const recordMatchesQuery = (record: KiokuSirkeRecord) =>
      matchesSearchText(
        [
          record.id,
          record.op,
          record.kind,
          record.axis,
          record.axisLabel,
          record.status,
          record.author,
          record.summary,
          record.assumption,
          ...record.findings,
          ...record.evidence,
        ],
        query,
      );
    const loopSelfMatches = (loop: KiokuSirkeLoop) =>
      matchesSearchText(
        [loop.id, loop.slug, loop.title, loop.status, loop.author, loop.summary],
        query,
      );
    const loopMatchesQuery = (loop: KiokuSirkeLoop) =>
      loopSelfMatches(loop) || (recordsByLoop.get(loop.id) ?? []).some(recordMatchesQuery);
    const attemptMatchesQuery = (attempt: KiokuAttempt) =>
      matchesSearchText(
        [
          attempt.id,
          attempt.author,
          attempt.what,
          memoryAttemptState(attempt),
          attempt.observation?.judge,
          attempt.observation?.evidence,
        ],
        query,
      );

    const addLoopAndRecords = (loop: KiokuSirkeLoop, forceIncludeAllChildren: boolean) => {
      if (nodeById.has(loop.id)) return;
      addNode({
        id: loop.id,
        kind: "sirke_loop",
        label: loop.title,
        subtitle: loop.slug,
        clusterKey: clusterKeyForScope(loop.account, loop.repo, loop.id),
        radius: 17,
        retired: false,
        depth: 0,
        axis: "",
        sirkeLoop: loop,
      });
      sirkeLoopCount += 1;

      const records = recordsByLoop.get(loop.id) ?? [];
      const includeAll = forceIncludeAllChildren || query.length === 0 || loopSelfMatches(loop);
      const matchedRecordIds = new Set<string>(
        records.filter((record) => includeAll || recordMatchesQuery(record)).map((r) => r.id),
      );
      // Keep parent chains intact so filtered Sirke records stay connected to their loop.
      const recordById = new Map(records.map((record) => [record.id, record]));
      for (const id of Array.from(matchedRecordIds)) {
        let cursor = recordById.get(id)?.parentRecordId ?? null;
        while (cursor !== null && !matchedRecordIds.has(cursor)) {
          matchedRecordIds.add(cursor);
          cursor = recordById.get(cursor)?.parentRecordId ?? null;
        }
      }

      for (const record of records) {
        if (!matchedRecordIds.has(record.id) || nodeById.has(record.id)) continue;
        addNode({
          id: record.id,
          kind: "sirke_record",
          label: record.summary || record.id,
          subtitle: record.axis || record.kind,
          clusterKey: loop.id,
          radius: record.status === "winner" ? 15 : 12,
          retired: record.status === "pruned",
          depth: record.depth,
          axis: record.axis,
          sirkeRecord: record,
        });
        sirkeRecordCount += 1;
      }
    };

    for (const problem of snapshot.problems) {
      if (!inScope(problem)) continue;
      const problemAttempts = attemptsByProblem.get(problem.id) ?? [];
      const problemLoops = loopsByProblem.get(problem.id) ?? [];
      const problemDirectlyMatches = matchesSearchText(
        [
          problem.id,
          problem.slug,
          problem.name,
          problem.notes,
          problem.status,
          problem.account,
          problem.repo,
          ...problem.aliases,
        ],
        query,
      );
      const anyChildMatches =
        query.length === 0 ||
        problemAttempts.some(attemptMatchesQuery) ||
        problemLoops.some(loopMatchesQuery);
      if (!problemDirectlyMatches && !anyChildMatches) continue;

      addNode({
        id: problem.id,
        kind: "problem",
        label: memoryProblemLabel(problem),
        subtitle: problem.slug,
        clusterKey: clusterKeyForScope(problem.account, problem.repo, problem.id),
        radius: 22,
        retired: problem.status === "closed",
        depth: 0,
        axis: "",
        problem,
      });
      problemCount += 1;

      for (const attempt of problemAttempts) {
        if (!problemDirectlyMatches && query.length > 0 && !attemptMatchesQuery(attempt)) continue;
        if (nodeById.has(attempt.id)) continue;
        addNode({
          id: attempt.id,
          kind: "attempt",
          label: memoryAttemptLabel(attempt),
          subtitle: memoryAttemptState(attempt),
          clusterKey: problem.id,
          radius: 13,
          retired: false,
          depth: 1,
          axis: "",
          attempt,
        });
        attemptCount += 1;
      }

      for (const loop of problemLoops) {
        if (!problemDirectlyMatches && query.length > 0 && !loopMatchesQuery(loop)) continue;
        addLoopAndRecords(loop, problemDirectlyMatches);
      }
    }

    for (const loop of standaloneLoops) {
      if (!inScope(loop)) continue;
      if (query.length > 0 && !loopMatchesQuery(loop)) continue;
      addLoopAndRecords(loop, false);
    }
  }

  const edges: Array<MemoryGraphEdge> = [];
  for (const link of snapshot.factLinks) {
    if (!nodeById.has(link.fromId) || !nodeById.has(link.toId)) continue;
    edges.push({
      id: `link:${link.fromId}->${link.toId}:${link.edgeType}`,
      source: link.fromId,
      target: link.toId,
      kind: link.edgeType,
      weight: link.weight,
      derived: false,
      ...(link.note === null || link.note === "" ? {} : { label: link.note }),
    });
  }

  if (includeAttempts) {
    for (const attempt of snapshot.attempts) {
      if (!nodeById.has(attempt.problem) || !nodeById.has(attempt.id)) continue;
      edges.push({
        id: `pa:${attempt.problem}->${attempt.id}`,
        source: attempt.problem,
        target: attempt.id,
        kind: "problem_attempt",
        weight: 1.0,
        derived: false,
      });
    }

    for (const loop of snapshot.sirkeLoops) {
      if (loop.problemId === null || !nodeById.has(loop.problemId) || !nodeById.has(loop.id)) {
        continue;
      }
      edges.push({
        id: `ps:${loop.problemId}->${loop.id}`,
        source: loop.problemId,
        target: loop.id,
        kind: "problem_sirke_loop",
        weight: 1.1,
        derived: false,
      });
    }

    for (const record of snapshot.sirkeRecords) {
      if (!nodeById.has(record.id)) continue;
      const axisLabel = record.axis ? { label: record.axis } : {};
      if (record.parentRecordId !== null && nodeById.has(record.parentRecordId)) {
        edges.push({
          id: `srp:${record.parentRecordId}->${record.id}`,
          source: record.parentRecordId,
          target: record.id,
          kind: "sirke_record_parent",
          weight: 1.0,
          derived: false,
          ...axisLabel,
        });
      } else if (nodeById.has(record.sirkeId)) {
        edges.push({
          id: `slr:${record.sirkeId}->${record.id}`,
          source: record.sirkeId,
          target: record.id,
          kind: "sirke_loop_record",
          weight: 1.0,
          derived: false,
          ...axisLabel,
        });
      }
    }
  }

  return {
    layer: filter.layer,
    nodes,
    edges,
    nodeById,
    availableAccounts,
    availableRepos,
    availableFactTypes,
    stats: {
      factCount: includedFactCount,
      retiredFactCount,
      problemCount,
      attemptCount,
      sirkeLoopCount,
      sirkeRecordCount,
      edgeCount: edges.length,
    },
  };
}

export function getMemoryNodeNeighborhood(
  edges: ReadonlyArray<MemoryGraphEdge>,
  focusNodeId: string | null,
): MemoryNeighborhood {
  const neighborIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (focusNodeId === null) return { focusId: null, neighborIds, edgeIds };
  for (const edge of edges) {
    if (edge.source === focusNodeId) {
      neighborIds.add(edge.target);
      edgeIds.add(edge.id);
    } else if (edge.target === focusNodeId) {
      neighborIds.add(edge.source);
      edgeIds.add(edge.id);
    }
  }
  return { focusId: focusNodeId, neighborIds, edgeIds };
}

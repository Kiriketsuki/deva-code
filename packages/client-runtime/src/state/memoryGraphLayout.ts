import type {
  KiokuAttempt,
  KiokuFact,
  KiokuFactLinkEdgeType,
  KiokuFactType,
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
  readonly factType?: KiokuFactType | "all";
  readonly tag?: string;
  readonly includeRetired?: boolean;
}

export type MemoryGraphNodeKind = "fact" | "problem" | "attempt" | "sirke_loop" | "sirke_record";

export type MemoryGraphEdgeKind =
  | KiokuFactLinkEdgeType
  | "shared_tag"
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
  readonly availableTags: ReadonlyArray<string>;
  readonly stats: MemoryGraphStats;
}

export interface MemoryViewportRect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface MemoryLayoutNode {
  readonly id: string;
  readonly kind: MemoryGraphNodeKind;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
  readonly pinned: boolean;
  readonly anchorX: number;
  readonly anchorY: number;
}

export interface MemoryLayoutOptions {
  readonly damping?: number;
  readonly maxIterations?: number;
  readonly repulsion?: number;
  readonly springStrength?: number;
  readonly springLength?: number;
  readonly anchorStrength?: number;
  readonly maxVelocity?: number;
  readonly cellSize?: number;
  readonly settleDisplacement?: number;
  readonly settleEnergy?: number;
}

export interface MemoryLayoutState {
  readonly layer: MemoryGraphLayer;
  readonly nodes: ReadonlyArray<MemoryLayoutNode>;
  readonly nodeIndexById: ReadonlyMap<string, number>;
  readonly edges: ReadonlyArray<MemoryGraphEdge>;
  readonly iteration: number;
  readonly maxIterations: number;
  readonly alpha: number;
  readonly kineticEnergy: number;
  readonly maxDisplacement: number;
  readonly settled: boolean;
  readonly bounds: MemoryViewportRect;
}

export interface MemoryCulledViewport {
  readonly nodes: ReadonlyArray<MemoryLayoutNode>;
  readonly edges: ReadonlyArray<MemoryGraphEdge>;
  readonly visibleNodeIds: ReadonlySet<string>;
}

export interface MemoryNeighborhood {
  readonly focusId: string | null;
  readonly neighborIds: ReadonlySet<string>;
  readonly edgeIds: ReadonlySet<string>;
}

const DEFAULT_DAMPING = 0.82;
const DEFAULT_MAX_ITERATIONS = 240;
const DEFAULT_REPULSION = 1800;
const DEFAULT_SPRING_STRENGTH = 0.045;
const DEFAULT_SPRING_LENGTH = 110;
const DEFAULT_MAX_VELOCITY = 24;
const DEFAULT_CELL_SIZE = 180;
const DEFAULT_SETTLE_DISPLACEMENT = 0.15;
const DEFAULT_SETTLE_ENERGY = 0.05;
const SPATIAL_GRID_THRESHOLD = 60;
const MAX_DERIVED_SHARED_TAG_EDGES = 120;
const MAX_DERIVED_EDGES_PER_FACT = 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

const SIRKE_AXIS_SECTOR: Readonly<Record<KiokuSirkeAxis, number>> = {
  A: 0,
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
  "": 0,
};

function matchesSearchText(fields: ReadonlyArray<string | undefined>, query: string): boolean {
  if (query.length === 0) return true;
  for (const field of fields) {
    if (field !== undefined && field.toLowerCase().includes(query)) {
      return true;
    }
  }
  return false;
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
  const r = repo.trim();
  if (r.length > 0) return r;
  const a = account.trim();
  if (a.length > 0) return a;
  return fallback;
}

function undirectedPairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

export function buildMemoryGraphViewModel(
  snapshot: KiokuMemoryGraphSnapshot,
  filter: MemoryGraphFilter,
): MemoryGraphViewModel {
  const availableAccounts = sortedUniqueNonEmpty([
    ...snapshot.facts.map((fact) => fact.account),
    ...snapshot.problems.map((problem) => problem.account),
    ...snapshot.sirkeLoops.map((loop) => loop.account),
  ]);
  const availableRepos = sortedUniqueNonEmpty([
    ...snapshot.facts.map((fact) => fact.repo),
    ...snapshot.problems.map((problem) => problem.repo),
    ...snapshot.sirkeLoops.map((loop) => loop.repo),
  ]);
  const availableTags = sortedUniqueNonEmpty([
    ...snapshot.facts.flatMap((fact) => fact.tags),
    ...snapshot.problems.flatMap((problem) => problem.tags),
  ]);

  const query = (filter.query ?? "").trim().toLowerCase();
  const accountFilter = (filter.account ?? "").trim();
  const repoFilter = (filter.repo ?? "").trim();
  const tagFilter = (filter.tag ?? "").trim().toLowerCase();
  const factTypeFilter = filter.factType ?? "all";
  const includeRetired = filter.includeRetired ?? false;

  const includeFacts = filter.layer === "facts" || filter.layer === "combined";
  const includeAttempts = filter.layer === "attempts" || filter.layer === "combined";

  const nodes: Array<MemoryGraphNode> = [];
  const nodeById = new Map<string, MemoryGraphNode>();
  const includedFacts: Array<KiokuFact> = [];

  let retiredFactCount = 0;
  let problemCount = 0;
  let attemptCount = 0;
  let sirkeLoopCount = 0;
  let sirkeRecordCount = 0;

  if (includeFacts) {
    for (const fact of snapshot.facts) {
      if (!includeRetired && fact.retired) continue;
      if (accountFilter.length > 0 && fact.account !== accountFilter) continue;
      if (repoFilter.length > 0 && fact.repo !== repoFilter) continue;
      if (factTypeFilter !== "all" && fact.type !== factTypeFilter) continue;
      if (tagFilter.length > 0 && !fact.tags.some((tag) => tag.toLowerCase() === tagFilter)) {
        continue;
      }
      if (
        !matchesSearchText(
          [fact.id, fact.title, fact.body, fact.type, fact.account, fact.repo, ...fact.tags],
          query,
        )
      ) {
        continue;
      }

      includedFacts.push(fact);
      if (fact.retired) retiredFactCount += 1;
      const node: MemoryGraphNode = {
        id: fact.id,
        kind: "fact",
        label: fact.title,
        subtitle: fact.repo || fact.account || fact.type,
        clusterKey: clusterKeyForScope(fact.account, fact.repo, fact.type),
        radius: fact.type === "decision" ? 18 : 15,
        retired: fact.retired,
        depth: 0,
        axis: "",
        fact,
      };
      nodes.push(node);
      nodeById.set(node.id, node);
    }
  }

  if (includeAttempts) {
    const attemptsByProblem = new Map<string, Array<KiokuAttempt>>();
    for (const attempt of snapshot.attempts) {
      const list = attemptsByProblem.get(attempt.problem_id);
      if (list === undefined) {
        attemptsByProblem.set(attempt.problem_id, [attempt]);
      } else {
        list.push(attempt);
      }
    }

    const recordsByLoop = new Map<string, Array<KiokuSirkeRecord>>();
    for (const record of snapshot.sirkeRecords) {
      const list = recordsByLoop.get(record.sirke_id);
      if (list === undefined) {
        recordsByLoop.set(record.sirke_id, [record]);
      } else {
        list.push(record);
      }
    }

    const loopsByProblem = new Map<string, Array<KiokuSirkeLoop>>();
    const standaloneLoops: Array<KiokuSirkeLoop> = [];
    for (const loop of snapshot.sirkeLoops) {
      if (loop.problem_id === undefined) {
        standaloneLoops.push(loop);
      } else {
        const list = loopsByProblem.get(loop.problem_id);
        if (list === undefined) {
          loopsByProblem.set(loop.problem_id, [loop]);
        } else {
          list.push(loop);
        }
      }
    }

    const recordMatchesQuery = (record: KiokuSirkeRecord) =>
      matchesSearchText(
        [
          record.id,
          record.op,
          record.kind,
          record.axis,
          record.axis_label,
          record.status,
          record.author,
          record.summary,
          record.assumption,
          ...record.findings,
          ...record.evidence,
        ],
        query,
      );

    const loopMatchesQuery = (loop: KiokuSirkeLoop) =>
      matchesSearchText(
        [loop.id, loop.slug, loop.title, loop.status, loop.author, loop.summary],
        query,
      ) || (recordsByLoop.get(loop.id) ?? []).some(recordMatchesQuery);

    const attemptMatchesQuery = (attempt: KiokuAttempt) =>
      matchesSearchText(
        [
          attempt.id,
          attempt.author,
          attempt.prediction,
          attempt.status,
          attempt.judge,
          attempt.verdict,
          attempt.evidence,
        ],
        query,
      );

    const addLoopAndRecords = (loop: KiokuSirkeLoop, forceIncludeAllChildren: boolean) => {
      if (nodeById.has(loop.id)) return;
      const loopNode: MemoryGraphNode = {
        id: loop.id,
        kind: "sirke_loop",
        label: loop.title,
        subtitle: `${loop.status} · ${loop.slug}`,
        clusterKey: clusterKeyForScope(loop.account, loop.repo, loop.id),
        radius: 17,
        retired: false,
        depth: 0,
        axis: "",
        sirkeLoop: loop,
      };
      nodes.push(loopNode);
      nodeById.set(loopNode.id, loopNode);
      sirkeLoopCount += 1;

      const records = recordsByLoop.get(loop.id) ?? [];
      const selfMatches =
        forceIncludeAllChildren ||
        query.length === 0 ||
        matchesSearchText(
          [loop.id, loop.slug, loop.title, loop.status, loop.author, loop.summary],
          query,
        );
      const matchedRecordIds = new Set<string>();
      for (const record of records) {
        if (selfMatches || recordMatchesQuery(record)) {
          matchedRecordIds.add(record.id);
        }
      }
      // Keep parent chains intact so filtered Sirke records stay connected to their loop.
      const recordById = new Map(records.map((record) => [record.id, record]));
      for (const id of Array.from(matchedRecordIds)) {
        let cursor = recordById.get(id)?.parent_record_id;
        while (cursor !== undefined && !matchedRecordIds.has(cursor)) {
          matchedRecordIds.add(cursor);
          cursor = recordById.get(cursor)?.parent_record_id;
        }
      }

      for (const record of records) {
        if (!matchedRecordIds.has(record.id) || nodeById.has(record.id)) continue;
        const axisTag = record.axis
          ? `${record.axis}${record.axis_label ? `·${record.axis_label}` : ""}`
          : record.kind;
        const recordNode: MemoryGraphNode = {
          id: record.id,
          kind: "sirke_record",
          label: record.summary || record.id,
          subtitle: `${axisTag} · ${record.status}`,
          clusterKey: loop.id,
          radius: record.status === "winner" ? 15 : 12,
          retired: record.status === "pruned",
          depth: record.depth,
          axis: record.axis,
          sirkeRecord: record,
        };
        nodes.push(recordNode);
        nodeById.set(recordNode.id, recordNode);
        sirkeRecordCount += 1;
      }
    };

    for (const problem of snapshot.problems) {
      if (accountFilter.length > 0 && problem.account !== accountFilter) continue;
      if (repoFilter.length > 0 && problem.repo !== repoFilter) continue;
      if (tagFilter.length > 0 && !problem.tags.some((tag) => tag.toLowerCase() === tagFilter)) {
        continue;
      }

      const problemAttempts = attemptsByProblem.get(problem.id) ?? [];
      const problemLoops = loopsByProblem.get(problem.id) ?? [];
      const problemDirectlyMatches = matchesSearchText(
        [
          problem.id,
          problem.slug,
          problem.title,
          problem.root_cause,
          problem.status,
          problem.account,
          problem.repo,
          ...problem.aliases,
          ...problem.tags,
        ],
        query,
      );
      const anyChildMatches =
        query.length === 0 ||
        problemAttempts.some(attemptMatchesQuery) ||
        problemLoops.some(loopMatchesQuery);

      if (!problemDirectlyMatches && !anyChildMatches) continue;

      const problemNode: MemoryGraphNode = {
        id: problem.id,
        kind: "problem",
        label: problem.title,
        subtitle: `${problem.status} · ${problem.slug}`,
        clusterKey: clusterKeyForScope(problem.account, problem.repo, problem.id),
        radius: 22,
        retired: problem.status === "closed",
        depth: 0,
        axis: "",
        problem,
      };
      nodes.push(problemNode);
      nodeById.set(problemNode.id, problemNode);
      problemCount += 1;

      for (const attempt of problemAttempts) {
        if (!problemDirectlyMatches && query.length > 0 && !attemptMatchesQuery(attempt)) continue;
        if (nodeById.has(attempt.id)) continue;
        const attemptNode: MemoryGraphNode = {
          id: attempt.id,
          kind: "attempt",
          label: attempt.prediction || attempt.id,
          subtitle: attempt.verdict ? `${attempt.status} · ${attempt.verdict}` : attempt.status,
          clusterKey: problem.id,
          radius: 13,
          retired: false,
          depth: 1,
          axis: "",
          attempt,
        };
        nodes.push(attemptNode);
        nodeById.set(attemptNode.id, attemptNode);
        attemptCount += 1;
      }

      for (const loop of problemLoops) {
        if (!problemDirectlyMatches && query.length > 0 && !loopMatchesQuery(loop)) continue;
        addLoopAndRecords(loop, problemDirectlyMatches);
      }
    }

    for (const loop of standaloneLoops) {
      if (accountFilter.length > 0 && loop.account !== accountFilter) continue;
      if (repoFilter.length > 0 && loop.repo !== repoFilter) continue;
      if (tagFilter.length > 0) continue;
      if (query.length > 0 && !loopMatchesQuery(loop)) continue;
      addLoopAndRecords(loop, false);
    }
  }

  const edges: Array<MemoryGraphEdge> = [];
  const explicitPairs = new Set<string>();

  for (const link of snapshot.factLinks) {
    if (!nodeById.has(link.from_id) || !nodeById.has(link.to_id)) continue;
    explicitPairs.add(undirectedPairKey(link.from_id, link.to_id));
    edges.push({
      id: `link:${link.from_id}->${link.to_id}:${link.edge_type}`,
      source: link.from_id,
      target: link.to_id,
      kind: link.edge_type,
      weight: link.weight,
      derived: false,
      ...(link.note === undefined ? {} : { label: link.note }),
    });
  }

  if (includeFacts && includedFacts.length > 1) {
    const factsByTag = new Map<string, Array<KiokuFact>>();
    for (const fact of includedFacts) {
      for (const rawTag of fact.tags) {
        const tag = rawTag.trim().toLowerCase();
        if (tag.length === 0) continue;
        const bucket = factsByTag.get(tag);
        if (bucket === undefined) {
          factsByTag.set(tag, [fact]);
        } else {
          bucket.push(fact);
        }
      }
    }

    const derivedDegree = new Map<string, number>();
    const derivedPairs = new Set<string>();
    const sortedTags = [...factsByTag.keys()].sort((a, b) => a.localeCompare(b));
    let derivedCount = 0;

    for (const tag of sortedTags) {
      if (derivedCount >= MAX_DERIVED_SHARED_TAG_EDGES) break;
      const tagged = factsByTag.get(tag)!;
      if (tagged.length < 2) continue;
      const ordered = [...tagged].sort((a, b) => a.id.localeCompare(b.id));
      for (let i = 0; i < ordered.length - 1; i += 1) {
        if (derivedCount >= MAX_DERIVED_SHARED_TAG_EDGES) break;
        const a = ordered[i]!;
        const b = ordered[i + 1]!;
        const pair = undirectedPairKey(a.id, b.id);
        if (explicitPairs.has(pair) || derivedPairs.has(pair)) continue;
        const degA = derivedDegree.get(a.id) ?? 0;
        const degB = derivedDegree.get(b.id) ?? 0;
        if (degA >= MAX_DERIVED_EDGES_PER_FACT || degB >= MAX_DERIVED_EDGES_PER_FACT) continue;
        derivedPairs.add(pair);
        derivedDegree.set(a.id, degA + 1);
        derivedDegree.set(b.id, degB + 1);
        derivedCount += 1;
        edges.push({
          id: `tag:${a.id}->${b.id}:${tag}`,
          source: a.id,
          target: b.id,
          kind: "shared_tag",
          weight: 0.35,
          derived: true,
          label: tag,
        });
      }
    }
  }

  if (includeAttempts) {
    for (const attempt of snapshot.attempts) {
      if (!nodeById.has(attempt.problem_id) || !nodeById.has(attempt.id)) continue;
      edges.push({
        id: `pa:${attempt.problem_id}->${attempt.id}`,
        source: attempt.problem_id,
        target: attempt.id,
        kind: "problem_attempt",
        weight: 1.0,
        derived: false,
      });
    }

    for (const loop of snapshot.sirkeLoops) {
      if (loop.problem_id !== undefined && nodeById.has(loop.problem_id) && nodeById.has(loop.id)) {
        edges.push({
          id: `ps:${loop.problem_id}->${loop.id}`,
          source: loop.problem_id,
          target: loop.id,
          kind: "problem_sirke_loop",
          weight: 1.1,
          derived: false,
        });
      }
    }

    for (const record of snapshot.sirkeRecords) {
      if (!nodeById.has(record.id)) continue;
      if (record.parent_record_id !== undefined && nodeById.has(record.parent_record_id)) {
        edges.push({
          id: `srp:${record.parent_record_id}->${record.id}`,
          source: record.parent_record_id,
          target: record.id,
          kind: "sirke_record_parent",
          weight: 1.0,
          derived: false,
          ...(record.axis ? { label: record.axis } : {}),
        });
      } else if (nodeById.has(record.sirke_id)) {
        edges.push({
          id: `slr:${record.sirke_id}->${record.id}`,
          source: record.sirke_id,
          target: record.id,
          kind: "sirke_loop_record",
          weight: 1.0,
          derived: false,
          ...(record.axis ? { label: record.axis } : {}),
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
    availableTags,
    stats: {
      factCount: includedFacts.length,
      retiredFactCount,
      problemCount,
      attemptCount,
      sirkeLoopCount,
      sirkeRecordCount,
      edgeCount: edges.length,
    },
  };
}

function hashStringUnit(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

function computeBounds(nodes: ReadonlyArray<MemoryLayoutNode>): MemoryViewportRect {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    minX = Math.min(minX, node.x - node.radius);
    minY = Math.min(minY, node.y - node.radius);
    maxX = Math.max(maxX, node.x + node.radius);
    maxY = Math.max(maxY, node.y + node.radius);
  }
  return { minX, minY, maxX, maxY };
}

function springRestLength(kind: MemoryGraphEdgeKind, baseLength: number): number {
  switch (kind) {
    case "sirke_record_parent":
      return baseLength * 0.72;
    case "sirke_loop_record":
      return baseLength * 0.82;
    case "problem_attempt":
      return baseLength * 0.88;
    case "problem_sirke_loop":
      return baseLength * 1.2;
    case "shared_tag":
      return baseLength * 1.35;
    case "relates_to":
    case "supersedes":
    case "contradicts":
    case "belongs_to":
      return baseLength;
  }
}

export function createMemoryLayoutState(
  viewModel: MemoryGraphViewModel,
  options: MemoryLayoutOptions = {},
): MemoryLayoutState {
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const nodeIndexById = new Map<string, number>();

  if (viewModel.nodes.length === 0) {
    return {
      layer: viewModel.layer,
      nodes: [],
      nodeIndexById,
      edges: viewModel.edges,
      iteration: 0,
      maxIterations,
      alpha: 0,
      kineticEnergy: 0,
      maxDisplacement: 0,
      settled: true,
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  const anchors = new Map<string, { readonly x: number; readonly y: number }>();

  // 1. Place fact cluster wells (for `facts` and `combined` modes).
  const factClusterKeys = sortedUniqueNonEmpty(
    viewModel.nodes.filter((node) => node.kind === "fact").map((node) => node.clusterKey),
  );
  const clusterWellCenter = new Map<string, { readonly x: number; readonly y: number }>();
  const clusterRingRadius =
    factClusterKeys.length <= 1 ? 0 : Math.max(180, factClusterKeys.length * 64);
  for (let i = 0; i < factClusterKeys.length; i += 1) {
    const key = factClusterKeys[i]!;
    const angle = (i / Math.max(1, factClusterKeys.length)) * Math.PI * 2;
    clusterWellCenter.set(key, {
      x: Math.cos(angle) * clusterRingRadius,
      y: Math.sin(angle) * clusterRingRadius,
    });
  }

  // 2. Place Problem hubs & standalone Sirke loops radially for `attempts` / `combined`.
  const problemNodes = viewModel.nodes.filter((node) => node.kind === "problem");
  const standaloneLoopNodes = viewModel.nodes.filter(
    (node) => node.kind === "sirke_loop" && node.sirkeLoop.problem_id === undefined,
  );
  const hubOffsetX = viewModel.layer === "combined" && factClusterKeys.length > 0 ? 340 : 0;
  const hubNodes = [...problemNodes, ...standaloneLoopNodes];
  const hubRingRadius = hubNodes.length <= 1 ? 0 : Math.max(240, hubNodes.length * 110);
  for (let i = 0; i < hubNodes.length; i += 1) {
    const hub = hubNodes[i]!;
    const angle = (i / Math.max(1, hubNodes.length)) * Math.PI * 2 - Math.PI / 2;
    anchors.set(hub.id, {
      x: hubOffsetX + Math.cos(angle) * hubRingRadius,
      y: Math.sin(angle) * hubRingRadius,
    });
  }

  // 3. Place Attempts and problem-attached Sirke loops around their Problem hubs.
  const attemptsByProblem = new Map<string, Array<MemoryGraphNode>>();
  const loopsByProblem = new Map<string, Array<MemoryGraphNode>>();
  for (const node of viewModel.nodes) {
    if (node.kind === "attempt") {
      const list = attemptsByProblem.get(node.attempt.problem_id) ?? [];
      list.push(node);
      attemptsByProblem.set(node.attempt.problem_id, list);
    } else if (node.kind === "sirke_loop" && node.sirkeLoop.problem_id !== undefined) {
      const list = loopsByProblem.get(node.sirkeLoop.problem_id) ?? [];
      list.push(node);
      loopsByProblem.set(node.sirkeLoop.problem_id, list);
    }
  }

  for (const [problemId, list] of attemptsByProblem) {
    const hub = anchors.get(problemId) ?? { x: hubOffsetX, y: 0 };
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i]!;
      const angle = ((i + 0.5) / Math.max(1, list.length)) * Math.PI + Math.PI;
      anchors.set(node.id, {
        x: hub.x + Math.cos(angle) * 115,
        y: hub.y + Math.sin(angle) * 115,
      });
    }
  }

  for (const [problemId, list] of loopsByProblem) {
    const hub = anchors.get(problemId) ?? { x: hubOffsetX, y: 0 };
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i]!;
      const angle = ((i + 0.5) / Math.max(1, list.length)) * Math.PI;
      anchors.set(node.id, {
        x: hub.x + Math.cos(angle) * 155,
        y: hub.y + Math.sin(angle) * 155,
      });
    }
  }

  // 4. Place Sirke records by depth (0..3) and orthogonal axis (A..F) around their loop.
  const recordsByLoop = new Map<
    string,
    Array<Extract<MemoryGraphNode, { kind: "sirke_record" }>>
  >();
  for (const node of viewModel.nodes) {
    if (node.kind !== "sirke_record") continue;
    const list = recordsByLoop.get(node.sirkeRecord.sirke_id) ?? [];
    list.push(node);
    recordsByLoop.set(node.sirkeRecord.sirke_id, list);
  }

  for (const [loopId, records] of recordsByLoop) {
    const loopCenter = anchors.get(loopId) ?? { x: hubOffsetX, y: 0 };
    const ordered = [...records].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));
    const siblingsByBucket = new Map<string, number>();
    for (const record of ordered) {
      const sector = SIRKE_AXIS_SECTOR[record.axis];
      const bucketKey = `${record.depth}:${record.axis}`;
      const siblingIndex = siblingsByBucket.get(bucketKey) ?? 0;
      siblingsByBucket.set(bucketKey, siblingIndex + 1);
      const baseAngle =
        record.axis === ""
          ? hashStringUnit(record.id) * Math.PI * 2
          : (sector / 6) * Math.PI * 2 + (siblingIndex * 0.24 - 0.12);
      const radius = 85 * (record.depth + 1);
      anchors.set(record.id, {
        x: loopCenter.x + Math.cos(baseAngle) * radius,
        y: loopCenter.y + Math.sin(baseAngle) * radius,
      });
    }
  }

  // 5. Build deterministic initial layout nodes with seeded spiral jitter around anchors.
  const factIndexPerCluster = new Map<string, number>();
  const layoutNodes: Array<MemoryLayoutNode> = viewModel.nodes.map((node, index) => {
    nodeIndexById.set(node.id, index);
    if (node.kind === "fact") {
      const well = clusterWellCenter.get(node.clusterKey) ?? { x: 0, y: 0 };
      const localIndex = factIndexPerCluster.get(node.clusterKey) ?? 0;
      factIndexPerCluster.set(node.clusterKey, localIndex + 1);
      const angle = localIndex * GOLDEN_ANGLE + hashStringUnit(node.id) * 0.5;
      const dist = 28 * Math.sqrt(localIndex + 1);
      return {
        id: node.id,
        kind: node.kind,
        x: well.x + Math.cos(angle) * dist,
        y: well.y + Math.sin(angle) * dist,
        vx: 0,
        vy: 0,
        radius: node.radius,
        pinned: false,
        anchorX: well.x,
        anchorY: well.y,
      };
    }

    const anchor = anchors.get(node.id) ?? { x: 0, y: 0 };
    const jitterAngle = hashStringUnit(`${node.id}:a`) * Math.PI * 2;
    const jitterRadius = 6 + hashStringUnit(`${node.id}:r`) * 12;
    return {
      id: node.id,
      kind: node.kind,
      x: anchor.x + Math.cos(jitterAngle) * jitterRadius,
      y: anchor.y + Math.sin(jitterAngle) * jitterRadius,
      vx: 0,
      vy: 0,
      radius: node.radius,
      pinned: false,
      anchorX: anchor.x,
      anchorY: anchor.y,
    };
  });

  return {
    layer: viewModel.layer,
    nodes: layoutNodes,
    nodeIndexById,
    edges: viewModel.edges,
    iteration: 0,
    maxIterations,
    alpha: 1.0,
    kineticEnergy: 1.0,
    maxDisplacement: 1.0,
    settled: false,
    bounds: computeBounds(layoutNodes),
  };
}

export function stepMemoryLayout(
  state: MemoryLayoutState,
  options: MemoryLayoutOptions = {},
): MemoryLayoutState {
  if (state.settled) {
    return state;
  }

  const count = state.nodes.length;
  if (count === 0) {
    return { ...state, settled: true, kineticEnergy: 0, maxDisplacement: 0 };
  }

  const damping = options.damping ?? DEFAULT_DAMPING;
  const maxIterations = options.maxIterations ?? state.maxIterations;
  const repulsion = options.repulsion ?? DEFAULT_REPULSION;
  const springStrength = options.springStrength ?? DEFAULT_SPRING_STRENGTH;
  const baseSpringLength = options.springLength ?? DEFAULT_SPRING_LENGTH;
  const anchorStrength = options.anchorStrength ?? (state.layer === "attempts" ? 0.14 : 0.06);
  const maxVelocity = options.maxVelocity ?? DEFAULT_MAX_VELOCITY;
  const cellSize = Math.max(48, options.cellSize ?? DEFAULT_CELL_SIZE);
  const settleDisplacement = options.settleDisplacement ?? DEFAULT_SETTLE_DISPLACEMENT;
  const settleEnergy = options.settleEnergy ?? DEFAULT_SETTLE_ENERGY;

  const fx = new Float64Array(count);
  const fy = new Float64Array(count);

  const applyPairRepulsion = (i: number, j: number) => {
    const a = state.nodes[i]!;
    const b = state.nodes[j]!;
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let distSq = dx * dx + dy * dy;
    if (distSq === 0) {
      const deterministicAngle = ((i * 31 + j * 17) % 360) * (Math.PI / 180);
      dx = Math.cos(deterministicAngle) * 0.5;
      dy = Math.sin(deterministicAngle) * 0.5;
      distSq = 0.25;
    }
    const maxRange = cellSize * 2.5;
    if (distSq > maxRange * maxRange) return;

    const dist = Math.sqrt(distSq);
    const softenedDistSq = Math.max(distSq, 256);
    let force = repulsion / softenedDistSq;

    const minSpacing = a.radius + b.radius + 14;
    if (dist < minSpacing) {
      force += (minSpacing - dist) * 0.35;
    }

    const ux = dx / dist;
    const uy = dy / dist;
    const pushX = ux * force;
    const pushY = uy * force;
    fx[i] = fx[i]! - pushX;
    fy[i] = fy[i]! - pushY;
    fx[j] = fx[j]! + pushX;
    fy[j] = fy[j]! + pushY;
  };

  if (count <= SPATIAL_GRID_THRESHOLD) {
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        applyPairRepulsion(i, j);
      }
    }
  } else {
    const grid = new Map<string, Array<number>>();
    const cellCoordsX = new Int32Array(count);
    const cellCoordsY = new Int32Array(count);
    for (let i = 0; i < count; i += 1) {
      const node = state.nodes[i]!;
      const cx = Math.floor(node.x / cellSize);
      const cy = Math.floor(node.y / cellSize);
      cellCoordsX[i] = cx;
      cellCoordsY[i] = cy;
      const key = `${cx},${cy}`;
      const bucket = grid.get(key);
      if (bucket === undefined) {
        grid.set(key, [i]);
      } else {
        bucket.push(i);
      }
    }

    for (let i = 0; i < count; i += 1) {
      const cx = cellCoordsX[i]!;
      const cy = cellCoordsY[i]!;
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const bucket = grid.get(`${cx + ox},${cy + oy}`);
          if (bucket === undefined) continue;
          for (let b = 0; b < bucket.length; b += 1) {
            const j = bucket[b]!;
            if (j > i) applyPairRepulsion(i, j);
          }
        }
      }
    }
  }

  // Spring attraction along edges.
  for (const edge of state.edges) {
    const srcIdx = state.nodeIndexById.get(edge.source);
    const tgtIdx = state.nodeIndexById.get(edge.target);
    if (srcIdx === undefined || tgtIdx === undefined || srcIdx === tgtIdx) continue;
    const src = state.nodes[srcIdx]!;
    const tgt = state.nodes[tgtIdx]!;
    const dx = tgt.x - src.x;
    const dy = tgt.y - src.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) continue;
    const targetLen = springRestLength(edge.kind, baseSpringLength);
    const force = (dist - targetLen) * springStrength * Math.max(0.2, edge.weight);
    const pullX = (dx / dist) * force;
    const pullY = (dy / dist) * force;
    fx[srcIdx] = fx[srcIdx]! + pullX;
    fy[srcIdx] = fy[srcIdx]! + pullY;
    fx[tgtIdx] = fx[tgtIdx]! - pullX;
    fy[tgtIdx] = fy[tgtIdx]! - pullY;
  }

  // Anchor gravity keeps clusters & tree levels legible without fighting local springs.
  for (let i = 0; i < count; i += 1) {
    const node = state.nodes[i]!;
    if (node.pinned) continue;
    fx[i] = fx[i]! + (node.anchorX - node.x) * anchorStrength;
    fy[i] = fy[i]! + (node.anchorY - node.y) * anchorStrength;
  }

  const nextAlpha = Math.max(0.01, state.alpha * 0.96);
  const nextIteration = state.iteration + 1;
  let maxDisplacement = 0;
  let totalEnergy = 0;

  const integratedNodes: Array<MemoryLayoutNode> = new Array<MemoryLayoutNode>(count);
  for (let i = 0; i < count; i += 1) {
    const node = state.nodes[i]!;
    if (node.pinned) {
      integratedNodes[i] = node.vx === 0 && node.vy === 0 ? node : { ...node, vx: 0, vy: 0 };
      continue;
    }
    let vx = (node.vx + fx[i]! * nextAlpha) * damping;
    let vy = (node.vy + fy[i]! * nextAlpha) * damping;
    const speed = Math.hypot(vx, vy);
    if (speed > maxVelocity) {
      const scale = maxVelocity / speed;
      vx *= scale;
      vy *= scale;
    }
    const displacement = Math.hypot(vx, vy);
    if (displacement > maxDisplacement) maxDisplacement = displacement;
    totalEnergy += 0.5 * (vx * vx + vy * vy);
    integratedNodes[i] = {
      ...node,
      x: node.x + vx,
      y: node.y + vy,
      vx,
      vy,
    };
  }

  const kineticEnergy = totalEnergy / count;
  const settled =
    (nextIteration >= 8 && maxDisplacement < settleDisplacement && kineticEnergy < settleEnergy) ||
    nextIteration >= maxIterations;

  const finalNodes = settled
    ? integratedNodes.map((node) =>
        node.vx === 0 && node.vy === 0 ? node : { ...node, vx: 0, vy: 0 },
      )
    : integratedNodes;

  return {
    layer: state.layer,
    nodes: finalNodes,
    nodeIndexById: state.nodeIndexById,
    edges: state.edges,
    iteration: nextIteration,
    maxIterations,
    alpha: settled ? 0 : nextAlpha,
    kineticEnergy: settled ? 0 : kineticEnergy,
    maxDisplacement: settled ? 0 : maxDisplacement,
    settled,
    bounds: computeBounds(finalNodes),
  };
}

export function runMemoryLayoutToConvergence(
  viewModel: MemoryGraphViewModel,
  options: MemoryLayoutOptions = {},
): MemoryLayoutState {
  let state = createMemoryLayoutState(viewModel, options);
  while (!state.settled) {
    state = stepMemoryLayout(state, options);
  }
  return state;
}

export function pinMemoryLayoutNode(
  state: MemoryLayoutState,
  nodeId: string,
  x: number,
  y: number,
): MemoryLayoutState {
  const index = state.nodeIndexById.get(nodeId);
  if (index === undefined) return state;
  const nextNodes = state.nodes.map((node, idx) =>
    idx === index ? { ...node, x, y, vx: 0, vy: 0, pinned: true } : node,
  );
  return {
    ...state,
    nodes: nextNodes,
    iteration: Math.min(state.iteration, Math.max(0, state.maxIterations - 60)),
    alpha: Math.max(state.alpha, 0.35),
    settled: false,
    bounds: computeBounds(nextNodes),
  };
}

export function releaseMemoryLayoutNode(
  state: MemoryLayoutState,
  nodeId: string,
): MemoryLayoutState {
  const index = state.nodeIndexById.get(nodeId);
  if (index === undefined) return state;
  const current = state.nodes[index]!;
  if (!current.pinned) return state;
  const nextNodes = state.nodes.map((node, idx) =>
    idx === index ? { ...node, pinned: false } : node,
  );
  return {
    ...state,
    nodes: nextNodes,
    iteration: Math.min(state.iteration, Math.max(0, state.maxIterations - 60)),
    alpha: Math.max(state.alpha, 0.25),
    settled: false,
  };
}

export function reheatMemoryLayout(state: MemoryLayoutState, alpha = 0.5): MemoryLayoutState {
  if (state.nodes.length === 0) return state;
  const clampedAlpha = Math.max(0.05, Math.min(1.0, alpha));
  return {
    ...state,
    iteration: 0,
    alpha: clampedAlpha,
    settled: false,
  };
}

export function cullMemoryLayoutViewport(
  state: MemoryLayoutState,
  edges: ReadonlyArray<MemoryGraphEdge>,
  viewport: MemoryViewportRect,
  padding = 48,
): MemoryCulledViewport {
  const minX = viewport.minX - padding;
  const minY = viewport.minY - padding;
  const maxX = viewport.maxX + padding;
  const maxY = viewport.maxY + padding;

  const visibleNodes: Array<MemoryLayoutNode> = [];
  const visibleNodeIds = new Set<string>();

  for (const node of state.nodes) {
    if (
      node.x + node.radius >= minX &&
      node.x - node.radius <= maxX &&
      node.y + node.radius >= minY &&
      node.y - node.radius <= maxY
    ) {
      visibleNodes.push(node);
      visibleNodeIds.add(node.id);
    }
  }

  const visibleEdges = edges.filter(
    (edge) => visibleNodeIds.has(edge.source) || visibleNodeIds.has(edge.target),
  );

  return {
    nodes: visibleNodes,
    edges: visibleEdges,
    visibleNodeIds,
  };
}

export function getMemoryNodeNeighborhood(
  edges: ReadonlyArray<MemoryGraphEdge>,
  focusNodeId: string | null,
): MemoryNeighborhood {
  const neighborIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (focusNodeId === null) {
    return { focusId: null, neighborIds, edgeIds };
  }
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

import type { MemoryGraphEdgeKind, MemoryGraphNode } from "@deva/client-runtime/state/memoryGraph";
import { memoryAttemptState } from "@deva/client-runtime/state/memoryGraph";

export interface MemoryNodeTone {
  readonly fill: string;
  readonly stroke: string;
  readonly dashed: boolean;
}

const NEUTRAL_TONE: MemoryNodeTone = {
  fill: "fill-muted/70",
  stroke: "stroke-muted-foreground",
  dashed: false,
};

/** Sirke statuses are open strings on the wire, so an unknown status gets the neutral tone. */
function sirkeStatusTone(status: string): MemoryNodeTone {
  switch (status) {
    case "winner":
    case "go":
    case "passed":
    case "merged-in":
      return { fill: "fill-success/20", stroke: "stroke-success", dashed: false };
    case "pruned":
    case "closed":
      return { fill: "fill-destructive/15", stroke: "stroke-destructive/80", dashed: true };
    case "no-go":
    case "failed":
      return { fill: "fill-destructive/15", stroke: "stroke-destructive/80", dashed: false };
    case "escalated":
    case "parked":
      return { fill: "fill-warning/20", stroke: "stroke-warning", dashed: false };
    case "running":
    case "open":
      return { fill: "fill-info/20", stroke: "stroke-info", dashed: false };
    default:
      return NEUTRAL_TONE;
  }
}

function factTone(type: string): MemoryNodeTone {
  switch (type) {
    case "decision":
      return { fill: "fill-primary/20", stroke: "stroke-primary", dashed: false };
    case "project":
      return { fill: "fill-info/20", stroke: "stroke-info", dashed: false };
    case "reference":
      return { fill: "fill-success/20", stroke: "stroke-success", dashed: false };
    case "user":
      return { fill: "fill-warning/20", stroke: "stroke-warning", dashed: false };
    default:
      return NEUTRAL_TONE;
  }
}

function problemTone(status: string | null): MemoryNodeTone {
  switch (status) {
    case "open":
      return { fill: "fill-destructive/20", stroke: "stroke-destructive", dashed: false };
    case "resolved":
      return { fill: "fill-success/20", stroke: "stroke-success", dashed: false };
    case "closed":
    case "merged":
      return { fill: "fill-muted/60", stroke: "stroke-muted-foreground/70", dashed: true };
    default:
      return NEUTRAL_TONE;
  }
}

/** An observed attempt has no verdict, so the pass ratio sets the tone. */
function attemptTone(node: Extract<MemoryGraphNode, { kind: "attempt" }>): MemoryNodeTone {
  const { attempt } = node;
  if (memoryAttemptState(attempt) === "pending") {
    return { fill: "fill-warning/20", stroke: "stroke-warning", dashed: true };
  }
  const observation = attempt.observation;
  const passed = observation?.passed;
  const total = observation?.total;
  if (passed === null || passed === undefined || total === null || total === undefined) {
    return NEUTRAL_TONE;
  }
  if (total <= 0) return NEUTRAL_TONE;
  if (passed >= total) {
    return { fill: "fill-success/20", stroke: "stroke-success", dashed: false };
  }
  if (passed <= 0) {
    return { fill: "fill-destructive/20", stroke: "stroke-destructive", dashed: false };
  }
  return { fill: "fill-info/20", stroke: "stroke-info", dashed: false };
}

export function nodeToneClasses(node: MemoryGraphNode): MemoryNodeTone {
  switch (node.kind) {
    case "fact":
      return node.retired
        ? { fill: "fill-muted/60", stroke: "stroke-muted-foreground/60", dashed: true }
        : factTone(node.fact.type);
    case "problem":
      return problemTone(node.problem.status);
    case "attempt":
      return attemptTone(node);
    case "sirke_loop":
      return { fill: "fill-info/20", stroke: "stroke-info", dashed: false };
    case "sirke_record":
      return sirkeStatusTone(node.sirkeRecord.status);
  }
}

export function edgeToneClass(kind: MemoryGraphEdgeKind): {
  readonly stroke: string;
  readonly dashArray?: string;
} {
  switch (kind) {
    case "contradicts":
      return { stroke: "stroke-destructive/75", dashArray: "5 4" };
    case "supersedes":
      return { stroke: "stroke-warning/80" };
    case "belongs_to":
      return { stroke: "stroke-primary/70" };
    case "relates_to":
      return { stroke: "stroke-foreground/45" };
    case "problem_attempt":
      return { stroke: "stroke-warning/65" };
    case "problem_sirke_loop":
      return { stroke: "stroke-primary/65" };
    case "sirke_loop_record":
    case "sirke_record_parent":
      return { stroke: "stroke-info/65" };
  }
}

import { splitsSurrogatePair } from "@deva/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";

import { TopologyPage, type TopologySearch } from "../components/topology/ThreadGraphView";

const PARAM_MAX = 200;
const paramGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const sliceParam = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  let sliced = value;
  if (value.length > PARAM_MAX) {
    let end = 0;
    for (const { index, segment } of paramGraphemes.segment(value)) {
      if (index + segment.length > PARAM_MAX) break;
      end = index + segment.length;
    }
    if (!value.slice(0, end).trim()) {
      end = splitsSurrogatePair(value, PARAM_MAX) ? PARAM_MAX - 1 : PARAM_MAX;
    }
    sliced = value.slice(0, end);
  }
  return sliced.trim() ? sliced : undefined;
};

export const Route = createFileRoute("/_chat/topology")({
  validateSearch: (raw: Record<string, unknown>): TopologySearch => ({
    env: sliceParam(raw.env),
    project: sliceParam(raw.project),
    group: sliceParam(raw.group),
    focus: sliceParam(raw.focus),
    ...(raw.scope === "all" || raw.scope === "active" ? { scope: raw.scope } : {}),
    ...(raw.subagents === true || raw.subagents === "true" ? { subagents: true } : {}),
    ...(raw.dir === "RADIAL" || raw.dir === "LR" || raw.dir === "TB" ? { dir: raw.dir } : {}),
  }),
  component: TopologyPage,
});

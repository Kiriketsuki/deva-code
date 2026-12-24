import {
  formatCompactDescendantCount,
  type ThreadCoordinationState,
} from "@deva/client-runtime/state/thread-topology";
import { part, plural, type useGT } from "gt-react-native";

/** The count in the label, which a narrow row shows without the words. Empty when it has none. */
export function descendantActivityCount(coordination: ThreadCoordinationState | undefined): string {
  if (coordination?.status === "child_needs_attention") {
    return String(Math.max(1, coordination.attentionChildCount));
  }
  if (coordination?.status === "working" && coordination.totalActiveChildCount > 0) {
    return formatCompactDescendantCount(
      coordination.directActiveCount,
      coordination.nestedActiveCount,
    );
  }
  if (coordination?.status === "waiting_on_children" && coordination.runningChildCount > 0) {
    return formatCompactDescendantCount(
      coordination.directRunningCount,
      coordination.nestedRunningCount,
    );
  }
  return "";
}

export function descendantActivityLabel(
  coordination: ThreadCoordinationState | undefined,
  gt: ReturnType<typeof useGT>,
) {
  if (!coordination) return null;
  const { status, directActiveCount, nestedActiveCount, directRunningCount, nestedRunningCount } =
    coordination;
  if (status === "child_needs_attention") {
    const count = Math.max(1, coordination.attentionChildCount);
    return gt`${plural({ count }, { "=1": "Child needs you", other: part`${{ count }} children need you` })}`;
  }
  if (status === "working" && coordination.totalActiveChildCount > 0) {
    const count = formatCompactDescendantCount(directActiveCount, nestedActiveCount);
    return gt`Working · ${{ count }}`;
  }
  if (status === "waiting_on_children") {
    const count = formatCompactDescendantCount(directRunningCount, nestedRunningCount);
    return coordination.runningChildCount > 0
      ? gt`Waiting · ${{ count }}`
      : gt({ context: "thread status" })`Waiting`;
  }
  return null;
}

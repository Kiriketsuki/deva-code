import { RunId, ThreadId } from "@deva/contracts";
import { assert, it } from "@effect/vitest";
import {
  resolveHierarchyRecipients,
  type HierarchyCandidate,
} from "./hierarchyBroadcastRecipients.ts";

const candidate = (
  id: string,
  parent: string | null,
  patch: Partial<HierarchyCandidate> = {},
): HierarchyCandidate => ({
  id: ThreadId.make(id),
  title: id,
  parentId: parent ? ThreadId.make(parent) : null,
  hierarchyRole: null,
  group: null,
  archivedAt: null,
  deletedAt: null,
  settled: false,
  activeRunId: null,
  humanTurn: false,
  supportsActiveSteering: true,
  ...patch,
});
const input = {
  root: { kind: "thread", threadId: ThreadId.make("root") },
  scope: "all_descendants",
  delivery: "queue_next_turn",
  includeSettled: false,
} as const;

it("walks only downward through settled and archived nodes, excluding cyclic ancestors", () => {
  const rows = [
    candidate("ancestor", "root"),
    candidate("root", "ancestor"),
    candidate("peer", "ancestor"),
    candidate("orch", "root", { settled: true }),
    candidate("archived", "root", { archivedAt: "now" }),
    candidate("active", "orch", { activeRunId: RunId.make("a") }),
    candidate("other", "archived"),
    candidate("deleted", "root", { deletedAt: "now" }),
  ];
  const all = resolveHierarchyRecipients(input, rows);
  assert.deepStrictEqual(
    all.recipients.map((r) => r.title),
    ["active", "other"],
  );
  assert.deepStrictEqual(
    all.skipped.map((r) => r.reason),
    ["settled", "archived", "archived"],
  );
  const direct = resolveHierarchyRecipients(
    { ...input, includeSettled: true, scope: "direct_children" },
    rows,
  );
  assert.deepStrictEqual(
    direct.recipients.map((r) => r.title),
    ["orch"],
  );
  assert.strictEqual(direct.skippedTotal, 2);
  assert.strictEqual(
    resolveHierarchyRecipients(input, rows, { recipientCap: 1 }).skipped.at(-1)?.reason,
    "recipient_cap",
  );
  assert.strictEqual(
    resolveHierarchyRecipients(input, rows, { depthCap: 1 }).skipped.at(-1)?.reason,
    "depth_cap",
  );
});

it("selects group members and nested groups only for all descendants", () => {
  const rows = [
    candidate("a", null, { group: { id: "a", name: "A" } }),
    candidate("b", null, { group: { id: "b", name: "B", parentGroupId: "a" } }),
    candidate("c", "b"),
  ];
  const root = { kind: "group", groupId: "a" } as const;
  assert.strictEqual(resolveHierarchyRecipients({ ...input, root }, rows).recipientCount, 2);
  assert.strictEqual(
    resolveHierarchyRecipients({ ...input, root, scope: "direct_children" }, rows).recipientCount,
    1,
  );
});

import {
  canonicalJsonDigest,
  type ThreadGroup,
  THREAD_HIERARCHY_MAX_DEPTH,
  HierarchyPolicyRevisionConflict,
  HierarchyPolicySetInput,
  renderInheritedPolicyLines,
  threadGroupAncestors,
  threadHierarchyAncestors,
  type HierarchyPolicy,
  type HierarchyPolicyClearInput,
  type HierarchyPolicyTarget,
  type InheritedHierarchyPolicy,
  type ThreadId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  authorizeHierarchy,
  readHierarchyGroups,
  readHierarchy,
  targetId,
  type HierarchyActor,
} from "./hierarchyDirectory.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";

const decodeInput = Schema.decodeEffect(HierarchyPolicySetInput);
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const constitution = yield* ThreadConstitutionService;

  const read = Effect.fn("HierarchyPolicyService.read")(function* (target: HierarchyPolicyTarget) {
    const [row] = yield* sql<
      Omit<HierarchyPolicy, "target">
    >`SELECT text,revision,updated_by AS updatedBy,updated_at AS updatedAt
FROM orchestration_v2_hierarchy_policies WHERE target_kind=${target.kind} AND target_id=${targetId(target)}`;
    // An empty policy preserves the revision across clear and recreate.
    return { policy: row?.text ? { target, ...row } : null, revision: row?.revision ?? 0 };
  });
  const get = Effect.fn("HierarchyPolicyService.get")(function* (target: HierarchyPolicyTarget) {
    return (yield* read(target)).policy;
  });
  const set = Effect.fn("HierarchyPolicyService.set")(function* (
    input: HierarchyPolicySetInput,
    actor: HierarchyActor,
  ) {
    const { target, text, expectedRevision } = yield* decodeInput(input);
    yield* authorizeHierarchy(constitution, target, actor);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const updatedBy = actor.kind === "user" ? "user" : `agent:${actor.threadId}`;
    const revision = expectedRevision + 1;
    const rows = yield* expectedRevision === 0
      ? sql`INSERT INTO orchestration_v2_hierarchy_policies(target_kind,target_id,text,revision,updated_by,updated_at)
VALUES(${target.kind},${targetId(target)},${text},1,${updatedBy},${updatedAt}) ON CONFLICT DO NOTHING RETURNING revision`
      : sql`UPDATE orchestration_v2_hierarchy_policies SET text=${text},revision=${revision},updated_by=${updatedBy},updated_at=${updatedAt}
WHERE target_kind=${target.kind} AND target_id=${targetId(target)} AND revision=${expectedRevision} RETURNING revision`;
    if (rows.length === 0)
      return yield* new HierarchyPolicyRevisionConflict({
        target,
        expectedRevision,
        message: "Policy changed. Read the latest revision before saving.",
      });
    return { target, text, revision, updatedBy, updatedAt } satisfies HierarchyPolicy;
  });
  const clear = Effect.fn("HierarchyPolicyService.clear")(function* (
    { target, expectedRevision }: HierarchyPolicyClearInput,
    actor: HierarchyActor,
  ) {
    yield* authorizeHierarchy(constitution, target, actor);
    const updatedBy = actor.kind === "user" ? "user" : `agent:${actor.threadId}`;
    const rows = yield* sql`
      UPDATE orchestration_v2_hierarchy_policies
      SET text='',revision=revision+1,updated_by=${updatedBy},updated_at=${DateTime.formatIso(yield* DateTime.now)}
      WHERE target_kind=${target.kind} AND target_id=${targetId(target)}
        AND revision=${expectedRevision} AND text<>''
      RETURNING revision`;
    if (rows.length > 0) return true;
    const current = yield* read(target);
    if (current.revision !== expectedRevision || current.policy !== null)
      return yield* new HierarchyPolicyRevisionConflict({
        target,
        expectedRevision,
        message: "Policy changed. Read the latest revision before clearing.",
      });
    return false;
  });

  const inheritedFor = Effect.fn("HierarchyPolicyService.inheritedFor")(function* (
    threadId: ThreadId,
  ) {
    const entries: Array<InheritedHierarchyPolicy["entries"][number]> = [];
    const present =
      yield* sql`SELECT 1 FROM orchestration_v2_hierarchy_policies WHERE text<>'' LIMIT 1`;
    if (present.length) {
      // Only read the current branch. A policy on one thread must not make all turns scan the workspace.
      const parents = new Map<ThreadId, ThreadId | null>();
      const titles = new Map<ThreadId, string>();
      let group: ThreadGroup | null = null;
      let current: ThreadId | null = threadId;
      while (
        current !== null &&
        !parents.has(current) &&
        parents.size <= THREAD_HIERARCHY_MAX_DEPTH
      ) {
        const [row]: Effect.Success<ReturnType<typeof readHierarchy>> = yield* readHierarchy(
          sql,
          current,
        );
        if (!row) break;
        if (current === threadId) group = row.group;
        parents.set(current, row.parentId);
        titles.set(current, row.title);
        current = row.parentId;
      }
      const add = Effect.fnUntraced(function* (source: HierarchyPolicyTarget, sourceTitle: string) {
        const policy = yield* get(source);
        if (policy)
          entries.push({ source, sourceTitle, text: policy.text, revision: policy.revision });
      });
      for (const id of threadHierarchyAncestors(threadId, parents)) {
        yield* add({ kind: "thread", threadId: id }, titles.get(id) ?? id);
      }
      if (group) {
        const groups = yield* readHierarchyGroups(sql);
        for (const groupId of [group.id, ...threadGroupAncestors(group.id, groups)]) {
          yield* add({ kind: "group", groupId }, groups.get(groupId)?.name ?? groupId);
        }
      }
    }
    const { lines, included, truncated } = renderInheritedPolicyLines(entries);
    return {
      threadId,
      entries: included,
      truncated,
      digest: entries.length ? canonicalJsonDigest(lines) : "",
    } satisfies InheritedHierarchyPolicy;
  });

  const forProvider = Effect.fn("HierarchyPolicyService.forProvider")(function* (
    threadId: ThreadId,
  ) {
    const policy = yield* inheritedFor(threadId);
    const [previous] = yield* sql<{ last_digest: string }>`
      SELECT last_digest FROM orchestration_v2_hierarchy_policy_deliveries WHERE thread_id=${threadId}`;
    const changed = (previous?.last_digest ?? "") !== policy.digest;
    const inheritedPolicy = policy.digest ? policy : changed ? ("cleared" as const) : undefined;
    // The provider may refuse a prepared prompt. Defer the digest write until acceptance.
    const accepted = changed
      ? Effect.gen(function* () {
          yield* sql`
        INSERT INTO orchestration_v2_hierarchy_policy_deliveries(thread_id,last_digest,updated_at)
        VALUES(${threadId},${policy.digest},${DateTime.formatIso(yield* DateTime.now)})
        ON CONFLICT(thread_id) DO UPDATE SET last_digest=excluded.last_digest,updated_at=excluded.updated_at
        WHERE last_digest<>excluded.last_digest`;
        })
      : undefined;
    return { inheritedPolicy, accepted };
  });
  return { get, read, set, clear, inheritedFor, forProvider };
});
export class HierarchyPolicyService extends Context.Service<
  HierarchyPolicyService,
  Effect.Success<typeof make>
>()("deva/orchestration-v2/HierarchyPolicyService") {}
export const layer = Layer.effect(HierarchyPolicyService, make);

import {
  canonicalJsonDigest,
  CommandId,
  HierarchyBroadcastConflict,
  type RunId,
  THREAD_HIERARCHY_MAX_DEPTH,
  threadGroupAncestors,
  HierarchyBroadcastSendInput,
  MessageId,
  type HierarchyBroadcastPreviewInput,
  HierarchyBroadcastSendResult,
  type HierarchyBroadcastSkipReason,
  type ThreadId,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as KeyedLock from "@deva/shared/KeyedLock";
import * as SqlClient from "effect/sql/SqlClient";
import {
  authorizeHierarchy,
  checkHierarchyRoot,
  readHierarchyGroups,
  readHierarchy,
  targetId,
  type HierarchyActor,
} from "./hierarchyDirectory.ts";
import { resolveHierarchyRecipients, skipReason } from "./hierarchyBroadcastRecipients.ts";
import { CommandReceiptStoreV2 } from "./CommandReceiptStore.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";

type Outcome = HierarchyBroadcastSendResult["outcomes"][number];
type Stored = {
  threadId: ThreadId;
  outcome: Outcome["outcome"] | "pending";
  reason: NonNullable<Outcome["reason"]> | null;
};
type Delivery = Omit<Outcome, "threadId"> & { runId?: RunId; createdAt?: string };
const skipped = (reason: HierarchyBroadcastSkipReason): Delivery => ({
  outcome: "skipped",
  reason,
});
const recipientCommandId = (broadcastId: string, recipientThreadId: ThreadId) =>
  CommandId.make(
    `server:hierarchy-broadcast:${canonicalJsonDigest({ broadcastId, recipientThreadId })}`,
  );
const encodeSkippedCounts = Schema.encodeSync(
  Schema.fromJsonString(HierarchyBroadcastSendResult.fields.skippedCounts),
);
const decodeInput = Schema.decodeEffect(HierarchyBroadcastSendInput);
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const constitution = yield* ThreadConstitutionService;
  const receipts = yield* CommandReceiptStoreV2;
  const threads = yield* ThreadManagementService;
  const lock = yield* KeyedLock.make<string>();
  const resolve = Effect.fnUntraced(function* (input: HierarchyBroadcastPreviewInput) {
    const groups = input.root.kind === "group" ? yield* readHierarchyGroups(sql) : undefined;
    return resolveHierarchyRecipients(input, yield* readHierarchy(sql), { groupMap: groups });
  });
  const preview = Effect.fn("HierarchyBroadcastService.preview")(function* (
    input: HierarchyBroadcastPreviewInput,
    actor: HierarchyActor,
  ) {
    yield* checkHierarchyRoot(input.root, actor);
    return yield* resolve(input);
  });

  // Freeze the audience before dispatch. A retry resumes only unfinished rows, even after a move.
  const reserve = Effect.fn("HierarchyBroadcastService.reserve")(function* (
    input: HierarchyBroadcastSendInput,
    actor: HierarchyActor,
  ) {
    const { broadcastId, root, scope, delivery, includeSettled, text } = input;
    const digest = canonicalJsonDigest({
      root,
      scope,
      delivery,
      includeSettled,
      text,
      sender: actor,
    });
    const now = DateTime.formatIso(yield* DateTime.now);
    const senderId = actor.kind === "agent" ? actor.threadId : null;
    const inserted = yield* sql`
      INSERT INTO orchestration_v2_hierarchy_broadcasts (
        broadcast_id, sender_kind, sender_thread_id, root_kind, root_id, scope,
        delivery, include_settled, request_digest, created_at
      ) VALUES (
        ${broadcastId}, ${actor.kind}, ${senderId}, ${root.kind}, ${targetId(root)}, ${scope},
        ${delivery}, ${Number(includeSettled)}, ${digest}, ${now}
      ) ON CONFLICT DO NOTHING RETURNING broadcast_id
    `;
    if (!inserted.length) {
      const [stored] = yield* sql<{
        request_digest: string;
      }>`SELECT request_digest FROM orchestration_v2_hierarchy_broadcasts WHERE broadcast_id=${broadcastId}`;
      if (stored?.request_digest !== digest)
        return yield* new HierarchyBroadcastConflict({
          broadcastId,
          message: "This broadcast ID belongs to a different request.",
        });
      return true;
    }
    const { recipients, skipped, skippedCounts } = yield* resolve(input);
    // Store only sampled live skips as rows. Freeze the remaining totals for replay.
    const omitted = { ...skippedCounts };
    for (const row of [...recipients, ...skipped]) {
      const reason = "reason" in row ? row.reason : null;
      if (reason === "archived") continue;
      if (reason) {
        const remaining = (omitted[reason] ?? 0) - 1;
        if (remaining > 0) omitted[reason] = remaining;
        else delete omitted[reason];
      }
      yield* sql`
        INSERT INTO orchestration_v2_hierarchy_broadcast_recipients (
          broadcast_id, recipient_thread_id, outcome, skip_reason, command_id, created_at
        ) VALUES (
          ${broadcastId}, ${row.threadId}, ${reason ? "skipped" : "pending"}, ${reason},
          ${reason ? null : recipientCommandId(broadcastId, row.threadId)}, ${now}
        )
      `;
    }
    yield* sql`UPDATE orchestration_v2_hierarchy_broadcasts SET omitted_skips_json=${encodeSkippedCounts(omitted)} WHERE broadcast_id=${broadcastId}`;
    return false;
  });

  const stillDescendsFrom = Effect.fnUntraced(function* (
    parentId: ThreadId | null,
    sender: ThreadId,
    direct: boolean,
  ) {
    let current = parentId;
    for (let depth = 1; current !== null && depth <= THREAD_HIERARCHY_MAX_DEPTH; depth++) {
      if (current === sender) return true;
      if (direct) return false;
      const [parent]: Effect.Success<ReturnType<typeof readHierarchy>> = yield* readHierarchy(
        sql,
        current,
      );
      current = parent?.parentId ?? null;
    }
    return false;
  });

  const deliver = Effect.fn("HierarchyBroadcastService.deliver")(function* (
    input: HierarchyBroadcastSendInput,
    actor: HierarchyActor,
    threadId: ThreadId,
    groups: () => ReturnType<typeof readHierarchyGroups>,
  ) {
    const { broadcastId } = input;
    const commandId = recipientCommandId(broadcastId, threadId);
    const messageId = MessageId.make(commandId);
    const steer = input.delivery === "steer_active_only";
    const receipt = Option.getOrUndefined(yield* receipts.getByCommandId(commandId));
    if (receipt?.status === "rejected") return skipped("rejected");
    const [row] = yield* readHierarchy(sql, threadId);
    if (!row) return skipped("archived");
    if (!receipt) {
      const reason = skipReason(row, input);
      if (reason) return skipped(reason);
      const direct = input.scope === "direct_children";
      const inScope =
        input.root.kind === "thread"
          ? yield* stillDescendsFrom(row.parentId, input.root.threadId, direct)
          : row.group !== null &&
            (row.group.id === input.root.groupId ||
              (!direct &&
                threadGroupAncestors(row.group.id, yield* groups()).includes(input.root.groupId)));
      if (!inScope) return skipped("moved");
    }
    const result = yield* threads
      .sendToThread({
        threadId,
        projectId: row.projectId,
        messageId,
        commandId,
        mode: steer ? "steer" : "queue",
        ...(steer && row.activeRunId ? { expectedSteerRunId: row.activeRunId } : {}),
        text: input.text,
        attachments: [],
        createdBy: actor.kind,
        creationSource: actor.kind === "agent" ? "mcp" : "server",
        envelope: {
          origin: "inter_thread",
          relation: "parent_broadcast",
          broadcastId,
          ...(actor.kind === "agent" ? { senderThreadId: actor.threadId } : {}),
        },
        ...(actor.kind === "agent" ? { senderThreadId: actor.threadId } : {}),
      })
      .pipe(
        Effect.catchTags({
          ThreadManagementNoSteerableRunError: () => Effect.succeed("idle" as const),
          ThreadManagementThreadArchivedError: () => Effect.succeed("archived" as const),
          ThreadManagementThreadNotFoundError: () => Effect.succeed("archived" as const),
          OrchestratorSteerBlockedByQuestionError: () =>
            Effect.succeed("blocked_by_question" as const),
          OrchestratorCommandPreviouslyRejectedError: () => Effect.succeed("rejected" as const),
          OrchestratorCommandRejectedError: (error) =>
            Effect.succeed(
              error.cause === "Broadcast requires an active steering target."
                ? ("idle" as const)
                : ("rejected" as const),
            ),
        }),
      );
    if (typeof result === "string") return skipped(result);
    return {
      outcome: result.delivery === "restarted" ? ("started" as const) : result.delivery,
      runId: result.run.id,
      createdAt: DateTime.formatIso(result.message.createdAt),
    };
  });

  const send = Effect.fn("HierarchyBroadcastService.send")(
    function* (raw: HierarchyBroadcastSendInput, actor: HierarchyActor) {
      const input = yield* decodeInput(raw);
      yield* authorizeHierarchy(constitution, input.root, actor);
      const { broadcastId } = input;
      const replayed = yield* sql.withTransaction(reserve(input, actor));
      const pending = yield* sql<{ threadId: ThreadId }>`SELECT recipient_thread_id AS threadId
        FROM orchestration_v2_hierarchy_broadcast_recipients WHERE broadcast_id=${broadcastId} AND outcome='pending' ORDER BY rowid`;
      // One send reads the group map once, not once per recipient.
      const groups = yield* Effect.cached(readHierarchyGroups(sql));
      for (const { threadId } of pending) {
        const result: Delivery = yield* deliver(input, actor, threadId, () => groups).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            () =>
              Effect.logWarning("Hierarchy broadcast delivery failed.", {
                broadcastId,
                threadId,
              }).pipe(Effect.as({ outcome: "failed", reason: "delivery_failed" } as const)),
          ),
        );
        yield* sql`
          UPDATE orchestration_v2_hierarchy_broadcast_recipients
          SET outcome = ${result.outcome}, skip_reason = ${result.reason ?? null},
            run_id = ${result.runId ?? null},
            created_at = COALESCE(${result.createdAt ?? null}, created_at)
          WHERE broadcast_id = ${broadcastId} AND recipient_thread_id = ${threadId} AND outcome='pending'
        `;
      }
      const rows =
        yield* sql<Stored>`SELECT recipient_thread_id AS threadId,outcome,skip_reason AS reason
        FROM orchestration_v2_hierarchy_broadcast_recipients WHERE broadcast_id=${broadcastId} ORDER BY rowid`;
      const omitted = yield* sql<{ reason: HierarchyBroadcastSkipReason; count: number }>`
        SELECT key AS reason, value AS count FROM orchestration_v2_hierarchy_broadcasts, json_each(omitted_skips_json)
        WHERE broadcast_id=${broadcastId}`;
      const outcomes: Outcome[] = [];
      const skippedCounts: Record<string, number> = {};
      const counts = { steered: 0, queued: 0, started: 0, skipped: 0, failed: 0 };
      for (const { reason, count } of omitted) {
        skippedCounts[reason] = count;
        counts.skipped += count;
      }
      let sampledSkips = 0;
      for (const { threadId, outcome, reason } of rows) {
        if (outcome === "pending") continue;
        counts[outcome]++;
        if (outcome === "skipped" && reason)
          skippedCounts[reason] = (skippedCounts[reason] ?? 0) + 1;
        if (outcome === "skipped" && ++sampledSkips > 50) continue;
        outcomes.push({ threadId, outcome, ...(reason ? { reason } : {}) });
      }
      return {
        broadcastId,
        replayed,
        outcomes,
        counts,
        skippedTotal: counts.skipped,
        skippedCounts,
      } satisfies HierarchyBroadcastSendResult;
    },
    (effect, raw) => lock.withLock(raw.broadcastId, effect),
  );
  return { preview, send };
});
export class HierarchyBroadcastService extends Context.Service<
  HierarchyBroadcastService,
  Effect.Success<typeof make>
>()("deva/orchestration-v2/HierarchyBroadcastService") {}
export const layer = Layer.effect(HierarchyBroadcastService, make);

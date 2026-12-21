import {
  AwayDigest,
  AwayDigestError,
  type AwayDigestAckInput,
  type AwayDigestAckResult,
  type AwayDigestGetResult,
  type AwayDigestGroup,
  type AwayDigestThread,
  type HumanPresenceSnapshot,
  type ProjectId,
  type ThreadId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as CoordinatorQueueService from "../orchestration-v2/CoordinatorQueueService.ts";
import * as HumanPresenceService from "../orchestration-v2/HumanPresenceService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Settings from "../serverSettings.ts";

export class AwayDigestService extends Context.Service<
  AwayDigestService,
  {
    readonly get: () => Effect.Effect<AwayDigestGetResult, AwayDigestError>;
    readonly ack: (
      input: AwayDigestAckInput,
    ) => Effect.Effect<AwayDigestAckResult, AwayDigestError>;
    readonly subscribe: () => Stream.Stream<AwayDigestGetResult, AwayDigestError>;
  }
>()("deva/notifications/AwayDigestService") {}

const encode = Schema.encodeEffect(Schema.fromJsonString(AwayDigest));
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(AwayDigest));
const limit = 20;
const windowLimit = 20;
type DigestWindow = { start: string; end: string };

function mergeWindows(windows: DigestWindow[]) {
  const merged: DigestWindow[] = [];
  for (const window of windows.sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const last = merged.at(-1);
    if (!last || Date.parse(window.start) > Date.parse(last.end)) {
      merged.push({ ...window });
    } else if (Date.parse(window.end) > Date.parse(last.end)) {
      last.end = window.end;
    }
  }
  if (merged.length <= windowLimit) return merged;
  // Include the oldest gaps so compaction never excludes an unacknowledged item.
  const kept = merged.slice(-windowLimit);
  kept[0]!.start = merged[0]!.start;
  return kept;
}

type Group = {
  -readonly [K in keyof AwayDigestGroup]: AwayDigestGroup[K] extends ReadonlyArray<infer T>
    ? T[]
    : AwayDigestGroup[K];
};
interface State {
  readonly away_started_at: string | null;
  readonly away_watermark_at: string | null;
  readonly last_digest_ack_at: string | null;
  readonly pending_json: string | null;
}
const fail = (cause: unknown) => new AwayDigestError({ cause });
const make = Effect.gen(function* () {
  const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
  const presence = yield* HumanPresenceService.HumanPresence;
  const settings = yield* Settings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const sql = yield* SqlClient.SqlClient;
  const lock = yield* Semaphore.make(1);
  const updates = yield* PubSub.sliding<void>(1);
  const read = Effect.fn("AwayDigestService.read")(function* () {
    const [row] = yield* sql<State>`
      SELECT away_started_at, away_watermark_at, last_digest_ack_at, pending_json
      FROM away_digest_state WHERE scope_key = 'global'
    `;
    if (!row) return;
    if (row.pending_json === null) return { ...row, digest: null };
    const digest = Option.getOrNull(decode(row.pending_json));
    if (digest) return { ...row, digest };
    yield* Effect.logWarning("Discarding an invalid welcome digest");
    yield* sql`UPDATE away_digest_state SET pending_json = NULL WHERE scope_key = 'global'`;
    return { ...row, pending_json: null, digest: null };
  });
  const build = Effect.fn("AwayDigestService.build")(function* (
    previous: AwayDigest | null,
    start: string,
    windowEnd: string,
  ) {
    const prior =
      previous?.windows ??
      (previous ? [{ start: previous.windowStart, end: previous.windowEnd }] : []);
    const windows = mergeWindows([...prior, { start, end: windowEnd }]);
    const ranges = windows.map((w) => ({ start: Date.parse(w.start), end: Date.parse(w.end) }));
    const within = (at: string) => {
      const time = Date.parse(at);
      return ranges.some((range) => time > range.start && time <= range.end);
    };
    const { threads } = yield* projections.getShellSnapshot({ location: "active" });
    const byId = new Map(threads.map((t) => [t.id, t]));
    const names = new Map((yield* projects.listShells()).map((p) => [p.id, p.title]));
    const groups = new Map<string, Group>();
    const fallbackProjects = new Map<ThreadId, ProjectId>();
    function groupFor(threadId: ThreadId) {
      const thread = byId.get(threadId);
      const group = thread?.group;
      const projectId = thread?.projectId ?? fallbackProjects.get(threadId);
      const key = group ? `group:${group.id}` : projectId ? `project:${projectId}` : "ungrouped";
      let result = groups.get(key);
      if (!result) {
        const name = group?.name ?? (projectId ? (names.get(projectId) ?? projectId) : "Ungrouped");
        result = {
          key,
          name,
          needsYou: [],
          decisions: [],
          readyForReview: [],
          blockedOrFailed: [],
        };
        groups.set(key, result);
      }
      return result;
    }
    const needsYou = (yield* queues.listNeedsYou({ status: "open" })).filter((card) =>
      within((card.revision ?? 1) > 1 ? card.updatedAt : card.createdAt),
    );
    const decisions = (yield* queues.listDecisions({ status: "active" })).filter(
      (d) => d.actor === "agent" && within(d.createdAt),
    );
    const review = new Map<ThreadId, AwayDigestThread>();
    const blocked: AwayDigestThread[] = [];
    for (const wait of yield* queues.listWaits({ status: "resolved" })) {
      if (
        wait.kind !== "pr" ||
        !wait.resolvedAt ||
        !within(wait.resolvedAt) ||
        review.has(wait.threadId)
      )
        continue;
      if (wait.projectId) fallbackProjects.set(wait.threadId, wait.projectId);
      review.set(wait.threadId, {
        threadId: wait.threadId,
        title: wait.label,
        updatedAt: wait.resolvedAt,
        reason: "resolved-pr",
        ...(wait.targetUrl ? { url: wait.targetUrl } : {}),
      });
    }
    for (const thread of threads) {
      const threadId = thread.id;
      for (const pr of thread.pullRequests ?? []) {
        if (pr.source === "stack-dismissed" || pr.snapshot?.state !== "open") continue;
        const updatedAt = pr.snapshot.updatedAt ?? pr.linkedAt;
        if (within(updatedAt) && updatedAt > (review.get(threadId)?.updatedAt ?? "")) {
          review.set(threadId, {
            threadId,
            title: pr.snapshot.title,
            url: pr.url,
            reason: "open-pr",
            updatedAt,
          });
        }
      }
      if (
        !thread.hierarchyParentThreadId &&
        !thread.lineage.parentThreadId &&
        !thread.delegatedFrom
      )
        continue;
      const updatedAt = DateTime.formatIso(thread.updatedAt);
      if (
        within(updatedAt) &&
        (thread.status === "failed" ||
          thread.status === "waiting" ||
          thread.blockedOnThreadWait ||
          thread.handoffBlocked)
      ) {
        blocked.push({
          threadId,
          title: thread.title,
          updatedAt,
          reason: thread.status === "failed" ? "failed" : "blocked",
        });
      }
    }
    for (const item of [...needsYou.slice(0, limit), ...decisions.slice(0, limit)])
      if (item.projectId) fallbackProjects.set(item.threadId, item.projectId);
    for (const card of needsYou.slice(0, limit)) groupFor(card.threadId).needsYou.push(card);
    for (const decision of decisions.slice(0, limit))
      groupFor(decision.threadId).decisions.push(decision);
    const newest = (a: AwayDigestThread, b: AwayDigestThread) =>
      b.updatedAt.localeCompare(a.updatedAt);
    for (const item of [...review.values()].sort(newest).slice(0, limit))
      groupFor(item.threadId).readyForReview.push(item);
    for (const item of blocked.sort(newest).slice(0, limit))
      groupFor(item.threadId).blockedOrFailed.push(item);
    if (!groups.size) return null;
    return yield* encode({
      digestId: windowEnd,
      windowStart: previous && previous.windowStart < start ? previous.windowStart : start,
      windows,
      windowEnd,
      groups: [...groups.values()],
      truncated: {
        needsYou: Math.max(0, needsYou.length - limit),
        decisions: Math.max(0, decisions.length - limit),
        readyForReview: Math.max(0, review.size - limit),
        blockedOrFailed: Math.max(0, blocked.length - limit),
      },
    });
  });
  const observe = Effect.fn("AwayDigestService.observe")(
    function* (snapshot: HumanPresenceSnapshot) {
      const state = yield* read();
      const at = snapshot.statusChangedAt;
      if (snapshot.status === "away") {
        // A manual pin gets a new statusChangedAt on restart. Preserve the first observation.
        if (!state?.away_started_at) {
          yield* sql`
            INSERT INTO away_digest_state(scope_key, away_started_at, away_watermark_at, updated_at)
            VALUES ('global', ${at}, ${snapshot.lastHumanInteractionAt ?? at}, ${at})
            ON CONFLICT(scope_key) DO UPDATE SET
              away_started_at = excluded.away_started_at,
              away_watermark_at = excluded.away_watermark_at,
              updated_at = excluded.updated_at
          `;
        }
        return;
      }
      if (!state?.away_started_at) return;
      const threshold = (yield* settings.getSettings).welcomeDigestMinAwayMinutes * 60000;
      const watermark = state.away_watermark_at ?? state.away_started_at;
      const start =
        state.last_digest_ack_at && state.last_digest_ack_at > watermark
          ? state.last_digest_ack_at
          : watermark;
      let pending = state.pending_json;
      if (Date.parse(at) - Date.parse(state.away_started_at) >= threshold) {
        pending = yield* build(state.digest, start, at);
      }
      yield* sql`
        UPDATE away_digest_state SET away_started_at = NULL, away_watermark_at = NULL,
          pending_json = ${pending}, updated_at = ${at}
        WHERE scope_key = 'global'
      `;
      yield* PubSub.publish(updates, undefined);
    },
    lock.withPermit,
    Effect.mapError(fail),
  );
  const get = Effect.fn("AwayDigestService.get")(
    function* () {
      return { digest: (yield* read())?.digest ?? null };
    },
    lock.withPermit,
    Effect.mapError(fail),
  );
  const ack = Effect.fn("AwayDigestService.ack")(
    function* (input: AwayDigestAckInput) {
      const digest = (yield* read())?.digest;
      if (digest?.digestId === input.digestId) {
        yield* sql`
            UPDATE away_digest_state SET last_digest_ack_at = ${digest.windowEnd},
              pending_json = NULL, updated_at = ${DateTime.formatIso(yield* DateTime.now)}
            WHERE scope_key = 'global'
          `;
        yield* PubSub.publish(updates, undefined);
      }
      return {};
    },
    lock.withPermit,
    Effect.mapError(fail),
  );
  const changes = yield* presence.subscribeChanges;
  const observeSafely = (snapshot: HumanPresenceSnapshot) =>
    observe(snapshot).pipe(
      Effect.catch((cause) => Effect.logWarning("Welcome digest update failed", { cause })),
    );
  yield* observeSafely(yield* presence.getSnapshot);
  yield* changes.pipe(Stream.runForEach(observeSafely), Effect.forkScoped);
  return AwayDigestService.of({
    get,
    ack,
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(updates);
          return Stream.concat(
            Stream.fromEffect(get()),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => get())),
          );
        }),
      ),
  });
});
export const layer = Layer.effect(AwayDigestService, make);

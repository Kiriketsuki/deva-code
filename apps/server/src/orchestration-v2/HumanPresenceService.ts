import {
  DEFAULT_HUMAN_PRESENCE_AUTO_AWAY_MINUTES,
  DEFAULT_HUMAN_PRESENCE_MODE,
  IsoDateTime,
  type HumanPresenceAutoAwayMinutes,
  type HumanPresenceMode,
  type HumanPresenceSnapshot,
  type HumanPresenceStatus,
  type ServerSetHumanPresenceInput,
  type ServerSettingsError,
  type ThreadHumanPresenceSnapshot,
  type ThreadId,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

const GLOBAL_SCOPE_KEY = "global";
const THREAD_SCOPE_PREFIX = "thread:";
const DEFAULT_WATERMARK_FLUSH_INTERVAL_MS = 5_000;

interface HumanPresenceConfigValue {
  readonly watermarkFlushIntervalMs: number;
}

const HumanPresenceConfig = Context.Reference<HumanPresenceConfigValue>(
  "deva/orchestration-v2/HumanPresenceConfig",
  {
    defaultValue: () => ({
      watermarkFlushIntervalMs: DEFAULT_WATERMARK_FLUSH_INTERVAL_MS,
    }),
  },
);

export class HumanPresenceError extends Schema.TaggedError<HumanPresenceError>()(
  "HumanPresenceError",
  {
    operation: Schema.Literals(["load-watermarks", "flush-watermarks", "sync-settings"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Human presence ${this.operation} failed.`;
  }
}

export class HumanPresence extends Context.Service<
  HumanPresence,
  {
    readonly getSnapshot: Effect.Effect<HumanPresenceSnapshot>;
    readonly getThreadPresence: (threadId: ThreadId) => Effect.Effect<ThreadHumanPresenceSnapshot>;
    readonly recordHumanInteraction: (input?: {
      readonly threadId?: ThreadId | undefined;
      readonly at?: DateTime.Utc | undefined;
    }) => Effect.Effect<HumanPresenceSnapshot>;
    readonly setPresence: (
      input: ServerSetHumanPresenceInput,
    ) => Effect.Effect<HumanPresenceSnapshot, ServerSettingsError | HumanPresenceError>;
    readonly changes: Stream.Stream<HumanPresenceSnapshot>;
    readonly subscribeChanges: Effect.Effect<
      Stream.Stream<HumanPresenceSnapshot>,
      never,
      Scope.Scope
    >;
    readonly start: () => Effect.Effect<void, HumanPresenceError, Scope.Scope>;
    readonly drain: Effect.Effect<void, HumanPresenceError>;
  }
>()("deva/orchestration-v2/HumanPresenceService/HumanPresence") {}

interface PresenceRow {
  readonly scope_key: string;
  readonly last_human_interaction_at: string;
}

interface PendingWatermarkWrite {
  readonly lastHumanInteractionAt: string;
  readonly updatedAt: string;
}

const isoFromMillis = (ms: number): IsoDateTime =>
  IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));

const parseIsoMillis = (value: string): number | null => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const computeStatus = (
  mode: HumanPresenceMode,
  autoAwayMinutes: HumanPresenceAutoAwayMinutes,
  lastGlobalMs: number | null,
  nowMs: number,
): HumanPresenceStatus => {
  if (mode === "present") return "present";
  if (mode === "away") return "away";
  if (lastGlobalMs === null) return "away";
  return nowMs - lastGlobalMs < autoAwayMinutes * 60_000 ? "present" : "away";
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const serverSettingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const config = yield* HumanPresenceConfig;
  const changesPubSub = yield* PubSub.unbounded<HumanPresenceSnapshot>();
  const stateLock = Semaphore.makeUnsafe(1);
  const flushLock = Semaphore.makeUnsafe(1);

  let mode: HumanPresenceMode = DEFAULT_HUMAN_PRESENCE_MODE;
  let autoAwayMinutes: HumanPresenceAutoAwayMinutes = DEFAULT_HUMAN_PRESENCE_AUTO_AWAY_MINUTES;
  let lastGlobalMs: number | null = null;
  const threadWatermarks = new Map<string, number>();
  const initialNowMs = yield* Clock.currentTimeMillis;
  let status: HumanPresenceStatus = computeStatus(
    mode,
    autoAwayMinutes,
    lastGlobalMs,
    initialNowMs,
  );
  let statusChangedAtMs: number = initialNowMs;

  let serviceScope: Scope.Scope | null = null;
  let timerGeneration = 0;
  let timerFiber: Fiber.Fiber<void, never> | null = null;
  let flushFiber: Fiber.Fiber<void, never> | null = null;
  const pendingWrites = new Map<string, PendingWatermarkWrite>();

  const buildSnapshot = (): HumanPresenceSnapshot => ({
    status,
    mode,
    autoAwayMinutes,
    lastHumanInteractionAt: lastGlobalMs === null ? null : isoFromMillis(lastGlobalMs),
    statusChangedAt: isoFromMillis(statusChangedAtMs),
  });

  // Runs inside service operations whose outer span already covers this transition.
  const publishIfDiscreteChange = Effect.fnUntraced(function* (
    prevStatus: HumanPresenceStatus,
    prevMode: HumanPresenceMode,
    prevAutoAwayMinutes: HumanPresenceAutoAwayMinutes,
  ) {
    if (status === prevStatus && mode === prevMode && autoAwayMinutes === prevAutoAwayMinutes) {
      return;
    }
    yield* PubSub.publish(changesPubSub, buildSnapshot());
  });

  // Must be called under stateLock so timer generation, fiber interruption, and re-arming serialize.
  const armAutoAwayTimerUnlocked: (nowMs: number) => Effect.Effect<void> = Effect.fnUntraced(
    function* (nowMs: number): Effect.fn.Return<void> {
      timerGeneration += 1;
      const generation = timerGeneration;
      const previous = timerFiber;
      timerFiber = null;
      if (previous !== null) {
        yield* Fiber.interrupt(previous);
      }
      if (
        generation !== timerGeneration ||
        serviceScope === null ||
        mode !== "auto" ||
        status !== "present" ||
        lastGlobalMs === null
      ) {
        return;
      }
      const deadlineMs = lastGlobalMs + autoAwayMinutes * 60_000;
      const remainingMs = Math.max(0, deadlineMs - nowMs);
      const fiber = yield* Effect.sleep(Duration.millis(remainingMs)).pipe(
        Effect.andThen(
          stateLock.withPermit(
            Effect.gen(function* (): Effect.fn.Return<void> {
              if (generation !== timerGeneration) return;
              // Clear timerFiber before re-arming so an early wake never self-interrupts.
              timerFiber = null;
              const wakeNowMs = yield* Clock.currentTimeMillis;
              const prevStatus = status;
              const prevMode = mode;
              const prevAutoAwayMinutes = autoAwayMinutes;
              const nextStatus = computeStatus(mode, autoAwayMinutes, lastGlobalMs, wakeNowMs);
              if (nextStatus !== status) {
                status = nextStatus;
                statusChangedAtMs = wakeNowMs;
                yield* publishIfDiscreteChange(prevStatus, prevMode, prevAutoAwayMinutes);
              } else if (nextStatus === "present") {
                yield* armAutoAwayTimerUnlocked(wakeNowMs);
              }
            }),
          ),
        ),
        Effect.forkIn(serviceScope, { startImmediately: true }),
      );
      if (generation === timerGeneration) {
        timerFiber = fiber;
      } else {
        yield* Fiber.interrupt(fiber);
      }
    },
  );

  // Recomputes status against current clock before returning snapshots or mutating state (under stateLock).
  const reconcileStatusUnlocked = Effect.fnUntraced(function* (nowMs: number, rearmTimer: boolean) {
    const prevStatus = status;
    const prevMode = mode;
    const prevAutoAwayMinutes = autoAwayMinutes;
    const nextStatus = computeStatus(mode, autoAwayMinutes, lastGlobalMs, nowMs);
    if (nextStatus !== status) {
      status = nextStatus;
      statusChangedAtMs = nowMs;
    }
    if (rearmTimer) {
      yield* armAutoAwayTimerUnlocked(nowMs);
    }
    yield* publishIfDiscreteChange(prevStatus, prevMode, prevAutoAwayMinutes);
  });

  const flushPendingWrites = Effect.fn("HumanPresence.flushPendingWrites")(function* () {
    return yield* flushLock.withPermit(
      Effect.gen(function* () {
        if (pendingWrites.size === 0) return;
        const batch = Array.from(pendingWrites.entries());
        pendingWrites.clear();
        yield* sql
          .withTransaction(
            Effect.forEach(
              batch,
              ([scopeKey, entry]) => sql`
                INSERT INTO orchestration_v2_human_presence (
                  scope_key,
                  last_human_interaction_at,
                  updated_at
                )
                VALUES (
                  ${scopeKey},
                  ${entry.lastHumanInteractionAt},
                  ${entry.updatedAt}
                )
                ON CONFLICT(scope_key) DO UPDATE SET
                  last_human_interaction_at = CASE
                    WHEN excluded.last_human_interaction_at > orchestration_v2_human_presence.last_human_interaction_at
                    THEN excluded.last_human_interaction_at
                    ELSE orchestration_v2_human_presence.last_human_interaction_at
                  END,
                  updated_at = excluded.updated_at
              `,
              { discard: true },
            ),
          )
          .pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                // Put entries back if SQLite failed so a later flush/drain can retry them.
                for (const [scopeKey, entry] of batch) {
                  if (!pendingWrites.has(scopeKey)) {
                    pendingWrites.set(scopeKey, entry);
                  }
                }
              }),
            ),
            Effect.mapError(
              (cause) =>
                new HumanPresenceError({
                  operation: "flush-watermarks",
                  cause,
                }),
            ),
          );
      }),
    );
  });

  // Schedules one coalesced SQLite flush fiber per quiet window.
  const scheduleFlush = Effect.fnUntraced(function* () {
    if (serviceScope === null || flushFiber !== null || pendingWrites.size === 0) return;
    const fiber = yield* Effect.sleep(Duration.millis(config.watermarkFlushIntervalMs)).pipe(
      Effect.andThen(
        Effect.sync(() => {
          flushFiber = null;
        }),
      ),
      Effect.andThen(
        flushPendingWrites().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to flush human presence watermarks", { cause }),
          ),
        ),
      ),
      Effect.forkIn(serviceScope, { startImmediately: true }),
    );
    flushFiber = fiber;
  });

  const applySettingsUnlocked = Effect.fnUntraced(function* (next: {
    readonly humanPresenceMode: HumanPresenceMode;
    readonly humanPresenceAutoAwayMinutes: HumanPresenceAutoAwayMinutes;
  }) {
    const nowMs = yield* Clock.currentTimeMillis;
    const prevStatus = status;
    const prevMode = mode;
    const prevAutoAwayMinutes = autoAwayMinutes;
    mode = next.humanPresenceMode;
    autoAwayMinutes = next.humanPresenceAutoAwayMinutes;
    const nextStatus = computeStatus(mode, autoAwayMinutes, lastGlobalMs, nowMs);
    if (nextStatus !== status) {
      status = nextStatus;
      statusChangedAtMs = nowMs;
    }
    yield* armAutoAwayTimerUnlocked(nowMs);
    yield* publishIfDiscreteChange(prevStatus, prevMode, prevAutoAwayMinutes);
  });

  const applySettings = (next: {
    readonly humanPresenceMode: HumanPresenceMode;
    readonly humanPresenceAutoAwayMinutes: HumanPresenceAutoAwayMinutes;
  }) => stateLock.withPermit(applySettingsUnlocked(next));

  const getSnapshotUnlocked = Effect.fnUntraced(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* reconcileStatusUnlocked(nowMs, false);
    return buildSnapshot();
  });

  const getSnapshot: HumanPresence["Service"]["getSnapshot"] = stateLock
    .withPermit(getSnapshotUnlocked())
    .pipe(Effect.withSpan("HumanPresence.getSnapshot"));

  const getThreadPresence: HumanPresence["Service"]["getThreadPresence"] = Effect.fn(
    "HumanPresence.getThreadPresence",
  )(function* (threadId) {
    return yield* stateLock.withPermit(
      Effect.gen(function* () {
        const snapshot = yield* getSnapshotUnlocked();
        const threadMs = threadWatermarks.get(threadId) ?? null;
        return {
          ...snapshot,
          threadId,
          lastThreadHumanInteractionAt: threadMs === null ? null : isoFromMillis(threadMs),
        };
      }),
    );
  });

  const recordHumanInteraction: HumanPresence["Service"]["recordHumanInteraction"] = Effect.fn(
    "HumanPresence.recordHumanInteraction",
  )(function* (input) {
    return yield* stateLock.withPermit(
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const atMs = input?.at !== undefined ? DateTime.toEpochMillis(input.at) : nowMs;
        const atIso = isoFromMillis(atMs);
        const updatedIso = isoFromMillis(nowMs);

        if (lastGlobalMs === null || atMs > lastGlobalMs) {
          lastGlobalMs = atMs;
          pendingWrites.set(GLOBAL_SCOPE_KEY, {
            lastHumanInteractionAt: atIso,
            updatedAt: updatedIso,
          });
        }
        if (input?.threadId !== undefined) {
          const prevThreadMs = threadWatermarks.get(input.threadId);
          if (prevThreadMs === undefined || atMs > prevThreadMs) {
            threadWatermarks.set(input.threadId, atMs);
            pendingWrites.set(`${THREAD_SCOPE_PREFIX}${input.threadId}`, {
              lastHumanInteractionAt: atIso,
              updatedAt: updatedIso,
            });
          }
        }

        yield* reconcileStatusUnlocked(nowMs, true);
        yield* scheduleFlush();
        return buildSnapshot();
      }),
    );
  });

  const setPresence: HumanPresence["Service"]["setPresence"] = Effect.fn(
    "HumanPresence.setPresence",
  )(function* (input) {
    if (Option.isSome(serverSettingsOption)) {
      const updated = yield* serverSettingsOption.value.updateSettings({
        ...(input.mode !== undefined ? { humanPresenceMode: input.mode } : {}),
        ...(input.autoAwayMinutes !== undefined
          ? { humanPresenceAutoAwayMinutes: input.autoAwayMinutes }
          : {}),
      });
      return yield* stateLock.withPermit(
        Effect.gen(function* () {
          yield* applySettingsUnlocked(updated);
          return buildSnapshot();
        }),
      );
    }

    return yield* stateLock.withPermit(
      Effect.gen(function* () {
        yield* applySettingsUnlocked({
          humanPresenceMode: input.mode ?? mode,
          humanPresenceAutoAwayMinutes: input.autoAwayMinutes ?? autoAwayMinutes,
        });
        return buildSnapshot();
      }),
    );
  });

  const drain: HumanPresence["Service"]["drain"] = Effect.gen(function* () {
    const pendingFlush = flushFiber;
    flushFiber = null;
    if (pendingFlush !== null) {
      yield* Fiber.interrupt(pendingFlush);
    }
    yield* flushPendingWrites();
  }).pipe(Effect.withSpan("HumanPresence.drain"));

  const start: HumanPresence["Service"]["start"] = Effect.fn("HumanPresence.start")(function* () {
    const scope = yield* Scope.Scope;
    serviceScope = scope;

    const rows = yield* sql<PresenceRow>`
      SELECT scope_key, last_human_interaction_at
      FROM orchestration_v2_human_presence
    `.pipe(
      Effect.mapError(
        (cause) =>
          new HumanPresenceError({
            operation: "load-watermarks",
            cause,
          }),
      ),
    );

    for (const row of rows) {
      const parsed = parseIsoMillis(row.last_human_interaction_at);
      if (parsed === null) continue;
      if (row.scope_key === GLOBAL_SCOPE_KEY) {
        if (lastGlobalMs === null || parsed > lastGlobalMs) {
          lastGlobalMs = parsed;
        }
      } else if (row.scope_key.startsWith(THREAD_SCOPE_PREFIX)) {
        const threadId = row.scope_key.slice(THREAD_SCOPE_PREFIX.length);
        const existing = threadWatermarks.get(threadId);
        if (existing === undefined || parsed > existing) {
          threadWatermarks.set(threadId, parsed);
        }
      }
    }

    if (Option.isSome(serverSettingsOption)) {
      const settings = yield* serverSettingsOption.value.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new HumanPresenceError({
              operation: "sync-settings",
              cause,
            }),
        ),
      );
      mode = settings.humanPresenceMode;
      autoAwayMinutes = settings.humanPresenceAutoAwayMinutes;

      yield* forkParked(
        Stream.runForEach(serverSettingsOption.value.streamChanges, (updated) =>
          applySettings(updated),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Human presence settings stream stopped", { cause }),
          ),
        ),
      );
    }

    yield* stateLock.withPermit(
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const restoredStatus = computeStatus(mode, autoAwayMinutes, lastGlobalMs, nowMs);
        status = restoredStatus;
        if (restoredStatus === "present" && lastGlobalMs !== null) {
          statusChangedAtMs = lastGlobalMs;
        } else if (restoredStatus === "away" && mode === "auto" && lastGlobalMs !== null) {
          statusChangedAtMs = Math.min(nowMs, lastGlobalMs + autoAwayMinutes * 60_000);
        } else {
          statusChangedAtMs = nowMs;
        }

        yield* armAutoAwayTimerUnlocked(nowMs);
        yield* scheduleFlush();
      }),
    );

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* stateLock.withPermit(
          Effect.gen(function* () {
            timerGeneration += 1;
            const activeTimer = timerFiber;
            timerFiber = null;
            serviceScope = null;
            if (activeTimer !== null) {
              yield* Fiber.interrupt(activeTimer);
            }
          }),
        );
        yield* drain.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to flush human presence watermarks on shutdown", { cause }),
          ),
        );
      }),
    );
  });

  return HumanPresence.of({
    getSnapshot,
    getThreadPresence,
    recordHumanInteraction,
    setPresence,
    changes: Stream.fromPubSub(changesPubSub),
    subscribeChanges: PubSub.subscribe(changesPubSub).pipe(Effect.map(Stream.fromSubscription)),
    start,
    drain,
  });
});

export const layer = Layer.effect(HumanPresence, make);

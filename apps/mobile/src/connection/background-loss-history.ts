import { EnvironmentId as EnvironmentIdSchema, type EnvironmentId } from "@deva/contracts";
import * as Schema from "effect/Schema";
import type { BackgroundServerSnapshot } from "./background-reconnect";

export const MIN_BACKGROUND_LOSS_MS = 60_000;
export const MAX_BACKGROUND_LOSS_ENTRIES = 20;
export const MAX_BACKGROUND_LOSS_AGE_MS = 14 * 24 * 60 * 60 * 1_000;
const MAX_EPOCH_MS = 8_640_000_000_000_000;

const EpochMs = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(MAX_EPOCH_MS),
);

const RetryCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ServerLossHistoryEntrySchema = Schema.Struct({
  kind: Schema.Literal("server-loss"),
  environmentId: EnvironmentIdSchema,
  serverLabel: Schema.NonEmptyString,
  startedAt: EpochMs,
  endedAt: Schema.NullOr(EpochMs),
  alarmRetries: Schema.optional(RetryCount),
}).check(Schema.makeFilter((e) => e.endedAt === null || e.endedAt >= e.startedAt));

export const BackgroundAppStopCauseSchema = Schema.Literals([
  "system",
  "background",
  "user",
  "crash",
  "anr",
  "update",
  "unknown",
  "not-started",
]);
export type BackgroundAppStopCause = typeof BackgroundAppStopCauseSchema.Type;

export const AppStoppedHistoryEntrySchema = Schema.Struct({
  kind: Schema.Literal("app-stopped"),
  startedAt: EpochMs,
  endedAt: EpochMs,
  cause: BackgroundAppStopCauseSchema,
  mayBeBattery: Schema.Boolean,
}).check(Schema.makeFilter((e) => e.endedAt >= e.startedAt));

export type ServerLossHistoryEntry = typeof ServerLossHistoryEntrySchema.Type;
export type AppStoppedHistoryEntry = typeof AppStoppedHistoryEntrySchema.Type;
export type BackgroundLossEntry = ServerLossHistoryEntry | AppStoppedHistoryEntry;
export type AndroidBackgroundStop = Omit<AppStoppedHistoryEntry, "kind">;
export interface AndroidBatterySettingsState {
  readonly ignoringBatteryOptimizations: boolean;
  readonly backgroundRestricted: boolean;
  readonly isXiaomi: boolean;
}

const isBackgroundLossHistory = Schema.is(
  Schema.Array(Schema.Union([ServerLossHistoryEntrySchema, AppStoppedHistoryEntrySchema])),
);

export interface ReconcileLossHistoryInput {
  readonly alertsActive: boolean;
  readonly alertsTurnedOff: boolean;
  readonly catalogReady: boolean;
  readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
  readonly nowMs: number;
  readonly stop?: AndroidBackgroundStop | null;
  readonly ignoredDisconnectedSince?: ReadonlyMap<EnvironmentId, number>;
  readonly alarmRetriesById?: ReadonlyMap<EnvironmentId, number>;
}

export const decodeBackgroundLossHistory = (raw: unknown): ReadonlyArray<BackgroundLossEntry> =>
  isBackgroundLossHistory(raw) ? raw : [];

const compareNewestFirst = (a: BackgroundLossEntry, b: BackgroundLossEntry) =>
  b.startedAt - a.startedAt ||
  (b.endedAt ?? Number.POSITIVE_INFINITY) - (a.endedAt ?? Number.POSITIVE_INFINITY);

const sameEntry = (a: BackgroundLossEntry, b: BackgroundLossEntry) =>
  a.kind === b.kind &&
  a.startedAt === b.startedAt &&
  a.endedAt === b.endedAt &&
  (a.kind === "server-loss" && b.kind === "server-loss"
    ? a.environmentId === b.environmentId &&
      a.serverLabel === b.serverLabel &&
      a.alarmRetries === b.alarmRetries
    : a.kind === "app-stopped" &&
      b.kind === "app-stopped" &&
      a.cause === b.cause &&
      a.mayBeBattery === b.mayBeBattery);

export const visibleBackgroundLossHistory = (
  entries: ReadonlyArray<BackgroundLossEntry>,
  nowMs: number,
): ReadonlyArray<BackgroundLossEntry> =>
  entries
    .filter(
      (e) =>
        (e.endedAt ?? e.startedAt) >= nowMs - MAX_BACKGROUND_LOSS_AGE_MS &&
        (e.kind === "app-stopped" || (e.endedAt ?? nowMs) - e.startedAt >= MIN_BACKGROUND_LOSS_MS),
    )
    .sort(compareNewestFirst)
    .slice(0, MAX_BACKGROUND_LOSS_ENTRIES);

export function shouldShowBatteryHint(
  entries: ReadonlyArray<BackgroundLossEntry>,
  battery: AndroidBatterySettingsState | null,
): boolean {
  const latestStop = entries.find(
    (e): e is AppStoppedHistoryEntry => e.kind === "app-stopped" && e.cause !== "not-started",
  );
  return Boolean(
    battery &&
    latestStop?.mayBeBattery &&
    (!battery.ignoringBatteryOptimizations || battery.backgroundRestricted),
  );
}

export function reconcileBackgroundLossHistory(
  entries: ReadonlyArray<BackgroundLossEntry>,
  input: ReconcileLossHistoryInput,
): ReadonlyArray<BackgroundLossEntry> {
  if (!input.catalogReady && !input.stop) return entries;
  const savedIds = input.catalogReady ? new Set(input.servers.map((s) => s.environmentId)) : null;
  const minAt = input.nowMs - MAX_BACKGROUND_LOSS_AGE_MS;
  const openById = new Map<EnvironmentId, ServerLossHistoryEntry>();
  const kept: BackgroundLossEntry[] = [];

  for (const entry of entries) {
    if ((entry.endedAt ?? entry.startedAt) < minAt) continue;
    if (entry.kind === "app-stopped") kept.push(entry);
    else if (!savedIds || savedIds.has(entry.environmentId)) {
      if (entry.endedAt !== null) kept.push(entry);
      else if (!input.alertsTurnedOff && !openById.has(entry.environmentId)) {
        openById.set(entry.environmentId, entry);
      }
    }
  }

  const { stop } = input;
  if (
    stop &&
    Number.isFinite(stop.startedAt) &&
    Number.isFinite(stop.endedAt) &&
    stop.startedAt >= 0 &&
    stop.startedAt <= MAX_EPOCH_MS &&
    stop.endedAt <= MAX_EPOCH_MS &&
    !kept.some(
      (e) => e.kind === "app-stopped" && e.startedAt === stop.startedAt && e.cause === stop.cause,
    )
  ) {
    const endedAt = Math.max(stop.startedAt, stop.endedAt);
    if (endedAt >= minAt) kept.push({ kind: "app-stopped", ...stop, endedAt });
  }

  if (input.catalogReady) {
    for (const s of input.servers) {
      const open = openById.get(s.environmentId);
      const label = s.label || s.environmentId;
      if (!s.enabled || !s.supported) {
        openById.delete(s.environmentId);
      } else if (s.state.phase === "connected" && s.state.connectedSince != null) {
        if (open) {
          openById.delete(s.environmentId);
          const endedAt = Math.max(open.startedAt, s.state.connectedSince);
          if (endedAt - open.startedAt >= MIN_BACKGROUND_LOSS_MS) {
            const alarmRetries = input.alarmRetriesById?.get(s.environmentId);
            kept.push({
              ...open,
              serverLabel: label,
              endedAt,
              ...(alarmRetries === undefined ? {} : { alarmRetries }),
            });
          }
        }
      } else if (
        input.alertsActive &&
        s.state.disconnectedSince != null &&
        s.state.disconnectedSince >= minAt &&
        s.state.disconnectedSince <= MAX_EPOCH_MS &&
        !open &&
        input.ignoredDisconnectedSince?.get(s.environmentId) !== s.state.disconnectedSince
      ) {
        openById.set(s.environmentId, {
          kind: "server-loss",
          environmentId: s.environmentId,
          serverLabel: label,
          startedAt: s.state.disconnectedSince,
          endedAt: null,
        });
      }
    }
  }

  // Android can keep the process alive after a swipe. Its sockets then report the same gap,
  // sometimes before the stop reaches us and sometimes again after we acknowledge it.
  const swipes = kept.filter(
    (entry): entry is AppStoppedHistoryEntry =>
      entry.kind === "app-stopped" && entry.cause === "user",
  );
  const afterSwipe = (entry: ServerLossHistoryEntry): ServerLossHistoryEntry | null => {
    const swipe = swipes.find(
      (gap) => entry.startedAt >= gap.startedAt && entry.startedAt < gap.endedAt,
    );
    if (!swipe) return entry;
    // A server can stay offline after the app returns. Count only that part of its loss.
    if (entry.endedAt !== null && entry.endedAt - swipe.endedAt < MIN_BACKGROUND_LOSS_MS)
      return null;
    return { ...entry, startedAt: swipe.endedAt };
  };

  const open = [...openById.values()].map(afterSwipe).filter((e) => e !== null);
  const provisional = open.filter((e) => input.nowMs - e.startedAt < MIN_BACKGROUND_LOSS_MS);
  const qualifying = [
    ...kept.map((e) => (e.kind === "server-loss" ? afterSwipe(e) : e)).filter((e) => e !== null),
    ...open.filter((e) => input.nowMs - e.startedAt >= MIN_BACKGROUND_LOSS_MS),
  ]
    .sort(compareNewestFirst)
    .slice(0, MAX_BACKGROUND_LOSS_ENTRIES);
  const next = [...provisional, ...qualifying].sort(compareNewestFirst);
  return next.length === entries.length && next.every((e, i) => sameEntry(e, entries[i]!))
    ? entries
    : next;
}

export function createBackgroundLossTracker() {
  const ignored = new Map<EnvironmentId, number>();
  const retries = new Map<EnvironmentId, { readonly startedAt: number; count: number }>();
  return {
    recordAlarmRetry(environmentIds: ReadonlyArray<EnvironmentId>) {
      for (const id of environmentIds) {
        const entry = retries.get(id);
        if (entry !== undefined) entry.count += 1;
      }
    },
    reconcile(
      entries: ReadonlyArray<BackgroundLossEntry>,
      input: Omit<ReconcileLossHistoryInput, "ignoredDisconnectedSince" | "alarmRetriesById">,
    ) {
      const hadOpen = new Map<EnvironmentId, number>();
      for (const e of entries)
        if (e.kind === "server-loss" && e.endedAt === null)
          hadOpen.set(e.environmentId, e.startedAt);
      if (input.catalogReady) {
        const savedIds = new Set(input.servers.map((s) => s.environmentId));
        for (const s of input.servers) {
          const lostAt = s.state.disconnectedSince;
          if (!input.alertsActive && lostAt != null) ignored.set(s.environmentId, lostAt);
          else if (lostAt == null || ignored.get(s.environmentId) !== lostAt)
            ignored.delete(s.environmentId);
        }
        for (const id of ignored.keys()) if (!savedIds.has(id)) ignored.delete(id);
      }
      const retriesForOpen = new Map<EnvironmentId, number>();
      for (const [id, startedAt] of hadOpen) {
        const entry = retries.get(id);
        if (entry && entry.startedAt === startedAt) retriesForOpen.set(id, entry.count);
      }
      const next = reconcileBackgroundLossHistory(entries, {
        ...input,
        ignoredDisconnectedSince: ignored,
        alarmRetriesById: retriesForOpen,
      });
      const stillOpen = new Set<EnvironmentId>();
      for (const e of next) {
        if (e.kind === "server-loss" && e.endedAt === null) {
          stillOpen.add(e.environmentId);
          if (
            hadOpen.get(e.environmentId) !== e.startedAt &&
            retries.get(e.environmentId)?.startedAt !== e.startedAt
          ) {
            retries.set(e.environmentId, { startedAt: e.startedAt, count: 0 });
          }
        }
      }
      for (const id of retries.keys()) {
        if (!hadOpen.has(id) && !stillOpen.has(id)) retries.delete(id);
      }
      return next;
    },
  };
}

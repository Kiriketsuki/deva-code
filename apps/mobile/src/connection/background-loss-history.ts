import { EnvironmentId as EnvironmentIdSchema, type EnvironmentId } from "@deva/contracts";
import * as Schema from "effect/Schema";
import type { BackgroundServerSnapshot } from "./background-reconnect";

export const MIN_BACKGROUND_LOSS_MS = 60_000;
export const MAX_BACKGROUND_LOSS_ENTRIES = 20;
export const MAX_BACKGROUND_LOSS_AGE_MS = 14 * 24 * 60 * 60 * 1_000;

const EpochMs = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const ServerLossHistoryEntrySchema = Schema.Struct({
  kind: Schema.Literal("server-loss"),
  environmentId: EnvironmentIdSchema,
  serverLabel: Schema.NonEmptyString,
  startedAt: EpochMs,
  endedAt: Schema.NullOr(EpochMs),
}).check(Schema.makeFilter((e) => e.endedAt === null || e.endedAt >= e.startedAt));

export type ServerLossHistoryEntry = typeof ServerLossHistoryEntrySchema.Type;
export type BackgroundLossEntry = ServerLossHistoryEntry;

const isBackgroundLossHistory = Schema.is(Schema.Array(ServerLossHistoryEntrySchema));

export interface ReconcileLossHistoryInput {
  readonly alertsActive: boolean;
  readonly alertsTurnedOff: boolean;
  readonly catalogReady: boolean;
  readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
  readonly nowMs: number;
  readonly ignoredDisconnectedSince?: ReadonlyMap<EnvironmentId, number>;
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
  a.environmentId === b.environmentId &&
  a.serverLabel === b.serverLabel;

export const visibleBackgroundLossHistory = (
  entries: ReadonlyArray<BackgroundLossEntry>,
  nowMs: number,
): ReadonlyArray<BackgroundLossEntry> =>
  entries
    .filter(
      (e) =>
        (e.endedAt ?? e.startedAt) >= nowMs - MAX_BACKGROUND_LOSS_AGE_MS &&
        (e.endedAt ?? nowMs) - e.startedAt >= MIN_BACKGROUND_LOSS_MS,
    )
    .sort(compareNewestFirst)
    .slice(0, MAX_BACKGROUND_LOSS_ENTRIES);

export function reconcileBackgroundLossHistory(
  entries: ReadonlyArray<BackgroundLossEntry>,
  input: ReconcileLossHistoryInput,
): ReadonlyArray<BackgroundLossEntry> {
  if (!input.catalogReady) return entries;
  const savedIds = new Set(input.servers.map((s) => s.environmentId));
  const minAt = input.nowMs - MAX_BACKGROUND_LOSS_AGE_MS;
  const openById = new Map<EnvironmentId, ServerLossHistoryEntry>();
  const kept: BackgroundLossEntry[] = [];

  for (const entry of entries) {
    if ((entry.endedAt ?? entry.startedAt) < minAt) continue;
    if (!savedIds.has(entry.environmentId)) continue;
    if (entry.endedAt !== null) kept.push(entry);
    else if (!input.alertsTurnedOff && !openById.has(entry.environmentId)) {
      openById.set(entry.environmentId, entry);
    }
  }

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
          kept.push({ ...open, serverLabel: label, endedAt });
        }
      }
    } else if (
      input.alertsActive &&
      s.state.disconnectedSince != null &&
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

  const next = [...openById.values(), ...kept]
    .sort(compareNewestFirst)
    .slice(0, MAX_BACKGROUND_LOSS_ENTRIES);
  return next.length === entries.length && next.every((e, i) => sameEntry(e, entries[i]!))
    ? entries
    : next;
}

export function createBackgroundLossTracker() {
  const ignored = new Map<EnvironmentId, number>();
  return {
    reconcile(
      entries: ReadonlyArray<BackgroundLossEntry>,
      input: Omit<ReconcileLossHistoryInput, "ignoredDisconnectedSince">,
    ) {
      if (input.catalogReady) {
        const savedIds = new Set(input.servers.map((s) => s.environmentId));
        for (const s of input.servers) {
          const lostAt = s.state.disconnectedSince;
          if (!input.alertsActive && lostAt != null) ignored.set(s.environmentId, lostAt);
          else if (lostAt == null || ignored.get(s.environmentId) !== lostAt) {
            ignored.delete(s.environmentId);
          }
        }
        for (const id of ignored.keys()) if (!savedIds.has(id)) ignored.delete(id);
      }
      return reconcileBackgroundLossHistory(entries, {
        ...input,
        ignoredDisconnectedSince: ignored,
      });
    },
  };
}

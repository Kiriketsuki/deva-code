import type {
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryResult,
  ServerTraceDiagnosticsResult,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { formatFixed } from "../../lib/formatBytes";

const processNameGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function formatDiagnosticsDuration(value: number): string {
  const milliseconds = Math.round(value);
  if (milliseconds < 1_000) return `${milliseconds} ms`;
  const digits = value >= 10_000 ? 1 : 2;
  const seconds = Number((value / 1_000).toFixed(digits));
  return `${formatFixed(seconds, Number.isInteger(seconds) ? 0 : digits)} s`;
}

export function formatProcessName(command: string): string {
  const firstToken = command.trim().split(/\s+/)[0];
  if (!firstToken) return command;
  const normalized = firstToken.replace(/^['"]|['"]$/g, "");
  const segments = normalized.split(/[\\/]/).filter(Boolean);
  return segments.at(-1) ?? normalized;
}

export function formatShortProcessName(command: string): string {
  const name = formatProcessName(command);
  if (name.length <= 42) return name;
  const end = processNameGraphemes.segment(name).containing(39)?.index ?? 39;
  return `${name.slice(0, end)}...`;
}

export function formatDiagnosticsExportFilename(exportedAt: Date): string {
  const stamp = exportedAt
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll(":", "-");
  return `deva-diagnostics-${stamp}.json`;
}

function formatOptionalDateTime(value: Option.Option<DateTime.Utc>): string | null {
  return Option.match(value, {
    onNone: () => null,
    onSome: DateTime.formatIso,
  });
}

export function buildDiagnosticsExportBundle(input: {
  readonly exportedAt: Date;
  readonly environment: { readonly environmentId: string; readonly label: string } | null;
  readonly traceDiagnostics: ServerTraceDiagnosticsResult | null;
  readonly processDiagnostics: ServerProcessDiagnosticsResult | null;
  readonly resourceHistory: ServerProcessResourceHistoryResult | null;
}) {
  const { exportedAt, environment, traceDiagnostics, processDiagnostics, resourceHistory } = input;
  return {
    schemaVersion: 1,
    exportedAt: exportedAt.toISOString(),
    environment: environment
      ? { environmentId: environment.environmentId, label: environment.label }
      : null,
    traceDiagnostics: traceDiagnostics
      ? {
          summary: {
            traceFilePath: traceDiagnostics.traceFilePath,
            scannedFilePaths: traceDiagnostics.scannedFilePaths,
            readAt: DateTime.formatIso(traceDiagnostics.readAt),
            recordCount: traceDiagnostics.recordCount,
            parseErrorCount: traceDiagnostics.parseErrorCount,
            firstSpanAt: formatOptionalDateTime(traceDiagnostics.firstSpanAt),
            lastSpanAt: formatOptionalDateTime(traceDiagnostics.lastSpanAt),
            failureCount: traceDiagnostics.failureCount,
            interruptionCount: traceDiagnostics.interruptionCount,
            slowSpanThresholdMs: traceDiagnostics.slowSpanThresholdMs,
            slowSpanCount: traceDiagnostics.slowSpanCount,
            logLevelCounts: traceDiagnostics.logLevelCounts,
            partialFailure: Option.getOrNull(traceDiagnostics.partialFailure),
            error: Option.getOrNull(traceDiagnostics.error),
          },
          latestFailures: traceDiagnostics.latestFailures.map((failure) => ({
            ...failure,
            endedAt: DateTime.formatIso(failure.endedAt),
          })),
          commonFailures: traceDiagnostics.commonFailures.map((failure) => ({
            ...failure,
            lastSeenAt: DateTime.formatIso(failure.lastSeenAt),
          })),
          slowestSpans: traceDiagnostics.slowestSpans.map((span) => ({
            ...span,
            endedAt: DateTime.formatIso(span.endedAt),
          })),
          latestWarningAndErrorLogs: traceDiagnostics.latestWarningAndErrorLogs.map((event) => ({
            ...event,
            seenAt: DateTime.formatIso(event.seenAt),
          })),
          topSpansByCount: traceDiagnostics.topSpansByCount,
        }
      : null,
    processSnapshot: processDiagnostics
      ? {
          serverPid: processDiagnostics.serverPid,
          readAt: DateTime.formatIso(processDiagnostics.readAt),
          processCount: processDiagnostics.processCount,
          totalRssBytes: processDiagnostics.totalRssBytes,
          totalCpuPercent: processDiagnostics.totalCpuPercent,
          error: Option.getOrNull(processDiagnostics.error),
          processes: processDiagnostics.processes.map((process) => ({
            ...process,
            pgid: Option.getOrNull(process.pgid),
          })),
        }
      : null,
    resourceHistorySnapshot: resourceHistory
      ? {
          readAt: DateTime.formatIso(resourceHistory.readAt),
          windowMs: resourceHistory.windowMs,
          bucketMs: resourceHistory.bucketMs,
          sampleIntervalMs: resourceHistory.sampleIntervalMs,
          retainedSampleCount: resourceHistory.retainedSampleCount,
          totalCpuSecondsApprox: resourceHistory.totalCpuSecondsApprox,
          error: Option.getOrNull(resourceHistory.error),
          buckets: resourceHistory.buckets.map((bucket) => ({
            ...bucket,
            startedAt: DateTime.formatIso(bucket.startedAt),
            endedAt: DateTime.formatIso(bucket.endedAt),
          })),
          topProcesses: resourceHistory.topProcesses.map((process) => ({
            ...process,
            firstSeenAt: DateTime.formatIso(process.firstSeenAt),
            lastSeenAt: DateTime.formatIso(process.lastSeenAt),
          })),
        }
      : null,
  };
}

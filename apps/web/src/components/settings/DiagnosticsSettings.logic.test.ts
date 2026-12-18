import type {
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryResult,
  ServerTraceDiagnosticsResult,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  buildDiagnosticsExportBundle,
  formatDiagnosticsDuration,
  formatDiagnosticsExportFilename,
} from "./DiagnosticsSettings.logic";

const runtime = vi.hoisted(() => ({ formattingLocale: "en" as string | undefined }));
vi.mock("../../i18n/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../i18n/runtime")>()),
  getFormattingLocale: () => runtime.formattingLocale,
}));

afterEach(() => {
  runtime.formattingLocale = "en";
});

describe("formatDiagnosticsDuration", () => {
  it("uses the app language's decimal separator", () => {
    runtime.formattingLocale = "de";
    expect(formatDiagnosticsDuration(1_500)).toBe("1,50 s");
    expect(formatDiagnosticsDuration(12_340)).toBe("12,3 s");
  });

  it("keeps rounding and drops an all-zero fraction", () => {
    expect(formatDiagnosticsDuration(999.4)).toBe("999 ms");
    expect(formatDiagnosticsDuration(1_999.6)).toBe("2 s");
    expect(formatDiagnosticsDuration(10_000)).toBe("10 s");
  });
});

describe("diagnostics export helpers", () => {
  it("formats a colon-free UTC filename", () => {
    expect(formatDiagnosticsExportFilename(new Date("2026-12-19T02:03:04.567Z"))).toBe(
      "deva-diagnostics-2026-12-19T02-03-04Z.json",
    );
  });

  it("serializes trace, process, and resource diagnostics into plain JSON", () => {
    const now = DateTime.makeUnsafe("2026-12-19T02:03:04.000Z");
    const traceDiagnostics = {
      traceFilePath: "/logs/server.trace.ndjson",
      scannedFilePaths: ["/logs/server.trace.ndjson"],
      readAt: now,
      recordCount: 12,
      parseErrorCount: 0,
      firstSpanAt: Option.some(now),
      lastSpanAt: Option.none(),
      failureCount: 1,
      interruptionCount: 0,
      slowSpanThresholdMs: 500,
      slowSpanCount: 2,
      logLevelCounts: { error: 1 },
      topSpansByCount: [],
      slowestSpans: [
        {
          name: "slow.op",
          durationMs: 750,
          endedAt: now,
          traceId: "trace-1",
          spanId: "span-1",
        },
      ],
      commonFailures: [],
      latestFailures: [
        {
          name: "fail.op",
          cause: "boom",
          durationMs: 42,
          endedAt: now,
          traceId: "trace-2",
          spanId: "span-2",
        },
      ],
      latestWarningAndErrorLogs: [],
      partialFailure: Option.none(),
      error: Option.none(),
    } as ServerTraceDiagnosticsResult;
    const processDiagnostics = {
      serverPid: 1234,
      readAt: now,
      processCount: 1,
      totalRssBytes: 1024,
      totalCpuPercent: 5,
      processes: [
        {
          pid: 5678,
          startTimeMs: 100,
          ppid: 1234,
          pgid: Option.some(5678),
          status: "running",
          cpuPercent: 5,
          rssBytes: 1024,
          elapsed: "10s",
          command: "node worker.js",
          depth: 1,
          childPids: [],
        },
      ],
      error: Option.none(),
    } as ServerProcessDiagnosticsResult;
    const resourceHistory = {
      readAt: now,
      windowMs: 60_000,
      bucketMs: 10_000,
      sampleIntervalMs: 5_000,
      retainedSampleCount: 1,
      totalCpuSecondsApprox: 1.5,
      buckets: [
        {
          startedAt: now,
          endedAt: now,
          avgCpuPercent: 5,
          maxCpuPercent: 5,
          maxRssBytes: 1024,
          maxProcessCount: 1,
        },
      ],
      topProcesses: [],
      error: Option.none(),
    } as ServerProcessResourceHistoryResult;

    const bundle = buildDiagnosticsExportBundle({
      exportedAt: new Date("2026-12-19T02:03:04.000Z"),
      environment: { environmentId: "env-1", label: "Local" },
      traceDiagnostics,
      processDiagnostics,
      resourceHistory,
    });

    const parsed = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.environment).toEqual({ environmentId: "env-1", label: "Local" });
    expect(parsed.traceDiagnostics?.summary.firstSpanAt).toBe("2026-12-19T02:03:04.000Z");
    expect(parsed.traceDiagnostics?.summary.lastSpanAt).toBeNull();
    expect(parsed.traceDiagnostics?.latestFailures[0]?.endedAt).toBe("2026-12-19T02:03:04.000Z");
    expect(parsed.traceDiagnostics?.slowestSpans[0]?.name).toBe("slow.op");
    expect(parsed.processSnapshot?.processes[0]?.pgid).toBe(5678);
    expect(parsed.resourceHistorySnapshot?.buckets[0]?.startedAt).toBe("2026-12-19T02:03:04.000Z");
  });
});

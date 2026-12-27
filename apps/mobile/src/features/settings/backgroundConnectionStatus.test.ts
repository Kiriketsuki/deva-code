import { EnvironmentId } from "@deva/contracts";
import { createMessageTimeFormatter } from "@deva/shared/messageTimestamp";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";
import {
  backgroundServerStatusText,
  batterySettingsHintText,
  formatBackgroundLossEntry,
} from "./backgroundConnectionStatus";

const formatTime = (iso: string) => `TIME(${iso})`;

describe("backgroundServerStatusText", () => {
  it("shows connected since time when connected with a timestamp", () => {
    const ts = Date.UTC(2026, 11, 25, 1, 15, 0);
    expect(
      backgroundServerStatusText(
        {
          isEnabled: true,
          connectionState: "connected",
          connectedSince: ts,
        },
        formatTime,
        mSource,
      ),
    ).toBe("Connected since TIME(2026-12-25T01:15:00.000Z)");
  });

  it("shows lost since time when disconnected with a timestamp", () => {
    const ts = Date.UTC(2026, 11, 24, 19, 35, 0);
    expect(
      backgroundServerStatusText(
        {
          isEnabled: true,
          connectionState: "reconnecting",
          disconnectedSince: ts,
        },
        formatTime,
        mSource,
      ),
    ).toBe("Lost since TIME(2026-12-24T19:35:00.000Z)");
  });

  it("shows off when the server is switched off", () => {
    expect(
      backgroundServerStatusText(
        {
          isEnabled: false,
          connectionState: "available",
          disconnectedSince: Date.UTC(2026, 11, 24, 19, 35, 0),
        },
        formatTime,
        mSource,
      ),
    ).toBe("Off");
  });

  it("shows Disconnected or Connecting when the server never connected in this process", () => {
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "connecting" },
        formatTime,
        mSource,
      ),
    ).toBe("Connecting...");
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "reconnecting" },
        formatTime,
        mSource,
      ),
    ).toBe("Disconnected");
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "offline" },
        formatTime,
        mSource,
      ),
    ).toBe("Disconnected");
  });

  it("falls back cleanly when connected without a timestamp", () => {
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "connected" },
        formatTime,
        mSource,
      ),
    ).toBe("Connected");
  });

  it("includes the date when a loss or connection happened on an earlier day", () => {
    const formatter = createMessageTimeFormatter(false, "en-US");
    const now = new Date(2026, 11, 25, 9, 0).getTime();
    const formatAtNow = (iso: string) => formatter(iso, now);
    const today = new Date(2026, 11, 25, 8, 15).getTime();
    const yesterday = new Date(2026, 11, 24, 22, 30).getTime();
    const lastYear = new Date(2025, 11, 24, 22, 30).getTime();

    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "reconnecting", disconnectedSince: today },
        formatAtNow,
        mSource,
      ),
    ).toBe("Lost since 8:15 AM");
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "reconnecting", disconnectedSince: yesterday },
        formatAtNow,
        mSource,
      ),
    ).toBe("Lost since 12/24 10:30 PM");
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "reconnecting", disconnectedSince: lastYear },
        formatAtNow,
        mSource,
      ),
    ).toBe("Lost since 12/24/2025 10:30 PM");
  });
});

describe("formatBackgroundLossEntry", () => {
  it("formats same-day, cross-day, earlier-day, and open server losses using the Part 1 time format", () => {
    const formatter = createMessageTimeFormatter(true, "en-US");
    const now = new Date(2026, 11, 25, 10, 0).getTime();
    const formatAtNow = (iso: string, ref?: number) => formatter(iso, ref ?? now);
    const envA = EnvironmentId.make("env-a");

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Old Name",
          startedAt: new Date(2026, 11, 25, 3, 35).getTime(),
          endedAt: new Date(2026, 11, 25, 9, 39).getTime(),
        },
        "Sample Alpha",
        formatAtNow,
        now,
        mSource,
      ),
    ).toEqual({
      title: "Sample Alpha",
      subtitle: "Lost 03:35 to 09:39",
      accessibilityLabel: "Sample Alpha: lost 03:35 to 09:39",
    });

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: new Date(2026, 11, 24, 23, 15).getTime(),
          endedAt: new Date(2026, 11, 25, 9, 39).getTime(),
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ).subtitle,
    ).toBe("Lost 12/24 23:15 to 09:39");

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: new Date(2026, 11, 24, 3, 35).getTime(),
          endedAt: new Date(2026, 11, 24, 9, 39).getTime(),
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ).subtitle,
    ).toBe("Lost 12/24 03:35 to 09:39");

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: new Date(2026, 11, 23, 23, 15).getTime(),
          endedAt: new Date(2026, 11, 24, 9, 39).getTime(),
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ).subtitle,
    ).toBe("Lost 12/23 23:15 to 12/24 09:39");

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: new Date(2026, 11, 25, 3, 35).getTime(),
          endedAt: null,
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ),
    ).toEqual({
      title: "Sample Alpha",
      subtitle: "Lost since 03:35",
      accessibilityLabel: "Sample Alpha: lost since 03:35",
    });
  });

  it("formats alarm retry counts with plurals, suppresses zero before first alarm window, and omits retries for older entries", () => {
    const formatter = createMessageTimeFormatter(true, "en-US");
    const now = new Date(2026, 11, 25, 12, 0).getTime();
    const formatAtNow = (iso: string, ref?: number) => formatter(iso, ref ?? now);
    const envA = EnvironmentId.make("env-a");
    const start = new Date(2026, 11, 25, 8, 40).getTime();
    const longEnd = new Date(2026, 11, 25, 11, 3).getTime();

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: start,
          endedAt: longEnd,
          alarmRetries: 5,
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ),
    ).toEqual({
      title: "Sample Alpha",
      subtitle: "Lost 08:40 to 11:03, 5 alarm retries",
      accessibilityLabel: "Sample Alpha: lost 08:40 to 11:03, 5 alarm retries",
    });

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: start,
          endedAt: start + 10 * 60_000,
          alarmRetries: 1,
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ),
    ).toEqual({
      title: "Sample Alpha",
      subtitle: "Lost 08:40 to 08:50, 1 alarm retry",
      accessibilityLabel: "Sample Alpha: lost 08:40 to 08:50, 1 alarm retry",
    });

    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: start,
          endedAt: longEnd,
          alarmRetries: 0,
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ),
    ).toEqual({
      title: "Sample Alpha",
      subtitle: "Lost 08:40 to 11:03, no alarm retries",
      accessibilityLabel: "Sample Alpha: lost 08:40 to 11:03, no alarm retries",
    });

    // Under the first alarm window (8.5m * 7/4 = 892.5s), zero retries is normal -> no retry words.
    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: start,
          endedAt: start + 892_499,
          alarmRetries: 0,
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ).subtitle,
    ).toBe("Lost 08:40 to 08:54");

    // At the first alarm window limit (892.5s), zero retries reports "no alarm retries".
    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: start,
          endedAt: start + 892_500,
          alarmRetries: 0,
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ).subtitle,
    ).toBe("Lost 08:40 to 08:54, no alarm retries");

    // Older store entry without alarmRetries shows no retry words even after hours.
    expect(
      formatBackgroundLossEntry(
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: start,
          endedAt: longEnd,
        },
        undefined,
        formatAtNow,
        now,
        mSource,
      ).subtitle,
    ).toBe("Lost 08:40 to 11:03");
  });

  it("formats each app stop cause with truthful copy and full accessibility labels", () => {
    const formatter = createMessageTimeFormatter(true, "en-US");
    const now = new Date(2026, 11, 25, 10, 0).getTime();
    const formatAtNow = (iso: string, ref?: number) => formatter(iso, ref ?? now);
    const start = new Date(2026, 11, 25, 4, 0).getTime();
    const end = new Date(2026, 11, 25, 9, 39).getTime();

    const cases = [
      ["system", "Android stopped the app", "Android stopped the app from 04:00 to 09:39"],
      [
        "background",
        "The app was stopped in the background",
        "The app was stopped in the background from 04:00 to 09:39",
      ],
      ["user", "App was closed", "App was closed from 04:00 to 09:39"],
      ["crash", "App crashed", "App crashed from 04:00 to 09:39"],
      ["anr", "App stopped responding", "App stopped responding from 04:00 to 09:39"],
      ["update", "App updated", "App updated from 04:00 to 09:39"],
      ["unknown", "App was not running", "App was not running from 04:00 to 09:39"],
      [
        "not-started",
        "Background alerts did not start",
        "Background alerts did not start. They were off from 04:00 to 09:39",
      ],
    ] as const;

    for (const [cause, title, accessibilityLabel] of cases) {
      expect(
        formatBackgroundLossEntry(
          {
            kind: "app-stopped",
            startedAt: start,
            endedAt: end,
            cause,
            mayBeBattery: cause === "system" || cause === "background",
          },
          undefined,
          formatAtNow,
          now,
          mSource,
        ),
      ).toEqual({
        title,
        subtitle: "04:00 to 09:39",
        accessibilityLabel,
      });
    }
  });
});

describe("batterySettingsHintText", () => {
  it("uses non-promising standard wording normally and Xiaomi names only on Xiaomi phones", () => {
    const standard = batterySettingsHintText(
      { ignoringBatteryOptimizations: false, backgroundRestricted: false, isXiaomi: false },
      mSource,
    );
    expect(standard).not.toContain("Autostart");
    expect(standard).toContain("Unrestricted");
    expect(standard).toContain("less likely");
    expect(standard).not.toContain("stay on");

    const restricted = batterySettingsHintText(
      { ignoringBatteryOptimizations: false, backgroundRestricted: true, isXiaomi: false },
      mSource,
    );
    expect(restricted).toContain("restricted");
    expect(restricted).toContain("less likely");
    expect(restricted).not.toContain("Autostart");

    const xiaomi = batterySettingsHintText(
      { ignoringBatteryOptimizations: false, backgroundRestricted: false, isXiaomi: true },
      mSource,
    );
    expect(xiaomi).toContain("Battery saver or Power");
    expect(xiaomi).toContain("No restrictions");
    expect(xiaomi).toContain("Autostart or Background autostart");
    expect(xiaomi).toContain("less likely");
    expect(xiaomi).not.toContain("stay on");
  });
});

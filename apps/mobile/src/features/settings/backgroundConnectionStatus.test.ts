import { createMessageTimeFormatter } from "@deva/shared/messageTimestamp";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";
import { backgroundServerStatusText } from "./backgroundConnectionStatus";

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

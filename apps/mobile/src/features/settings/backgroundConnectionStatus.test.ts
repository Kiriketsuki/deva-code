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

  it("shows connecting before the first connection or loss", () => {
    expect(
      backgroundServerStatusText(
        {
          isEnabled: true,
          connectionState: "connecting",
        },
        formatTime,
        mSource,
      ),
    ).toBe("Connecting...");
  });

  it("falls back cleanly when no timestamp is recorded yet", () => {
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "connected" },
        formatTime,
        mSource,
      ),
    ).toBe("Connected");
    expect(
      backgroundServerStatusText(
        { isEnabled: true, connectionState: "offline" },
        formatTime,
        mSource,
      ),
    ).toBe("Disconnected");
  });
});

import {
  CoordinatorNeedsYouId,
  EnvironmentId,
  ThreadId,
  type AwayAlertItem,
} from "@deva/contracts";
import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";
import {
  alertKey,
  awayNotificationContent,
  createAlertGate,
  recentIosRelayKeys,
  relayAlertKind,
} from "./awayAlerts";
import { routeAgentNotificationResponseOnce } from "./notificationPayload";

const environment = EnvironmentId.make("env");
const emittedAt = "2026-12-20T00:00:00.000Z";
const failure: AwayAlertItem = {
  threadId: ThreadId.make("job"),
  title: "Build",
  body: "Build failed",
  urgency: "high",
  kind: "failure",
  deepLink: { threadId: ThreadId.make("job") },
  createdAt: emittedAt,
};
const request: AwayAlertItem = {
  threadId: ThreadId.make("owner/1"),
  title: "Question",
  body: "Choose a plan",
  urgency: "urgent",
  kind: "needs-you",
  deepLink: {
    threadId: ThreadId.make("owner/1"),
    needsYouId: CoordinatorNeedsYouId.make("request"),
  },
  createdAt: emittedAt,
};

describe("away notifications", () => {
  it("recognizes recent APNs deliveries in Expo seconds and ignores earlier and local notifications", () => {
    const notification = (threadId: string, date: number, awayAlert = false) => ({
      date,
      request: {
        content: {
          body: "Input: Project",
          data: { environmentId: environment, threadId, awayAlert },
        },
      },
    });
    expect(
      recentIosRelayKeys(
        [notification("recent", 95), notification("old", 93), notification("local", 99, true)],
        100000,
      ),
    ).toEqual(new Set(["needs-you:/threads/env/recent"]));
  });

  it("routes one batch to its most urgent thread and opens its card once", () => {
    const content = awayNotificationContent(
      environment,
      { items: [failure, request], emittedAt },
      mSource,
      () => true,
    );
    expect(content).toMatchObject({
      title: "2 updates while you were away",
      body: "Question: Choose a plan",
    });
    const opened: string[] = [];
    const input = {
      response: { notification: { request: { content, identifier: "batch" } } },
      handledResponseIds: new Set<string>(),
      navigate: (path: string) => opened.push(path),
      openCard: (data: Record<string, unknown>) => opened.push(String(data.needsYouId)),
    };
    routeAgentNotificationResponseOnce(input);
    routeAgentNotificationResponseOnce(input);
    expect(opened).toEqual(["/threads/env/owner%2F1", "request"]);
  });

  it("deduplicates either arrival order across all threads but keeps later batches and other environments", () => {
    const accept = createAlertGate();
    expect(relayAlertKind("Failed: Project")).toBe("failure");
    expect(relayAlertKind("Input: Project")).toBe("needs-you");
    expect(relayAlertKind("Approval: Project")).toBeNull();
    const batch = { items: [failure, request], emittedAt };
    expect(accept("/threads/env/job", "failure", "relay", 0)).toBe(true);
    const content = awayNotificationContent(environment, batch, mSource, (path, kind) =>
      accept(path, kind, "away", 5100),
    );
    expect(content).toMatchObject({ title: "Question", body: "Choose a plan" });
    expect(accept("/threads/env/owner%2F1", "failure", "relay", 5400)).toBe(true);
    expect(accept("/threads/env/owner%2F1", "needs-you", "relay", 5400)).toBe(false);
    expect(accept("/threads/other/owner%2F1", "needs-you", "relay", 5400)).toBe(true);
    expect(accept("/threads/env/owner%2F1", "needs-you", "relay", 12000)).toBe(true);
    expect(awayNotificationContent(environment, batch, mSource, () => false)).toBeNull();
  });
});

describe("alertKey", () => {
  it("allows Sirke after relay input and suppresses relay input after Sirke", () => {
    const accept = createAlertGate();
    expect(accept("a", "needs-you", "relay", 0)).toBe(true);
    expect(accept("a", "sirke-escalation", "away", 100)).toBe(true);
    expect(accept("b", "sirke-escalation", "away", 0)).toBe(true);
    expect(accept("b", "needs-you", "relay", 100)).toBe(false);
    expect(accept("b", "needs-you", "away", 200)).toBe(true);
    expect(accept("b", "needs-you", "relay", 6201)).toBe(true);
  });

  it("keeps Sirke distinct from relay input", () => {
    expect(alertKey("/thread/a", "sirke-escalation")).not.toBe(
      alertKey("/thread/a", relayAlertKind("Input: deva-code") ?? "failure"),
    );
    expect(alertKey("/thread/a", "failure")).not.toBe(alertKey("/thread/a", "needs-you"));
  });
});

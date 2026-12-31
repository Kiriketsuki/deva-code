import {
  CoordinatorNeedsYouId,
  EnvironmentId,
  ThreadId,
  type AwayAlertItem,
} from "@deva/contracts";
import { liveAwayAlertsAtom } from "@deva/client-runtime/state/away-notifications";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Atom, AtomRegistry } from "effect/reactivity";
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

  it("omits private reviews before alert selection and deep link creation", () => {
    const review = {
      ...request,
      deepLink: {
        ...request.deepLink,
        needsYouId: CoordinatorNeedsYouId.make("bot-decision:offer"),
      },
    };
    expect(
      awayNotificationContent(environment, { items: [review], emittedAt }, mSource, () => true),
    ).toBeNull();
    expect(
      awayNotificationContent(
        environment,
        { items: [review, failure], emittedAt },
        mSource,
        () => true,
      ),
    ).toEqual(
      awayNotificationContent(environment, { items: [failure], emittedAt }, mSource, () => true),
    );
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

  it("deduplicates either arrival order across all threads but keeps later batches and other environments", async () => {
    const accept = createAlertGate();
    expect(relayAlertKind("Failed: Project")).toBe("failure");
    expect(relayAlertKind("Input: Project")).toBe("needs-you");
    expect(relayAlertKind("Approval: Project")).toBeNull();
    const batch = { items: [failure, request], emittedAt };
    expect(accept("/threads/env/job", "failure", "relay", 0)).toBe(true);
    const registry = AtomRegistry.make();
    using stack = new DisposableStack();
    stack.defer(() => registry.dispose());
    const source = Atom.make(
      Stream.fromEffect(Effect.promise(async () => batch)).pipe(Stream.concat(Stream.never)),
    );
    const received = Promise.withResolvers<ReturnType<typeof awayNotificationContent>>();
    stack.defer(
      registry.subscribe(liveAwayAlertsAtom(environment, source), (value) => {
        if (value)
          received.resolve(
            awayNotificationContent(environment, value, mSource, (path, kind) =>
              accept(path, kind, "away", 5100),
            ),
          );
      }),
    );
    const content = await received.promise;
    expect(registry.get(source).waiting).toBe(true);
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

  it("gives a merge approval alert no action buttons and opens its card on tap", () => {
    const mergeAlert: AwayAlertItem = {
      threadId: ThreadId.make("owner-1"),
      title: "Merge #412 into main, shop-app",
      body: "Fix the login timeout",
      urgency: "high",
      kind: "needs-you",
      deepLink: {
        threadId: ThreadId.make("owner-1"),
        needsYouId: CoordinatorNeedsYouId.make("merge-approval:appr-412"),
      },
      createdAt: emittedAt,
    };
    const content = awayNotificationContent(
      environment,
      { items: [mergeAlert], emittedAt },
      mSource,
      () => true,
    );
    expect(content).toBeTruthy();
    expect(content).not.toHaveProperty("categoryIdentifier");
    expect(content).not.toHaveProperty("actions");
    const opened: Array<string> = [];
    routeAgentNotificationResponseOnce({
      response: { notification: { request: { content, identifier: "merge-alert" } } },
      handledResponseIds: new Set<string>(),
      navigate: (path: string) => opened.push(path),
      openCard: (data: Record<string, unknown>) => opened.push(String(data.needsYouId)),
    });
    expect(opened).toEqual(["/threads/env/owner-1", "merge-approval:appr-412"]);
  });
});

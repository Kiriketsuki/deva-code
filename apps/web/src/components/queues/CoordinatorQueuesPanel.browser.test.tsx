import { RegistryContext } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import { layerRemoteHttpClient, type RpcSession } from "@deva/client-runtime/rpc";
import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  AuthOrchestrationOperateScope,
  CoordinatorDecisionId,
  CoordinatorNeedsYouId,
  CoordinatorWaitId,
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type CoordinatorQueueSnapshot,
  type ScopedThreadRef,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import {
  CoordinatorQueuesRuntimeContext,
  type CoordinatorQueuesRuntimeValue,
} from "~/state/coordinatorQueues";
import { render } from "../../../test/render";
import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";

const TARGET_THREAD_ID = ThreadId.make("thread-child-2");

function createFixtureSnapshot(threadId: ThreadId): CoordinatorQueueSnapshot {
  return {
    sequence: 1,
    counts: { openNeedsYou: 1, openWaits: 2, activeDecisions: 2 },
    needsYou: [
      {
        id: CoordinatorNeedsYouId.make("ny-1"),
        threadId,
        projectId: null,
        title: "Choose deployment topology",
        summary: "Pick whether to ship the relay on Fly or Cloudflare.",
        category: "architecture",
        priority: "urgent",
        options: [
          {
            id: "opt-cf",
            label: "Use Cloudflare Worker",
            description: "Lowest latency edge routing",
            recommended: true,
            tone: "primary",
          },
          {
            id: "opt-fly",
            label: "Use Fly.io Node relay",
          },
        ],
        allowCustomAnswer: true,
        defaultTaken: null,
        visualArtifact: null,
        status: "open",
        chosenOptionId: null,
        humanNote: null,
        steerStatus: "none",
        steerDelivery: null,
        steerRunId: null,
        steerError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        resolvedAt: null,
      },
    ],
    waits: [
      {
        id: CoordinatorWaitId.make("wait-pr"),
        threadId,
        projectId: null,
        label: "Wait for PR #29 checks",
        kind: "pr",
        targetKey: "pr:29",
        targetThreadId: null,
        targetUrl: "https://github.com/org/repo/pull/29",
        summary: "CI must pass before merging.",
        status: "open",
        wakeOnResolve: true,
        resolutionSummary: null,
        resolvedByEventId: null,
        wakeStatus: "none",
        wakeError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:05:00.000Z"),
        resolvedAt: null,
      },
      {
        id: CoordinatorWaitId.make("wait-thread"),
        threadId,
        projectId: null,
        label: "Wait for child build thread",
        kind: "thread",
        targetKey: `thread:${TARGET_THREAD_ID}`,
        targetThreadId: TARGET_THREAD_ID,
        targetUrl: null,
        summary: "Phase 2 frontend build.",
        status: "open",
        wakeOnResolve: true,
        resolutionSummary: null,
        resolvedByEventId: null,
        wakeStatus: "none",
        wakeError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:04:00.000Z"),
        resolvedAt: null,
      },
    ],
    decisions: [
      {
        id: CoordinatorDecisionId.make("dec-rev"),
        threadId,
        projectId: null,
        sourceNeedsYouId: null,
        actor: "agent",
        category: "ui",
        title: "Use segmented tabs",
        chosenOption: "ToggleGroup segmented",
        rationale: "Matches existing right panel patterns.",
        alternatives: ["Underline tabs"],
        reversible: true,
        visualArtifact: null,
        status: "active",
        version: 2,
        overrideChoice: null,
        overrideNote: null,
        overriddenAt: null,
        steerStatus: "sent",
        steerDelivery: "steered",
        steerRunId: null,
        steerError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:10:00.000Z"),
      },
      {
        id: CoordinatorDecisionId.make("dec-irrev"),
        threadId,
        projectId: null,
        sourceNeedsYouId: null,
        actor: "user",
        category: "risk",
        title: "Drop legacy v1 table",
        chosenOption: "Drop immediately",
        rationale: "Migration 165 replaces it.",
        alternatives: ["Archive table"],
        reversible: false,
        visualArtifact: null,
        status: "active",
        version: 4,
        overrideChoice: null,
        overrideNote: null,
        overriddenAt: null,
        steerStatus: "none",
        steerDelivery: null,
        steerRunId: null,
        steerError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:09:00.000Z"),
      },
    ],
  };
}

function createPanelTestHarness(options: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canOperate?: boolean;
  readonly deferResolveNeedsYou?: boolean;
}) {
  const { environmentId, threadId, canOperate = true, deferResolveNeedsYou = false } = options;
  const snapshot = createFixtureSnapshot(threadId);
  const resolveCalls: Array<unknown> = [];
  const overrideCalls: Array<unknown> = [];
  const resolveWaitCalls: Array<unknown> = [];
  let releaseResolve!: () => void;
  const resolveGate = new Promise<void>((resolve) => {
    releaseResolve = resolve;
  });

  const scopes: ReadonlyArray<AuthEnvironmentScope> = canOperate
    ? ["orchestration:read", AuthOrchestrationOperateScope]
    : ["orchestration:read"];
  const authSession: AuthSessionState = {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };

  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "Test host",
    httpBaseUrl: "https://host.example.test",
    wsBaseUrl: "wss://host.example.test",
  });
  const prepared: PreparedConnection = {
    environmentId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: "wss://host.example.test/ws",
    httpAuthorization: { _tag: "Bearer", token: "test-token" },
    target,
  };
  const connectedState: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
  };
  const rpcSession = {
    closed: Effect.never,
    client: {
      [WS_METHODS.coordinatorQueuesSubscribe]: () => Stream.make(snapshot),
      [WS_METHODS.coordinatorQueuesResolveNeedsYou]: (payload: unknown) => {
        resolveCalls.push(payload);
        const reply = { item: snapshot.needsYou[0]!, decision: snapshot.decisions[0]! };
        return deferResolveNeedsYou
          ? Effect.promise(() => resolveGate).pipe(Effect.as(reply))
          : Effect.succeed(reply);
      },
      [WS_METHODS.coordinatorQueuesDismissNeedsYou]: () =>
        Effect.succeed({ item: snapshot.needsYou[0]! }),
      [WS_METHODS.coordinatorQueuesOverrideDecision]: (payload: unknown) => {
        overrideCalls.push(payload);
        return Effect.succeed({ decision: snapshot.decisions[0]! });
      },
      [WS_METHODS.coordinatorQueuesResolveWait]: (payload: unknown) => {
        resolveWaitCalls.push(payload);
        return Effect.succeed({ wait: snapshot.waits[0]! });
      },
      [WS_METHODS.coordinatorQueuesRetrySteer]: () =>
        Effect.succeed({ targetKind: "needs_you" as const, item: snapshot.needsYou[0]! }),
    },
  } as unknown as RpcSession;

  const envRegistryLayer = Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const stateRef = yield* SubscriptionRef.make(connectedState);
      const sessionRef = yield* SubscriptionRef.make(Option.some(rpcSession));
      const preparedRef = yield* SubscriptionRef.make(Option.some(prepared));

      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target,
        state: stateRef,
        session: sessionRef,
        prepared: preparedRef,
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _id,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      return EnvironmentRegistry.EnvironmentRegistry.of({
        followStream,
        run,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    }),
  );

  const testRuntime = Atom.runtime(
    Layer.mergeAll(
      envRegistryLayer,
      layerRemoteHttpClient(async () => Response.json(authSession)),
    ),
  );
  const environment = createCoordinatorQueuesEnvironmentAtoms(testRuntime);
  const global = createCoordinatorQueuesGlobalAtoms({
    catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
    connectionStateAtom: () => Atom.make(AsyncResult.success(connectedState)),
    serverConfigValueAtom: () => Atom.make(null),
    globalSnapshotAtom: environment.globalSnapshotAtom,
  });
  const runtimeValue: CoordinatorQueuesRuntimeValue = { environment, global };
  const registry = AtomRegistry.make();

  return {
    registry,
    runtimeValue,
    resolveCalls,
    overrideCalls,
    resolveWaitCalls,
    releaseResolve,
    [Symbol.dispose]() {
      registry.dispose();
    },
  };
}

describe("CoordinatorQueuesPanel", () => {
  it("renders 3 tabs with live badge counts and handles atomic click-to-steer with in-flight disable", async () => {
    const envId = EnvironmentId.make("env-panel-atomic");
    const threadId = ThreadId.make("thread-panel-atomic");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: true,
      deferResolveNeedsYou: true,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByRole("button", { name: /Needs You\s*1/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Waiting For\s*2/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Made Decisions\s*2/ })).toBeVisible();

    const primaryOption = screen.getByRole("button", { name: /Use Cloudflare Worker/ });
    const secondaryOption = screen.getByRole("button", { name: /Use Fly\.io Node relay/ });
    await expect.element(primaryOption).toBeEnabled();

    await userEvent.click(primaryOption);
    await expect.element(primaryOption).toBeDisabled();
    await expect.element(secondaryOption).toBeDisabled();

    await vi.waitFor(() => {
      expect(harness.resolveCalls).toHaveLength(1);
    });
    expect(harness.resolveCalls[0]).toEqual({
      id: CoordinatorNeedsYouId.make("ny-1"),
      chosenOptionId: "opt-cf",
      steerThread: true,
    });

    harness.releaseResolve();
    await expect.element(primaryOption).toBeEnabled();
  });

  it("gates interactive actions when permissionAtom denies operating scope", async () => {
    const envId = EnvironmentId.make("env-panel-readonly");
    const threadId = ThreadId.make("thread-panel-readonly");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: false,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Choose deployment topology")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /Use Cloudflare Worker/ }))
      .toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Dismiss" })).toBeDisabled();
    await expect
      .element(
        screen.getByText("Read-only connection: operating permissions are required to respond."),
      )
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Waiting For/ }));
    await expect.element(screen.getByText("Wait for PR #29 checks")).toBeVisible();
    const resolveButton = [...screen.container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Resolve"),
    );
    expect(resolveButton?.disabled).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: /Made Decisions/ }));
    await expect.element(screen.getByText("Use segmented tabs")).toBeVisible();
    const overrideButtons = [...screen.container.querySelectorAll("button")].filter((button) =>
      button.textContent?.includes("Override & steer"),
    );
    expect(overrideButtons.length).toBeGreaterThan(0);
    expect(overrideButtons.every((button) => button.disabled)).toBe(true);
  });

  it("handles Waiting For thread links, PR links, and manual resolve", async () => {
    const envId = EnvironmentId.make("env-panel-waits");
    const threadId = ThreadId.make("thread-panel-waits");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: true,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    const openedUrls: Array<string> = [];
    const popupAnchor = {
      href: "",
      rel: "",
      click() {
        openedUrls.push(this.href);
      },
      remove() {},
    };
    const popup = {
      opener: null as unknown,
      document: {
        createElement: () => popupAnchor,
        body: { append: () => {} },
      },
    };
    using navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);
    using _windowOpenSpy = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);

    await expect.element(screen.getByRole("button", { name: /Waiting For\s*2/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Waiting For/ }));
    await expect.element(screen.getByText("Wait for PR #29 checks")).toBeVisible();
    await expect.element(screen.getByText("Wait for child build thread")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Open target thread" }));
    expect(navigateSpy).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: envId,
        threadId: TARGET_THREAD_ID,
      },
    });

    const prLink = screen.getByRole("link", { name: "Open pull request" });
    await userEvent.click(prLink);
    await vi.waitFor(() => {
      expect(openedUrls).toEqual(["https://github.com/org/repo/pull/29"]);
    });

    const waitCard = screen.container.querySelector('[data-wait-id="wait-pr"]')!;
    const resolveBtn = [...waitCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Resolve"),
    )!;
    await expect.element(resolveBtn).toBeEnabled();
    await userEvent.click(resolveBtn);
    await vi.waitFor(() => {
      expect(harness.resolveWaitCalls).toHaveLength(1);
    });
    expect(harness.resolveWaitCalls[0]).toEqual({
      id: CoordinatorWaitId.make("wait-pr"),
      status: "resolved",
      wakeOwner: true,
    });
  });

  it("supports Made Decisions Override & Steer with expectedVersion and irreversible confirmation", async () => {
    const envId = EnvironmentId.make("env-panel-decisions");
    const threadId = ThreadId.make("thread-panel-decisions");
    const threadRef: ScopedThreadRef = { environmentId: envId, threadId };
    using harness = createPanelTestHarness({
      environmentId: envId,
      threadId,
      canOperate: true,
    });

    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <CoordinatorQueuesPanel threadRef={threadRef} />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );

    await expect.element(screen.getByRole("button", { name: /Made Decisions\s*2/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Made Decisions/ }));
    await expect.element(screen.getByText("Use segmented tabs")).toBeVisible();

    // 1) Reversible decision overrides immediately with expectedVersion: 2.
    const revCard = screen.container.querySelector('[data-decision-id="dec-rev"]')!;
    const revOverrideBtn = [...revCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Override & steer"),
    )!;
    await expect.element(revOverrideBtn).toBeEnabled();
    await userEvent.click(revOverrideBtn);
    const revApplyBtn = [...revCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Apply override & steer"),
    )!;
    await userEvent.click(revApplyBtn);
    await vi.waitFor(() => {
      expect(harness.overrideCalls).toHaveLength(1);
    });
    expect(harness.overrideCalls[0]).toEqual({
      id: CoordinatorDecisionId.make("dec-rev"),
      expectedVersion: 2,
      overrideChoice: "Underline tabs",
      steerThread: true,
    });

    // 2) Irreversible decision requires confirmation dialog before calling overrideDecision with expectedVersion: 4.
    const irrevCard = screen.container.querySelector('[data-decision-id="dec-irrev"]')!;
    const irrevOverrideBtn = [...irrevCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Override & steer"),
    )!;
    await userEvent.click(irrevOverrideBtn);
    const irrevApplyBtn = [...irrevCard.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Apply override & steer"),
    )!;
    await userEvent.click(irrevApplyBtn);

    expect(harness.overrideCalls).toHaveLength(1);
    await expect.element(page.getByText("Override irreversible decision?")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Confirm override" }));
    await vi.waitFor(() => {
      expect(harness.overrideCalls).toHaveLength(2);
    });
    expect(harness.overrideCalls[1]).toEqual({
      id: CoordinatorDecisionId.make("dec-irrev"),
      expectedVersion: 4,
      overrideChoice: "Archive table",
      steerThread: true,
    });
  });
});

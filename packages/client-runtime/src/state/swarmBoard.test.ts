import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ThreadId,
  WS_METHODS,
  type SwarmBoardMember,
  type SwarmBoardMentionEdge,
  type SwarmBoardMessage,
  type SwarmBoardSnapshot,
  type SwarmBoardStreamEvent,
  type SwarmBoardSubscribeInput,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  computeMentionGraphLayout,
  createSwarmBoardAtoms,
  filterSwarmMessages,
  resolveSwarmScreenshotUrl,
  sortSwarmMembers,
  summarizeSwarmBoard,
} from "./swarmBoard.ts";

const ENVIRONMENT_ID = EnvironmentId.make("swarm-environment");
const THREAD_ID = ThreadId.make("swarm-thread");

const member = (name: string, overrides: Partial<SwarmBoardMember> = {}): SwarmBoardMember => ({
  name,
  model: "model",
  role: "worker",
  state: "waiting",
  wakeMode: "mentions",
  waitSince: 0,
  lastReadSeq: 0,
  unreadCount: 0,
  activity: "",
  activityKind: "",
  conversationId: `conv-${name}`,
  stepCount: 0,
  lastStepFailed: false,
  failureKind: null,
  failureText: "",
  postCount: 1,
  lastPostSeq: 0,
  lastPostTime: "",
  isRoleWorker: false,
  taskSummary: null,
  ...overrides,
});

const message = (
  seq: number,
  agent: string,
  text: string,
  overrides: Partial<SwarmBoardMessage> = {},
): SwarmBoardMessage => ({
  seq,
  agent,
  text,
  time: "",
  timestampMs: null,
  mentions: [],
  mentionsAll: false,
  screenshots: [],
  ...overrides,
});

const edge = (from: string, to: string, count = 1): SwarmBoardMentionEdge => ({
  from,
  to,
  count,
  direct: count,
  viaAll: 0,
});

const members = [
  member("worker-2", { state: "working", unreadCount: 2 }),
  member("coordinator", { role: "coordinator", state: "working" }),
  member("worker-1", { state: "killed", lastStepFailed: true, failureKind: "error" }),
  member("reviewer", { isRoleWorker: true, unreadCount: 1 }),
  member("narrator", { role: "narrator", postCount: 0 }),
];

const snapshot = (overrides: Partial<SwarmBoardSnapshot> = {}): SwarmBoardSnapshot => ({
  swarmId: "swarm",
  providerDriver: "antigravity",
  title: "Fix layouts",
  currentMember: "coordinator",
  headSeq: 3,
  goal: null,
  planThreads: [],
  members,
  messages: [],
  totalMessages: 0,
  edges: [],
  screenshots: [],
  etag: "etag",
  updatedAt: "2026-12-20T10:00:00.000Z",
  ...overrides,
});

describe("summarizeSwarmBoard", () => {
  it("counts members by state and sums unread posts", () => {
    expect(summarizeSwarmBoard(snapshot())).toEqual({
      totalMembers: 5,
      workingCount: 2,
      waitingCount: 2,
      killedCount: 1,
      roleWorkerCount: 1,
      unreadTotal: 3,
      hasFailure: true,
    });
    expect(summarizeSwarmBoard(null).totalMembers).toBe(0);
  });
});

describe("sortSwarmMembers", () => {
  it("orders by state, puts the coordinator first, then sorts by name", () => {
    expect(sortSwarmMembers(members).map((entry) => entry.name)).toEqual([
      "coordinator",
      "worker-2",
      "narrator",
      "reviewer",
      "worker-1",
    ]);
    expect(members[0]?.name).toBe("worker-2");
  });
});

describe("filterSwarmMessages", () => {
  const messages = [
    message(1, "coordinator", "@worker-1 fix the header", { mentions: ["worker-1"] }),
    message(2, "worker-1", "Header fixed"),
    message(3, "coordinator", "@all stand by", { mentionsAll: true }),
    message(4, "worker-2", "Footer next"),
  ];

  it("keeps a member's posts and the posts that call on it", () => {
    expect(filterSwarmMessages(messages, { agent: "worker-1" }).map((entry) => entry.seq)).toEqual([
      1, 2, 3,
    ]);
  });

  it("matches the query against text and poster, case-insensitive", () => {
    expect(filterSwarmMessages(messages, { query: " FOOTER " }).map((entry) => entry.seq)).toEqual([
      4,
    ]);
    expect(filterSwarmMessages(messages, { query: "worker-2" }).map((entry) => entry.seq)).toEqual([
      4,
    ]);
    expect(
      filterSwarmMessages(messages, { agent: "worker-1", query: "header" }).map(
        (entry) => entry.seq,
      ),
    ).toEqual([1, 2]);
    expect(filterSwarmMessages(messages, {})).toBe(messages);
  });
});

describe("resolveSwarmScreenshotUrl", () => {
  it("joins the signed path to the environment origin", () => {
    expect(resolveSwarmScreenshotUrl("https://host.example:3773/", "/api/assets/a.b/x.png")).toBe(
      "https://host.example:3773/api/assets/a.b/x.png",
    );
    expect(resolveSwarmScreenshotUrl("not a url", "/api/assets/a.b/x.png")).toBeNull();
  });
});

describe("computeMentionGraphLayout", () => {
  const edges = [
    edge("coordinator", "worker-2", 3),
    edge("worker-2", "coordinator"),
    edge("coordinator", "reviewer"),
    edge("coordinator", "missing"),
  ];
  const options = { width: 200, height: 200, padding: 40, nodeRadius: 10 };

  it("places the coordinator in the centre and the others on a ring by name", () => {
    const layout = computeMentionGraphLayout(members, edges, options);
    expect(layout.nodes.map((node) => [node.name, node.x, node.y])).toEqual([
      ["coordinator", 100, 100],
      ["narrator", 100, 40],
      ["worker-1", 151.96, 130],
      ["worker-2", 48.04, 130],
    ]);
    expect(layout.nodes[0]?.isCoordinator).toBe(true);
  });

  it("drops role workers and unknown members, and stops edges at each rim", () => {
    const layout = computeMentionGraphLayout(members, edges, options);
    expect(layout.edges.map((entry) => [entry.from, entry.to])).toEqual([
      ["coordinator", "worker-2"],
      ["worker-2", "coordinator"],
    ]);
    const [out] = layout.edges;
    expect(Math.hypot((out?.x1 ?? 0) - 100, (out?.y1 ?? 0) - 100)).toBeCloseTo(10, 1);
    expect(Math.hypot((out?.x2 ?? 0) - 48.04, (out?.y2 ?? 0) - 130)).toBeCloseTo(10, 1);
  });

  it("gives the same layout for the same input in any order", () => {
    const reversed = computeMentionGraphLayout([...members].reverse(), [...edges].reverse(), {
      ...options,
    });
    expect(reversed).toEqual(computeMentionGraphLayout(members, edges, options));
  });

  it("hides killed and inactive members on request", () => {
    const layout = computeMentionGraphLayout(members, edges, {
      ...options,
      hideKilled: true,
      hideInactive: true,
    });
    expect(layout.nodes.map((node) => node.name)).toEqual(["coordinator", "worker-2"]);
  });
});

describe("createSwarmBoardAtoms", () => {
  it.effect("follows the board stream of one thread", () =>
    Effect.gen(function* () {
      const inputs: Array<SwarmBoardSubscribeInput> = [];
      const session = {
        closed: Effect.never,
        client: {
          [WS_METHODS.swarmBoardSubscribe]: (input: SwarmBoardSubscribeInput) => {
            inputs.push(input);
            return Stream.make({ snapshot: snapshot() });
          },
        },
      } as unknown as RpcSession;
      const supervisor = {
        target: new BearerConnectionTarget({
          environmentId: ENVIRONMENT_ID,
          label: "Test",
          connectionId: "test",
        }),
        session: yield* SubscriptionRef.make(Option.some(session)),
        state: yield* SubscriptionRef.make({
          ...AVAILABLE_CONNECTION_STATE,
          phase: "connected" as const,
        }),
      } as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
      const environmentRegistry = {
        run: (_environmentId, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: (_environmentId, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry.EnvironmentRegistry["Service"];
      const atoms = createSwarmBoardAtoms(
        Atom.runtime(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry)),
      );
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (made) =>
        Effect.sync(() => made.dispose()),
      );
      const events = yield* Queue.unbounded<SwarmBoardStreamEvent>();
      const unsubscribe = registry.subscribe(
        atoms.snapshotAtom({ environmentId: ENVIRONMENT_ID, input: { threadId: THREAD_ID } }),
        (result) => {
          if (AsyncResult.isSuccess(result)) Queue.offerUnsafe(events, result.value);
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      const event = yield* Queue.take(events);
      expect(event.snapshot?.swarmId).toBe("swarm");
      expect(inputs).toEqual([{ threadId: THREAD_ID }]);
    }),
  );
});

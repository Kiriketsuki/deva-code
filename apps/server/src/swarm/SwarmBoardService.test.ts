import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type SwarmBoardSnapshot,
} from "@deva/contracts";
import { symlinksSupported } from "@deva/shared/testing/symlinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  ASSET_ROUTE_PREFIX,
  issueSwarmScreenshotUrl,
  resolveAsset,
} from "../assets/AssetAccess.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as NativeAppIconResolver from "../assets/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import {
  makeProviderThread,
  makeRun,
  makeThread,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import {
  boardMessage,
  brainPath,
  COORDINATOR,
  fingerprintTree,
  PNG_BYTES,
  WORKER_ONE,
  writeSwarm,
} from "./SwarmBoard.testkit.ts";
import * as SwarmBoardService from "./SwarmBoardService.ts";

const antigravity = ProviderDriverKind.make("antigravity");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("antigravity");
const codexInstanceId = ProviderInstanceId.make("codex");
const rootThreadId = ThreadId.make("thread-swarm-root");
const childThreadId = ThreadId.make("thread-swarm-child");
const codexThreadId = ThreadId.make("thread-codex");
const loneThreadId = ThreadId.make("thread-lone");
const subagentId = NodeId.make("subagent-swarm");
const runId = RunId.make("run-swarm");
const attemptId = RunAttemptId.make("attempt-swarm");
const rootProviderId = ProviderThreadId.make("provider-swarm-root");
const codexProviderId = ProviderThreadId.make("provider-codex");
const loneProviderId = ProviderThreadId.make("provider-lone");

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "deva-swarm-board-" }).pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layerSigner = AssetSigner.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
);
// `resolveAsset` declares the services of every asset kind, not only swarm screenshots.
const layerBase = Layer.mergeAll(
  layerConfig,
  layerSigner,
  WorkspacePaths.layer,
  NativeAppIconResolver.layer.pipe(Layer.provide(layerConfig)),
  WorkspacePreviewRevisions.layer,
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

function rootThreadEvents(
  now: DateTime.Utc,
  threadId: ThreadId,
  providerThreadId: ProviderThreadId,
  driver: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  nativeId: string,
): Array<OrchestrationV2DomainEvent> {
  const modelSelection = { instanceId: providerInstanceId, model: "model" };
  return [
    threadCreatedEvent(
      `swarm:${threadId}`,
      makeThread(threadId, now, {
        providerInstanceId,
        modelSelection,
        activeProviderThreadId: providerThreadId,
      }),
      now,
    ),
    providerThreadUpdatedEvent(
      `swarm:${providerThreadId}`,
      makeProviderThread(threadId, providerThreadId, now, {
        driver,
        providerInstanceId,
        nativeThreadRef: { driver, nativeId, strength: "strong" },
      }),
      now,
    ),
  ];
}

// A root Antigravity thread that coordinates the swarm, a provider-native child of it, a Codex
// thread with the same native id, and an Antigravity thread with no swarm.
function seedEvents(now: DateTime.Utc): Array<OrchestrationV2DomainEvent> {
  const modelSelection = { instanceId, model: "antigravity-model" };
  const parentNodeId = NodeId.make("node:swarm-root");
  return [
    ...rootThreadEvents(now, rootThreadId, rootProviderId, antigravity, instanceId, COORDINATOR),
    ...rootThreadEvents(now, codexThreadId, codexProviderId, codex, codexInstanceId, COORDINATOR),
    ...rootThreadEvents(
      now,
      loneThreadId,
      loneProviderId,
      antigravity,
      instanceId,
      "dddddddd-1111-4222-8333-444444444444",
    ),
    threadCreatedEvent(
      "swarm:child",
      makeThread(childThreadId, now, {
        providerInstanceId: instanceId,
        modelSelection,
        createdBy: "agent",
        creationSource: "provider",
        lineage: {
          parentThreadId: rootThreadId,
          relationshipToParent: "subagent",
          rootThreadId,
        },
        forkedFrom: { type: "node", nodeId: subagentId },
      }),
      now,
    ),
    runEvent(
      "swarm:run",
      "run.created",
      makeRun(rootThreadId, runId, now, {
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId: rootProviderId,
        activeAttemptId: attemptId,
      }),
      now,
    ),
    {
      id: EventId.make("swarm:attempt"),
      type: "run-attempt.created",
      threadId: rootThreadId,
      runId,
      occurredAt: now,
      payload: {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: parentNodeId,
        providerInstanceId: instanceId,
        providerThreadId: rootProviderId,
        providerTurnId: null,
        nativeThreadId: COORDINATOR,
        reason: "initial",
        status: "completed",
        startedAt: now,
        completedAt: now,
      },
    },
    {
      id: EventId.make("swarm:subagent"),
      type: "subagent.updated",
      threadId: rootThreadId,
      nodeId: subagentId,
      occurredAt: now,
      payload: {
        id: subagentId,
        threadId: rootThreadId,
        runId,
        parentNodeId,
        origin: "provider_native",
        createdBy: "agent",
        driver: antigravity,
        providerInstanceId: instanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: { driver: antigravity, nativeId: "child-task", strength: "strong" },
        title: "Swarm worker",
        prompt: "Fix the layout",
        model: null,
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    },
  ];
}

/** The canonical profile folder of the test instance, so posted paths match the reader's view. */
const canonicalProfile = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const { profile } = yield* resolveAntigravityInstanceDirectories(stateDir, instanceId);
  yield* fileSystem.makeDirectory(profile, { recursive: true });
  return yield* fileSystem.realPath(profile);
});

const writeShot = (filePath: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fileSystem.writeFile(filePath, PNG_BYTES);
  });

/** Closes the served file at once, as the HTTP route does, so Windows can replace it. */
const resolveScoped = (token: string, name: string) => Effect.scoped(resolveAsset(token, name));

const splitUrl = (relativeUrl: string) => {
  const suffix = relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
  const separator = suffix.indexOf("/");
  return { token: suffix.slice(0, separator), name: suffix.slice(separator + 1) };
};

/** Runs `body` against a seeded orchestration store and a service that counts thread reads. */
const withService = <A, E, R>(body: (reads: Ref.Ref<number>) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const reads = yield* Ref.make(0);
    const runtime = ProviderReplayHarness.layerWithRegistry(
      { name: "swarm-board-service" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
    );
    const countedThreads = Layer.effect(
      ThreadManagement.ThreadManagementService,
      Effect.map(ThreadManagement.ThreadManagementService, (threads) =>
        ThreadManagement.ThreadManagementService.of({
          ...threads,
          getThreadRecords: (...args) =>
            Ref.update(reads, (count) => count + 1).pipe(
              Effect.andThen(threads.getThreadRecords(...args)),
            ),
        }),
      ),
    ).pipe(Layer.provide(runtime));
    const layer = Layer.mergeAll(
      runtime,
      SwarmBoardService.layer.pipe(Layer.provide(Layer.mergeAll(countedThreads, layerBase))),
    );
    return yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({ events: seedEvents(now) });
      return yield* body(reads);
    }).pipe(Effect.provide(layer));
  });

/** Runs `effect` beside the orchestration services that `resolveAsset` declares. */
const inRuntime = <A, E, R>(effect: Effect.Effect<A, E, R>) => withService(() => effect);

const getSnapshot = (threadId: ThreadId) =>
  Effect.flatMap(SwarmBoardService.SwarmBoardService, (service) =>
    service.getSnapshot({ threadId }),
  ).pipe(Effect.map((result) => result.snapshot));

it.layer(layerBase)("SwarmBoardService", (it) => {
  describe("swarmBoardPollStep", () => {
    const snapshot = (etag: string) => ({ etag }) as SwarmBoardSnapshot;

    it("emits the first read and then only a changed etag", () => {
      const first = SwarmBoardService.swarmBoardPollStep(
        { first: true, etag: null, active: false },
        null,
      );
      expect(first).toEqual({ emit: true, next: { first: false, etag: null, active: false } });
      expect(SwarmBoardService.swarmBoardPollStep(first.next, null).emit).toBe(false);
      const found = SwarmBoardService.swarmBoardPollStep(first.next, snapshot("a"));
      expect(found).toEqual({ emit: true, next: { first: false, etag: "a", active: true } });
      expect(SwarmBoardService.swarmBoardPollStep(found.next, snapshot("a")).emit).toBe(false);
      expect(SwarmBoardService.swarmBoardPollStep(found.next, snapshot("b")).emit).toBe(true);
      const ended = SwarmBoardService.swarmBoardPollStep(found.next, null);
      expect(ended).toEqual({ emit: true, next: { first: false, etag: null, active: false } });
    });
  });

  describe("swarm screenshot assets", () => {
    it.effect("serves a signed screenshot only while it is the same file", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const profile = yield* canonicalProfile;
        const root = brainPath(profile, WORKER_ONE);
        const shot = brainPath(profile, WORKER_ONE, "shots", "after.png");
        yield* writeShot(shot);
        const issued = yield* issueSwarmScreenshotUrl({ allowedRoot: root, filePath: shot });
        expect(issued?.relativeUrl.startsWith(`${ASSET_ROUTE_PREFIX}/`)).toBe(true);
        const { token, name } = splitUrl(issued?.relativeUrl ?? "");
        expect(name).toBe("after.png");
        expect(yield* resolveScoped(token, name)).toMatchObject({
          kind: "file",
          path: shot,
          mimeType: "image/png",
        });
        expect(yield* resolveScoped(token, "before.png")).toBeNull();
        expect(yield* resolveScoped(`${token}x`, name)).toBeNull();

        // A replaced file has a new identity, so the old URL no longer serves it.
        const replacement = brainPath(profile, WORKER_ONE, "shots", "next.png");
        yield* writeShot(replacement);
        yield* fileSystem.rename(replacement, shot);
        expect(yield* resolveScoped(token, name)).toBeNull();

        const fresh = yield* issueSwarmScreenshotUrl({ allowedRoot: root, filePath: shot });
        const freshUrl = splitUrl(fresh?.relativeUrl ?? "");
        expect(yield* resolveScoped(freshUrl.token, freshUrl.name)).not.toBeNull();
        yield* TestClock.adjust("61 minutes");
        expect(yield* resolveScoped(freshUrl.token, freshUrl.name)).toBeNull();
      }).pipe(inRuntime),
    );

    it.effect("refuses paths outside the root, encoded paths and other file types", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* canonicalProfile;
        const root = brainPath(profile, WORKER_ONE);
        const outside = path.join(profile, "outside.png");
        const text = brainPath(profile, WORKER_ONE, "notes.txt");
        yield* writeShot(outside);
        yield* writeShot(brainPath(profile, WORKER_ONE, "a%62.png"));
        yield* fileSystem.writeFileString(text, "notes");
        for (const filePath of [
          outside,
          brainPath(profile, WORKER_ONE, "a%62.png"),
          text,
          brainPath(profile, WORKER_ONE, "missing.png"),
          `${root}${path.sep}..${path.sep}..${path.sep}outside.png`,
        ]) {
          expect(yield* issueSwarmScreenshotUrl({ allowedRoot: root, filePath })).toBeNull();
        }
        expect(yield* issueSwarmScreenshotUrl({ allowedRoot: root, filePath: root })).toBeNull();
      }),
    );

    it.effect.skipIf(!symlinksSupported)("refuses a screenshot swapped for a link", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* canonicalProfile;
        const root = brainPath(profile, WORKER_ONE);
        const shot = brainPath(profile, WORKER_ONE, "linked", "after.png");
        const secret = path.join(profile, "secret.png");
        yield* writeShot(shot);
        yield* writeShot(secret);
        const issued = yield* issueSwarmScreenshotUrl({ allowedRoot: root, filePath: shot });
        const { token, name } = splitUrl(issued?.relativeUrl ?? "");
        yield* fileSystem.remove(shot);
        yield* fileSystem.symlink(secret, shot);
        expect(yield* resolveScoped(token, name)).toBeNull();
        expect(yield* issueSwarmScreenshotUrl({ allowedRoot: root, filePath: shot })).toBeNull();
      }).pipe(inRuntime),
    );
  });

  describe("getSnapshot", () => {
    it.effect("reads the swarm a root or child Antigravity thread belongs to", () =>
      withService(() =>
        Effect.gen(function* () {
          const profile = yield* canonicalProfile;
          const shot = brainPath(profile, WORKER_ONE, "shots", "after.png");
          yield* writeShot(shot);
          yield* Effect.promise(() =>
            writeSwarm(profile, {
              board: [
                boardMessage(1, "coordinator", "@worker-1 fix the header"),
                boardMessage(2, "worker-1", `Done.\nScreenshot: ${shot} | header`),
              ],
            }),
          );
          const before = yield* Effect.promise(() => fingerprintTree(profile));

          const root = yield* getSnapshot(rootThreadId);
          expect(root).toMatchObject({
            swarmId: COORDINATOR,
            providerDriver: "antigravity",
            title: "Fix layouts",
            currentMember: "coordinator",
            totalMessages: 2,
          });
          expect(root?.screenshots).toHaveLength(1);
          const signed = root?.screenshots[0];
          expect(signed?.relativeUrl.startsWith(`${ASSET_ROUTE_PREFIX}/`)).toBe(true);
          expect(root?.messages.at(-1)?.screenshots).toEqual([signed]);
          const { token, name } = splitUrl(signed?.relativeUrl ?? "");
          expect(yield* resolveScoped(token, name)).toMatchObject({ kind: "file", path: shot });

          const child = yield* getSnapshot(childThreadId);
          expect(child).toMatchObject({ swarmId: COORDINATOR, currentMember: "coordinator" });
          // A second read reuses the minted URL, so the snapshot keeps its identity.
          expect(child?.etag).toBe(root?.etag);

          expect(yield* getSnapshot(codexThreadId)).toBeNull();
          expect(yield* getSnapshot(loneThreadId)).toBeNull();
          expect(yield* Effect.promise(() => fingerprintTree(profile))).toEqual(before);
        }),
      ),
    );
  });

  describe("subscribe", () => {
    it.effect("polls only while a client is subscribed", () =>
      withService((reads) =>
        Effect.gen(function* () {
          const profile = yield* canonicalProfile;
          yield* Effect.promise(() =>
            writeSwarm(profile, { board: [boardMessage(1, "coordinator", "start")] }),
          );
          const before = yield* Effect.promise(() => fingerprintTree(profile));
          const service = yield* SwarmBoardService.SwarmBoardService;
          yield* TestClock.adjust("1 minute");
          expect(yield* Ref.get(reads)).toBe(0);

          const events = yield* service
            .subscribe({ threadId: rootThreadId })
            .pipe(Stream.take(1), Stream.runCollect);
          expect(Array.from(events).map((event) => event.snapshot?.totalMessages)).toEqual([1]);
          const afterFirst = yield* Ref.get(reads);
          expect(afterFirst).toBeGreaterThan(0);

          yield* TestClock.adjust("1 minute");
          expect(yield* Ref.get(reads)).toBe(afterFirst);

          const none = yield* service
            .subscribe({ threadId: loneThreadId })
            .pipe(Stream.take(1), Stream.runCollect);
          expect(Array.from(none)).toEqual([{ snapshot: null }]);
          expect(yield* Effect.promise(() => fingerprintTree(profile))).toEqual(before);
        }),
      ),
    );
  });
});

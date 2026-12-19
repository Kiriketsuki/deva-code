import {
  isProviderNativeSubagentThread,
  ProviderDriverKind,
  SwarmBoardError,
  type ProviderInstanceId,
  type SwarmBoardGetInput,
  type SwarmBoardGetResult,
  type SwarmBoardScreenshot,
  type SwarmBoardSnapshot,
  type SwarmBoardStreamEvent,
  type SwarmBoardSubscribeInput,
  type ThreadId,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as AssetAccess from "../assets/AssetAccess.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import { makeSwarmFileCaches } from "./SwarmBoardFiles.ts";
import {
  readAntigravitySwarmSnapshot,
  type SwarmReaderSnapshot,
  type SwarmScreenshotSource,
} from "./SwarmBoardReader.ts";

const ACTIVE_POLL = Duration.seconds(2);
const IDLE_POLL = Duration.seconds(4);
/** A cached screenshot URL is minted again once it has less than this left. */
const URL_REFRESH_MARGIN_MS = 15 * 60 * 1000;
const URL_CACHE_LIMIT = 256;
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

/** The provider conversation a thread runs in, and the instance whose profile holds it. */
interface SwarmBoardTarget {
  readonly threadId: ThreadId;
  readonly driver: ProviderDriverKind;
  readonly providerInstanceId: ProviderInstanceId;
  readonly conversationId: string;
}

/** One provider's swarm files. A driver with no reader has no board. */
interface SwarmBoardProviderReader {
  readonly driver: ProviderDriverKind;
  readonly readSnapshot: (
    target: SwarmBoardTarget,
  ) => Effect.Effect<SwarmBoardSnapshot | null, SwarmBoardError>;
}

const isSwarmBoardError = Schema.is(SwarmBoardError);
const readFailed = (threadId: ThreadId) => (cause: unknown) =>
  new SwarmBoardError({ threadId, reason: "read_failed", cause });

export interface SwarmBoardPollState {
  readonly first: boolean;
  readonly etag: string | null;
  /** A swarm was found on the last read, so the next poll comes sooner. */
  readonly active: boolean;
}

const INITIAL_POLL_STATE: SwarmBoardPollState = { first: true, etag: null, active: false };

/** Emits the first read, then only a changed etag, which covers a swarm appearing or ending. */
export function swarmBoardPollStep(
  state: SwarmBoardPollState,
  snapshot: SwarmBoardSnapshot | null,
): { readonly emit: boolean; readonly next: SwarmBoardPollState } {
  const etag = snapshot === null ? null : snapshot.etag;
  return {
    emit: state.first || etag !== state.etag,
    next: { first: false, etag, active: snapshot !== null },
  };
}

export class SwarmBoardService extends Context.Service<
  SwarmBoardService,
  {
    readonly getSnapshot: (
      input: SwarmBoardGetInput,
    ) => Effect.Effect<SwarmBoardGetResult, SwarmBoardError>;
    /** Polls only while subscribed, and emits only when the snapshot changes. */
    readonly subscribe: (
      input: SwarmBoardSubscribeInput,
    ) => Stream.Stream<SwarmBoardStreamEvent, SwarmBoardError>;
  }
>()("deva/swarm/SwarmBoardService") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const signer = yield* AssetSigner.AssetSigner;
  const fileSystem = yield* FileSystem.FileSystem;
  const caches = makeSwarmFileCaches();
  const urls = new Map<
    string,
    { readonly stamp: string; readonly relativeUrl: string; readonly expiresAt: number }
  >();

  const resolveTarget = Effect.fn("SwarmBoardService.resolveTarget")(function* (
    threadId: ThreadId,
  ) {
    const { thread } = yield* threads.getThreadRecords(threadId, []);
    const parentThreadId = thread.lineage.parentThreadId;
    if (
      isProviderNativeSubagentThread(thread) &&
      parentThreadId !== null &&
      thread.forkedFrom?.type === "node"
    ) {
      const subagentId = thread.forkedFrom.nodeId;
      const { subagents } = yield* threads.getThreadRecords(parentThreadId, ["subagents"]);
      const subagent = subagents.find(
        (candidate) => candidate.id === subagentId && candidate.childThreadId === thread.id,
      );
      if (subagent === undefined || subagent.runId === null) return null;
      const { runs, providerThreads } = yield* threads.getThreadRecords(
        parentThreadId,
        ["runs", "providerThreads"],
        { runIds: [subagent.runId] },
      );
      const run = runs.find((candidate) => candidate.id === subagent.runId);
      const { attempts } = yield* threads.getThreadRecords(parentThreadId, ["attempts"], {
        attemptIds: run?.activeAttemptId ? [run.activeAttemptId] : [],
      });
      // The child's swarm is the one its parent's agent session coordinates.
      const conversationId =
        attempts.find((attempt) => attempt.id === run?.activeAttemptId)?.nativeThreadId ??
        providerThreads.find((candidate) => candidate.id === run?.providerThreadId)?.nativeThreadRef
          ?.nativeId;
      return conversationId
        ? {
            threadId,
            driver: subagent.driver,
            providerInstanceId: subagent.providerInstanceId,
            conversationId,
          }
        : null;
    }
    const providerThreadId = thread.activeProviderThreadId;
    if (providerThreadId === null) return null;
    const { providerThreads } = yield* threads.getThreadRecords(threadId, ["providerThreads"], {
      providerThreadIds: [providerThreadId],
    });
    const providerThread = providerThreads.find((candidate) => candidate.id === providerThreadId);
    const conversationId = providerThread?.nativeThreadRef?.nativeId;
    return providerThread !== undefined && conversationId
      ? {
          threadId,
          driver: providerThread.driver,
          providerInstanceId: providerThread.providerInstanceId,
          conversationId,
        }
      : null;
  });

  const signedScreenshot = Effect.fn("SwarmBoardService.signedScreenshot")(function* (
    source: SwarmScreenshotSource,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const stamp = `${source.allowedRoot}\0${source.stamp.dev}:${source.stamp.ino}:${source.stamp.size}:${source.stamp.mtimeMs}`;
    const cached = urls.get(source.filePath);
    if (cached?.stamp === stamp && cached.expiresAt - now > URL_REFRESH_MARGIN_MS) return cached;
    const issued = yield* AssetAccess.issueSwarmScreenshotUrl({
      allowedRoot: source.allowedRoot,
      filePath: source.filePath,
    });
    urls.delete(source.filePath);
    if (issued === null) return null;
    urls.set(source.filePath, { stamp, ...issued });
    if (urls.size > URL_CACHE_LIMIT) {
      const oldest = urls.keys().next().value;
      if (oldest !== undefined) urls.delete(oldest);
    }
    return { stamp, ...issued };
  });

  const toSnapshot = Effect.fn("SwarmBoardService.toSnapshot")(function* (
    read: SwarmReaderSnapshot,
  ) {
    const screenshots: Array<SwarmBoardScreenshot> = [];
    let newestExpiry = 0;
    for (const source of read.screenshots) {
      const signed = yield* signedScreenshot(source);
      if (signed === null) continue;
      newestExpiry = Math.max(newestExpiry, signed.expiresAt);
      screenshots.push({
        id: source.id,
        seq: source.seq,
        agent: source.agent,
        caption: source.caption,
        fileName: path.basename(source.filePath),
        relativeUrl: signed.relativeUrl,
        time: source.time,
      });
    }
    const byPostedPath = new Map(
      read.screenshots.flatMap((source) => {
        const shot = screenshots.find((candidate) => candidate.id === source.id);
        return shot === undefined ? [] : [[source.postedPath, shot] as const];
      }),
    );
    return {
      swarmId: read.swarmId,
      providerDriver: ANTIGRAVITY_DRIVER,
      title: read.title,
      currentMember: read.currentMember,
      headSeq: read.headSeq,
      goal: read.goal,
      planThreads: read.planThreads,
      members: read.members,
      messages: read.messages.map(({ screenshotPaths, ...message }) => ({
        ...message,
        screenshots: screenshotPaths.flatMap((posted) => byPostedPath.get(posted) ?? []),
      })),
      totalMessages: read.totalMessages,
      edges: read.edges,
      screenshots,
      // Re-minted URLs change the snapshot, so their expiry is part of its identity.
      etag: newestExpiry === 0 ? read.etag : `${read.etag}.${newestExpiry}`,
      updatedAt: DateTime.formatIso(DateTime.makeUnsafe(read.updatedAtMs)),
    } satisfies SwarmBoardSnapshot;
  });

  const antigravityReader: SwarmBoardProviderReader = {
    driver: ANTIGRAVITY_DRIVER,
    readSnapshot: Effect.fn("SwarmBoardService.readAntigravity")(function* (target) {
      const directories = yield* resolveAntigravityInstanceDirectories(
        stateDir,
        target.providerInstanceId,
      ).pipe(Effect.provideService(Digest.Digest, digest), Effect.provideService(Path.Path, path));
      const nowMs = yield* Clock.currentTimeMillis;
      const read = yield* Effect.tryPromise({
        try: () =>
          readAntigravitySwarmSnapshot(caches, {
            profileDirectory: directories.profile,
            conversationId: target.conversationId,
            nowMs,
          }),
        catch: readFailed(target.threadId),
      });
      return read === null
        ? null
        : yield* toSnapshot(read).pipe(
            Effect.provideService(AssetSigner.AssetSigner, signer),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          );
    }),
  };
  const readers: ReadonlyArray<SwarmBoardProviderReader> = [antigravityReader];

  const readSnapshot = Effect.fn("SwarmBoardService.readSnapshot")(
    function* (threadId: ThreadId) {
      yield* Effect.annotateCurrentSpan({ "swarm_board.thread_id": threadId });
      const target = yield* resolveTarget(threadId);
      if (target === null) return null;
      const reader = readers.find((candidate) => candidate.driver === target.driver);
      return reader === undefined ? null : yield* reader.readSnapshot(target);
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.mapError((failure) =>
          isSwarmBoardError(failure) ? failure : readFailed(threadId)(failure),
        ),
      ),
  );

  const getSnapshot: SwarmBoardService["Service"]["getSnapshot"] = Effect.fn(
    "SwarmBoardService.getSnapshot",
  )(function* (input) {
    return { snapshot: yield* readSnapshot(input.threadId) };
  });

  const subscribe: SwarmBoardService["Service"]["subscribe"] = (input) =>
    Stream.paginate(
      { ...INITIAL_POLL_STATE, failedLogged: false },
      Effect.fnUntraced(function* (state) {
        if (!state.first) yield* Effect.sleep(state.active ? ACTIVE_POLL : IDLE_POLL);
        // Only the first read may fail the stream; later failures keep the last snapshot.
        const read = state.first
          ? Option.some(yield* readSnapshot(input.threadId))
          : yield* readSnapshot(input.threadId).pipe(
              Effect.asSome,
              Effect.tapError((error) =>
                state.failedLogged
                  ? Effect.void
                  : Effect.logWarning("Swarm board poll failed.", {
                      threadId: input.threadId,
                      error,
                    }),
              ),
              Effect.orElseSucceed(() => Option.none<SwarmBoardSnapshot | null>()),
            );
        if (Option.isNone(read)) {
          return [[], Option.some({ ...state, failedLogged: true })] as const;
        }
        const step = swarmBoardPollStep(state, read.value);
        return [
          step.emit ? [{ snapshot: read.value }] : [],
          Option.some({ ...step.next, failedLogged: false }),
        ] as const;
      }),
    );

  return SwarmBoardService.of({ getSnapshot, subscribe });
});

export const layer = Layer.effect(SwarmBoardService, make);

import {
  CommandId,
  type OrchestrationV2ThreadShell,
  type PullRequestState,
  type PullRequestWatchUntil,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as PullRequestSyncReactor from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import * as PullRequestWatchReactor from "../../../orchestration-v2/PullRequestWatchReactor.ts";
import * as PullRequestWatchService from "../../../pullRequest/PullRequestWatchService.ts";
import { resolveTarget, type ResolvedTarget } from "../../../pullRequest/pullRequestTarget.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import {
  normalizeThreadPullRequestKey,
  resolveThreadPullRequestChains,
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../../../sourceControl/threadPullRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { threadNotFound } from "../../threadAccess.ts";
import {
  type ListThreadPullRequestsResult,
  PullRequestBatchConflictError,
  PullRequestLinkFailedError,
  PullRequestUnlinkFailedError,
  PullRequestListFailedError,
  type PullRequestTargetInput,
  PullRequestThreadRequiredError,
  PullRequestsToolkit,
  type ThreadPullRequestEntry,
  alreadyEndedWatchNext,
  CHECKS_ALREADY_PASSED_WATCH_NEXT,
  snoozedUnwatchNext,
  CHILD_PULL_REQUEST_REPORT_NEXT,
} from "./tools.ts";

function entryOf(
  link: ThreadPullRequestLink,
  chains: ReturnType<typeof resolveThreadPullRequestChains>,
): ThreadPullRequestEntry {
  const key = threadPullRequestKeyOf(link);
  let stack: ThreadPullRequestEntry["stack"] = null;
  for (const chain of chains) {
    if (chain.layers.length < 2) continue;
    const index = chain.layers.findIndex((layer) => threadPullRequestKeyOf(layer) === key);
    if (index !== -1) {
      stack = { kind: chain.kind, position: chain.depths[index]! + 1, size: chain.layers.length };
      break;
    }
  }
  return {
    host: normalizeThreadPullRequestKey(link).host,
    repository: link.repository,
    number: link.number,
    url: link.url,
    source: link.source,
    watching: link.watch !== undefined,
    state: link.snapshot?.state ?? null,
    title: link.snapshot?.title ?? null,
    headBranch: link.snapshot?.headBranch ?? null,
    baseBranch: link.snapshot?.baseBranch ?? null,
    isDraft: link.snapshot?.isDraft ?? null,
    stack,
  };
}

const PULL_REQUEST_LIST_PAGE_SIZE = 50;

// A total order that survives unlinking: the cursor names a position, not an index, so removing
// PRs already returned cannot skip later ones. PRs linked in one call share `linkedAt`.
function pullRequestListPosition(link: ThreadPullRequestLink): string {
  return [link.linkedAt, link.host, link.repository, String(link.number).padStart(10, "0")].join(
    " ",
  );
}

function listThreadPullRequests(
  thread: Pick<OrchestrationV2ThreadShell, "pullRequests">,
  cursor?: string,
  states?: ReadonlyArray<PullRequestState>,
): ListThreadPullRequestsResult {
  const chains = resolveThreadPullRequestChains(thread.pullRequests ?? []);
  const after = visibleThreadPullRequests(thread.pullRequests ?? [])
    // An empty list is no filter: clients that fill every optional field send `[]`.
    .filter(
      (link) =>
        states === undefined ||
        states.length === 0 ||
        states.includes(link.snapshot?.state ?? "open"),
    )
    .map((link) => ({ link, position: pullRequestListPosition(link) }))
    .filter(({ position }) => cursor === undefined || position > cursor)
    .toSorted((left, right) => (left.position < right.position ? -1 : 1));
  const page = after.slice(0, PULL_REQUEST_LIST_PAGE_SIZE);
  const pageKeys = new Set(page.map(({ link }) => threadPullRequestKeyOf(link)));
  return {
    pullRequests: page.map(({ link }) => entryOf(link, chains)),
    // Stacks with a pull request on this page, whole.
    chains: chains
      .filter((chain) => chain.layers.some((layer) => pageKeys.has(threadPullRequestKeyOf(layer))))
      .map((chain) => ({
        kind: chain.kind,
        numbers: chain.layers.map((layer) => layer.number),
      })),
    nextCursor: after.length > page.length ? page.at(-1)!.position : null,
  };
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const watches = yield* PullRequestWatchService.PullRequestWatchService;
  const watchReactor = yield* PullRequestWatchReactor.PullRequestWatchReactor;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const pullRequestSync = yield* PullRequestSyncReactor.PullRequestSyncReactor;
  const random = yield* SecureRandom.SecureRandom;

  const commandId = (tag: string, threadId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:${tag}:${threadId}:${uuid}`)),
    );

  const requireThread = Effect.fn("PullRequestsToolkit.requireThread")(function* (
    Failure:
      | typeof PullRequestLinkFailedError
      | typeof PullRequestUnlinkFailedError
      | typeof PullRequestListFailedError,
    requested: ThreadId | undefined,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const threadId = requested ?? scope.thread?.threadId;
    if (threadId === undefined) {
      return yield* new PullRequestThreadRequiredError();
    }
    const thread = yield* engine.getThreadShell(threadId).pipe(
      Effect.map(Option.fromNullishOr),
      Effect.mapError((cause) => new Failure({ cause })),
    );
    if (Option.isNone(thread) || thread.value.deletedAt !== null) {
      return yield* threadNotFound(engine, scope, threadId, `Thread ${threadId} was not found.`);
    }
    return thread.value;
  });

  const projectOf = (
    thread: OrchestrationV2ThreadShell,
    Failure: typeof PullRequestLinkFailedError | typeof PullRequestUnlinkFailedError,
  ) =>
    pullRequests
      .addressedProject(thread.projectId)
      .pipe(Effect.mapError((cause) => new Failure({ cause })));

  const dispatchFailure =
    (Failure: typeof PullRequestLinkFailedError | typeof PullRequestUnlinkFailedError) =>
    <E>(
      cause: Cause.Cause<E>,
    ): Effect.Effect<never, PullRequestLinkFailedError | PullRequestUnlinkFailedError> =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause as Cause.Cause<never>)
        : Effect.fail(new Failure({ cause }));

  // The domain service owns the registration span.
  const setWatching = Effect.fnUntraced(function* (
    input: PullRequestTargetInput & { readonly until?: PullRequestWatchUntil | undefined },
    watching: boolean,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const threadId = input.threadId ?? scope.thread?.threadId;
    if (threadId === undefined) return yield* new PullRequestThreadRequiredError();
    return yield* watches
      .setWatching({ threadId, target: input, watching, until: input.until })
      .pipe(
        Effect.map((result) =>
          result.state !== undefined
            ? { ...result, next: alreadyEndedWatchNext(result.state) }
            : result.checksState === "passing"
              ? { ...result, next: CHECKS_ALREADY_PASSED_WATCH_NEXT }
              : result.snoozedUntil !== undefined
                ? { ...result, next: snoozedUnwatchNext(result.snoozedUntil) }
                : result,
        ),
        Effect.catchTags({
          PullRequestWatchThreadNotFoundError: (error) =>
            threadNotFound(engine, scope, error.threadId, error.message),
        }),
      );
  });
  const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
    handle: (params: P) => Effect.Effect<A, E, R>,
  ) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);
  // A batch argument names its PRs on its own, so a single-PR target beside it is a mistake.
  const singleTargetGiven = (input: PullRequestTargetInput) =>
    input.url !== undefined || input.repository !== undefined || input.number !== undefined;

  const linkOne = Effect.fn("PullRequestsToolkit.linkOne")(function* (
    thread: OrchestrationV2ThreadShell,
    input: PullRequestTargetInput,
    next: { readonly next?: string },
  ) {
    const project = yield* projectOf(thread, PullRequestLinkFailedError);
    const target = yield* resolveTarget(input, project);
    const existing = threadPullRequestsOf(thread).find((link) =>
      threadPullRequestKeysEqual(link, target),
    );
    if (existing && existing.source !== "stack-dismissed") {
      // The sweep skips settled threads, so a relink is how an agent refreshes a stale state.
      yield* pullRequestSync.requestSync(target);
      return { ...target, alreadyLinked: true, ...next };
    }
    const alreadyLinked = yield* engine
      .dispatch({
        type: "thread.pull-request.link",
        commandId: yield* commandId("mcp-pr-link", thread.id),
        threadId: thread.id,
        host: target.host,
        repository: target.repository,
        number: target.number,
        url: target.url,
        source: "agent",
      })
      .pipe(Effect.as(false), Effect.catchCause(dispatchFailure(PullRequestLinkFailedError)));
    return { ...target, alreadyLinked, ...next };
  });

  const linkMany = Effect.fn("PullRequestsToolkit.linkMany")(function* (
    thread: OrchestrationV2ThreadShell,
    urls: ReadonlyArray<string>,
    next: { readonly next?: string },
  ) {
    const targets: Array<ResolvedTarget> = [];
    const invalidUrls: Array<string> = [];
    for (const url of urls) {
      const target = yield* resolveTarget({ url }, undefined).pipe(Effect.option);
      if (Option.isNone(target)) invalidUrls.push(url);
      else if (!targets.some((seen) => threadPullRequestKeysEqual(seen, target.value)))
        targets.push(target.value);
    }
    const links = threadPullRequestsOf(thread);
    const isLinked = (target: ResolvedTarget) =>
      links.some(
        (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
      );
    const fresh = targets.filter((target) => !isLinked(target));
    const alreadyLinked = targets.filter(isLinked);
    yield* Effect.forEach(fresh, (target) =>
      Effect.gen(function* () {
        yield* engine.dispatch({
          type: "thread.pull-request.link",
          commandId: yield* commandId("mcp-pr-link", thread.id),
          threadId: thread.id,
          host: target.host,
          repository: target.repository,
          number: target.number,
          url: target.url,
          source: "agent",
        });
      }).pipe(Effect.catchCause(dispatchFailure(PullRequestLinkFailedError))),
    );
    yield* Effect.forEach(alreadyLinked, pullRequestSync.requestSync, { discard: true });
    const byRepository = (prs: ReadonlyArray<ResolvedTarget>) =>
      [...Map.groupBy(prs, (pr) => `${pr.host}/${pr.repository}`).values()].map((group) => ({
        host: group[0]!.host,
        repository: group[0]!.repository,
        numbers: group.map((pr) => pr.number),
      }));
    return {
      linked: byRepository(fresh),
      alreadyLinked: byRepository(alreadyLinked),
      linkedCount: targets.length,
      ...(invalidUrls.length > 0 ? { invalidUrls } : {}),
      ...next,
    };
  });

  const unlinkOne = Effect.fn("PullRequestsToolkit.unlinkOne")(function* (
    thread: OrchestrationV2ThreadShell,
    input: PullRequestTargetInput,
  ) {
    const project = yield* projectOf(thread, PullRequestUnlinkFailedError);
    const target = yield* resolveTarget(input, project);
    const identity = {
      host: target.host,
      repository: target.repository,
      number: target.number,
    };
    if (
      !threadPullRequestsOf(thread).some(
        (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
      )
    )
      return { ...identity, wasLinked: false };
    const wasLinked = yield* engine
      .dispatch({
        type: "thread.pull-request.unlink",
        commandId: yield* commandId("mcp-pr-unlink", thread.id),
        threadId: thread.id,
        ...identity,
      })
      .pipe(Effect.as(true), Effect.catchCause(dispatchFailure(PullRequestUnlinkFailedError)));
    return { ...identity, wasLinked };
  });

  const unlinkByState = Effect.fn("PullRequestsToolkit.unlinkByState")(function* (
    thread: OrchestrationV2ThreadShell,
    states: ReadonlyArray<PullRequestState>,
  ) {
    const visible = visibleThreadPullRequests(threadPullRequestsOf(thread));
    const matching = visible.flatMap((link) => {
      const state = link.snapshot?.state;
      return state !== undefined && states.includes(state)
        ? [{ ...normalizeThreadPullRequestKey(link), state }]
        : [];
    });
    yield* Effect.forEach(matching, ({ host, repository, number }) =>
      Effect.gen(function* () {
        yield* engine.dispatch({
          type: "thread.pull-request.unlink",
          commandId: yield* commandId("mcp-pr-unlink", thread.id),
          threadId: thread.id,
          host,
          repository,
          number,
        });
      }).pipe(Effect.catchCause(dispatchFailure(PullRequestUnlinkFailedError))),
    );
    // Numbers grouped by repository and state keep a large batch's result small.
    const groups = Map.groupBy(matching, (pr) => `${pr.host}/${pr.repository}/${pr.state}`);
    return {
      unlinked: [...groups.values()].map((prs) => ({
        host: prs[0]!.host,
        repository: prs[0]!.repository,
        state: prs[0]!.state,
        numbers: prs.map((pr) => pr.number),
      })),
      unlinkedCount: matching.length,
      remaining: visible.length - matching.length,
    };
  });

  return {
    link_pull_request: writesThread((input) =>
      Effect.gen(function* () {
        if (input.urls !== undefined && singleTargetGiven(input)) {
          return yield* new PullRequestBatchConflictError({ batch: "urls" });
        }
        const thread = yield* requireThread(PullRequestLinkFailedError, input.threadId);
        const next =
          thread.lineage.relationshipToParent === "subagent"
            ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
            : {};
        return input.urls === undefined
          ? yield* linkOne(thread, input, next)
          : yield* linkMany(thread, input.urls, next);
      }),
    ),
    unlink_pull_request: writesThread((input) =>
      Effect.gen(function* () {
        if (input.states !== undefined && singleTargetGiven(input)) {
          return yield* new PullRequestBatchConflictError({ batch: "states" });
        }
        const thread = yield* requireThread(PullRequestUnlinkFailedError, input.threadId);
        return input.states === undefined
          ? yield* unlinkOne(thread, input)
          : yield* unlinkByState(thread, input.states);
      }),
    ),
    list_thread_pull_requests: McpToolAccess.reads((input) =>
      requireThread(PullRequestListFailedError, input.threadId).pipe(
        Effect.map((thread) => listThreadPullRequests(thread, input.cursor, input.states)),
      ),
    ),
    watch_pull_request: writesThread((input) => setWatching(input, true)),
    unwatch_pull_request: writesThread((input) => setWatching(input, false)),
    deva_pr_watch_refresh: writesThread((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
        const targetThreadId =
          input.threadId ??
          (input.host === undefined &&
          input.repository === undefined &&
          input.number === undefined &&
          input.projectId === undefined
            ? scope.thread?.threadId
            : undefined);
        return yield* watchReactor.refreshWatch({
          ...input,
          ...(targetThreadId === undefined ? {} : { threadId: targetThreadId }),
        });
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof PullRequestsToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(PullRequestsToolkit, make);

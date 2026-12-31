import type {
  BotError,
  ModelSelection,
  OrchestrationV2ProviderThread,
  ThreadId,
} from "@deva/contracts";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import { modelSelectionsEqual } from "@deva/shared/model";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as BotComputer from "./BotComputer.ts";
import * as BotMemoryControls from "./BotMemoryControls.ts";
import * as BotProviderHost from "./BotProviderHost.ts";
import * as BotRunAuthority from "./BotRunAuthority.ts";
import * as BotStore from "./BotStore.ts";
import { bounded, digest, failure } from "./botMemoryViews.ts";

type ResolveOperator = (
  grant: BotRunAuthority.Grant,
) => Effect.Effect<AuthenticatedSession | undefined, BotError>;
type Runtime = ProviderAdapter.ProviderAdapterSessionRuntime;
type Policy = ProviderAdapter.ProviderAdapterRuntimePolicy;

const make = Effect.fn("BotProviderSessions.make")(function* (operator: ResolveOperator) {
  const sql = yield* SqlClient.SqlClient;
  const authority = yield* BotRunAuthority.make();
  const computers = yield* BotComputer.BotComputer;
  const memory = yield* BotMemoryControls.BotMemoryControls;
  const store = yield* BotStore.BotStore;

  const bind = Effect.fn("BotProviderSessions.bind")(function* (
    threadId: ThreadId,
    attempt: BotRunAuthority.Attempt,
    selection: ModelSelection,
  ) {
    const resolve = Effect.fn("BotProviderSessions.resolve")(function* () {
      const grant = yield* BotRunAuthority.admission;
      if (
        !grant ||
        grant.threadId !== threadId ||
        grant.context.ref.homeEnvironmentId !== store.home
      )
        return yield* failure("source_denied");
      const { definition } = yield* store.get(grant.context.ref.botId, grant.context.revision);
      if (!modelSelectionsEqual(selection, definition.route.primary))
        return yield* failure("policy_changed");
      const target = yield* computers.acquire(grant, attempt, definition);
      const session = yield* operator(grant);
      if (!session) return yield* failure("source_denied");
      const { openSession: _open, ...assignment } = target;
      return {
        grant,
        target,
        session,
        stamp: digest([grant, definition.resources, assignment, session.sessionId]),
      };
    });
    const initial = yield* authority.withAttempt(threadId, attempt, resolve(), "launch");
    const { grant, target, stamp } = initial;
    const view = yield* memory.openView(initial.session, grant.context.invocationId, grant.context);
    let valid = true;
    const fence = Effect.fn("BotProviderSessions.fence")(function* () {
      if (!valid || (yield* resolve()).stamp !== stamp) return yield* failure("policy_changed");
      yield* view.validateFence();
    });
    const invalidate = Effect.sync(() => {
      valid = false;
    });
    const validateFence = () =>
      authority.withAttempt(threadId, attempt, fence(), "launch").pipe(
        Effect.mapError(bounded),
        Effect.tapError(() => invalidate),
      );
    const validate = Effect.fn("BotProviderSessions.validate")(
      function* () {
        if (!valid) return yield* failure("policy_changed");
        yield* view.validate();
        yield* sql.withTransaction(validateFence());
      },
      Effect.mapError(bounded),
      Effect.tapError(() => invalidate),
    );
    const checked = <A>(effect: Effect.Effect<A, BotError>) =>
      authority
        .withAttempt(
          threadId,
          attempt,
          validate().pipe(
            Effect.andThen(effect),
            Effect.tap(() => validate()),
          ),
          "launch",
        )
        .pipe(
          Effect.mapError(bounded),
          Effect.tapError(() => invalidate),
        );
    const host = yield* BotProviderHost.make(view, selection.instanceId, checked);
    const driver = target.profile.driver;
    const suppression: Readonly<Record<string, false | "1">> =
      driver === "claudeAgent"
        ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }
        : driver === "codex"
          ? {
              "features.memories": false,
              "memories.use_memories": false,
              "memories.generate_memories": false,
            }
          : {};
    const matches = (model: ModelSelection, policy: Policy) =>
      modelSelectionsEqual(model, selection) &&
      policy.runtimeMode === "approval-required" &&
      policy.interactionMode === grant.limit.interactionMode;

    let opened = false;
    const openSession = Effect.fn("BotProviderSessions.openSession")(function* (
      input: ProviderAdapter.ProviderAdapterOpenSessionInput,
    ) {
      const { providerSessionId } = input;
      const error = (cause: unknown) =>
        new ProviderAdapter.ProviderAdapterOpenSessionError({ driver, providerSessionId, cause });
      const denied = Effect.fail(error("Private session unavailable."));
      if (
        opened ||
        input.threadId !== threadId ||
        !matches(input.modelSelection, input.runtimePolicy) ||
        input.resumeFromSession ||
        input.initialNativeThreadId ||
        input.initialProviderItemIdentityVersion
      )
        return yield* denied;
      opened = true;
      yield* Effect.addFinalizer(() => invalidate);
      const runtimePolicy = {
        runtimeMode: "approval-required",
        maxRuntimeMode: "approval-required",
        interactionMode: grant.limit.interactionMode,
        cwd: target.computer.kind === "host" ? input.runtimePolicy.cwd : null,
      } satisfies Policy;
      const guarded = <A, R>(action: Effect.Effect<A, ProviderAdapter.ProviderAdapterError, R>) =>
        authority
          .withAttempt(
            threadId,
            attempt,
            validate().pipe(
              Effect.andThen(action),
              Effect.tap(() => validate()),
              Effect.provideService(BotProviderHost.current, { ...attempt, threadId, host }),
            ),
            "launch",
          )
          .pipe(
            Effect.mapError(error),
            Effect.tapError(() => invalidate),
          );
      const contextIndex = yield* host.getKiokuMemoryContext().pipe(Effect.mapError(error));
      const runtime = yield* guarded(
        Effect.suspend(() =>
          target.openSession({
            threadId,
            providerSessionId,
            modelSelection: selection,
            runtimePolicy,
            host,
            contextIndex,
            standingAuthority: "ask-first",
            suppression,
            backgroundCompaction: Effect.succeed(false),
            handheldCompaction: Effect.succeed(false),
            promptSuggestions: Effect.succeed(false),
          }),
        ),
      );
      const session = runtime.providerSession;
      const matchesSession = (row: Runtime["providerSession"]) =>
        row.id === providerSessionId &&
        row.driver === driver &&
        row.providerInstanceId === selection.instanceId &&
        row.model === selection.model;
      if (
        runtime.driver !== driver ||
        runtime.instanceId !== selection.instanceId ||
        runtime.providerSessionId !== providerSessionId ||
        !matchesSession(session)
      )
        return yield* denied;

      let loaded: OrchestrationV2ProviderThread | undefined;
      const owns = (row: OrchestrationV2ProviderThread) =>
        row.appThreadId === threadId &&
        row.providerSessionId === providerSessionId &&
        row.providerInstanceId === selection.instanceId &&
        row.driver === driver;
      const same = (row: OrchestrationV2ProviderThread) =>
        owns(row) &&
        loaded?.id === row.id &&
        digest(row.nativeThreadRef) === digest(loaded.nativeThreadRef);
      const turn = (
        send: Runtime["startTurn"] | undefined,
        value: ProviderAdapter.ProviderAdapterTurnInput,
      ) =>
        !send ||
        value.threadId !== threadId ||
        value.runId !== attempt.runId ||
        value.attemptId !== attempt.attemptId ||
        value.message.messageId !== grant.messageId ||
        value.message.attachments.length ||
        value.appThread.id !== threadId ||
        value.appThread.projectId !== grant.context.target.projectId ||
        !same(value.providerThread) ||
        !matches(value.modelSelection, value.runtimePolicy) ||
        value.resume ||
        value.inlineContextLength ||
        value.restartContinuationOfRunId ||
        value.message.text.trimStart().startsWith("/")
          ? denied
          : guarded(
              Effect.suspend(() => {
                const { appContext: _context, threadConstitution: _constitution, ...turn } = value;
                return send({ ...turn, runtimePolicy });
              }),
            );
      // Never forward optional adapter capabilities, inherited MCP servers or native history.
      return {
        instanceId: selection.instanceId,
        driver,
        providerSessionId,
        providerSession: session,
        canResumeAfterRestart: false,
        events: runtime.events.pipe(
          Stream.tap((event) => {
            if (
              event.type === "thread_model_selection.updated" ||
              (event.type === "provider_session.updated" &&
                !matchesSession(event.providerSession)) ||
              (event.type === "provider_turn.updated" &&
                event.providerTurn.model !== undefined &&
                event.providerTurn.model !== selection.model)
            )
              return invalidate.pipe(Effect.andThen(denied));
            if (event.type === "turn.terminal" || event.type === "message.updated")
              return validate().pipe(Effect.mapError(error));
            return Effect.void;
          }),
        ),
        ensureThread: (value) => {
          if (
            value.threadId !== threadId ||
            !matches(value.modelSelection, value.runtimePolicy) ||
            value.providerSessionId !== providerSessionId ||
            !value.existingProviderThread ||
            !owns(value.existingProviderThread) ||
            value.existingProviderThread.nativeThreadRef
          )
            return denied;
          return guarded(
            Effect.suspend(() =>
              runtime.ensureThread({
                ...value,
                runtimePolicy,
                forceNewNativeThread: true,
              }),
            ),
          ).pipe(
            Effect.flatMap((row) => {
              if (!owns(row) || row.id !== value.existingProviderThread?.id) return denied;
              loaded = row;
              return Effect.succeed(row);
            }),
          );
        },
        resumeThread: (value) =>
          !same(value.providerThread) ||
          (value.threadId && value.threadId !== threadId) ||
          !matches(value.modelSelection ?? selection, value.runtimePolicy ?? runtimePolicy) ||
          value.importedNativeSession ||
          value.restartContinuationRunId
            ? denied
            : guarded(
                Effect.suspend(() =>
                  runtime.resumeThread({
                    providerThread: value.providerThread,
                    threadId,
                    modelSelection: selection,
                    runtimePolicy,
                  }),
                ),
              ).pipe(Effect.filterOrElse(same, () => denied)),
        startTurn: (value) => turn(runtime.startTurn, value),
        compactThread: (value) => turn(runtime.compactThread, value),
        interruptTurn: (value) =>
          same(value.providerThread) ? runtime.interruptTurn(value) : denied,
        steerTurn: () => denied,
        respondToRuntimeRequest: () => denied,
        readThreadSnapshot: () => denied,
        rollbackThread: () => denied,
        forkThread: () => denied,
      } satisfies Runtime;
    });
    return {
      threadId,
      driver,
      validate,
      openSession,
      host,
      memoryUsed: () => checked(view.memoryUsed()),
      validateFence,
    };
  }, Effect.mapError(bounded));
  return { bind };
});

export class BotProviderSessions extends Context.Service<
  BotProviderSessions,
  Effect.Success<ReturnType<typeof make>>
>()("deva/bots/BotProviderSessions") {}
export type Binding = Effect.Success<ReturnType<BotProviderSessions["Service"]["bind"]>>;
export const layer = (operator: ResolveOperator) =>
  Layer.effect(BotProviderSessions, make(operator));

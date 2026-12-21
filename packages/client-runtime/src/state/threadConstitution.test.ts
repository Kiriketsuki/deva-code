import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  summarizeThreadConstitution,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type ThreadConstitution,
  type ThreadConstitutionGetInput,
  type ThreadConstitutionGetResult,
  type ThreadConstitutionUpdateInput,
  type ThreadConstitutionUpdateResult,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { scopeThreadRef } from "../environment/index.ts";
import { startThreadTurn } from "../operations/commands.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { presentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import {
  answererAction,
  buildConstitutionPatch,
  constitutionDraftFrom,
  derivePersistentPromptPreview,
  isConstitutionDraftDirty,
  isRoleSelectionChanged,
  shouldFetchThreadConstitution,
  createThreadConstitutionEnvironmentAtoms,
  isThreadConstitutionRevisionConflictError,
  resolveThreadConstitutionSummary,
} from "./threadConstitution.ts";

const ENVIRONMENT_ID = EnvironmentId.make("env-constitution");
const THREAD_ID = ThreadId.make("thread-constitution");
const THREAD_REF = scopeThreadRef(ENVIRONMENT_ID, THREAD_ID);

const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Constitution test environment",
  httpBaseUrl: "https://constitution.example.test",
  wsBaseUrl: "wss://constitution.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://constitution.example.test",
  socketUrl: "wss://constitution.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};

function makeConstitution(overrides: Partial<ThreadConstitution> = {}): ThreadConstitution {
  return {
    threadId: THREAD_ID,
    threadRole: "worker",
    stakeholders: [],
    mainMergeGrant: null,
    promptSnapshot: "",
    promptRevision: NonNegativeInt.make(0),
    promptSourceHash: "",
    threadDoc: "Always write tests first.",
    revision: NonNegativeInt.make(1),
    updatedAt: IsoDateTime.make("2026-12-19T00:00:00.000Z"),
    ...overrides,
  };
}

function makeSessionState(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };
}

const makeHarness = Effect.fn("TestThreadConstitution.makeHarness")(function* (options: {
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly onGet?: (
    input: ThreadConstitutionGetInput,
  ) => Effect.Effect<ThreadConstitutionGetResult, Error>;
  readonly onUpdate?: (
    input: ThreadConstitutionUpdateInput,
  ) => Effect.Effect<ThreadConstitutionUpdateResult, Error>;
  readonly onLaunchThread?: (payload: unknown) => Effect.Effect<{ sequence: number }, Error>;
}) {
  const rpcSession = {
    closed: Effect.never,
    client: {
      [WS_METHODS.threadConstitutionGet]: (input: ThreadConstitutionGetInput) =>
        options.onGet?.(input) ??
        Effect.succeed({ constitution: makeConstitution() } satisfies ThreadConstitutionGetResult),
      [WS_METHODS.threadConstitutionUpdate]: (input: ThreadConstitutionUpdateInput) =>
        options.onUpdate?.(input) ??
        Effect.succeed({
          constitution: makeConstitution({
            threadRole: input.threadRole ?? "worker",
            threadDoc: input.threadDoc ?? "",
            revision: NonNegativeInt.make((input.expectedRevision ?? 0) + 1),
          }),
        } satisfies ThreadConstitutionUpdateResult),
      [WS_METHODS.threadConstitutionSyncDefault]: () =>
        Effect.succeed({
          constitution: makeConstitution({
            promptSnapshot: "Synced default.",
            promptRevision: NonNegativeInt.make(2),
            revision: NonNegativeInt.make(5),
          }),
        } satisfies ThreadConstitutionUpdateResult),
      [ORCHESTRATION_V2_WS_METHODS.launchThread]: (payload: unknown) =>
        options.onLaunchThread?.(payload) ?? Effect.succeed({ sequence: 1 }),
    },
  } as unknown as RpcSession;

  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    }),
    session: yield* SubscriptionRef.make(Option.some(rpcSession)),
    prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const envRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, envRegistry),
      RpcHttp.layerRemoteHttpClient(async () => Response.json(makeSessionState(options.scopes))),
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
    Effect.sync(() => reg.dispose()),
  );
  // Wait for session state to settle so permissionAtom reflects granted scopes deterministically.
  const sessionAtom = createEnvironmentSessionAtoms(runtime).sessionStateAtom(ENVIRONMENT_ID);
  yield* AtomRegistry.mount(registry, sessionAtom);
  yield* AtomRegistry.getResult(registry, sessionAtom, { suspendOnWaiting: true });

  const atoms = createThreadConstitutionEnvironmentAtoms(runtime);
  return { atoms, registry, supervisor };
});

describe("thread constitution client-runtime", () => {
  it("offers Ask only to coordinators and handoff only to paired Answerers", () => {
    const action = (threadRole: ThreadConstitution["threadRole"], pairedOwnerThreadId?: ThreadId) =>
      answererAction(
        summarizeThreadConstitution(makeConstitution({ threadRole, pairedOwnerThreadId })),
      );
    expect(action("owner")).toBe("ask");
    expect(action("orch")).toBe("ask");
    expect(action("worker")).toBeUndefined();
    expect(action("answerer")).toBeUndefined();
    expect(action("answerer", THREAD_ID)).toBe("handoff");
  });
  it("passes optional constitutionSummary through presentThreadShell", () => {
    const withoutSummary = presentThreadShell(ENVIRONMENT_ID, v2ThreadShell);
    expect(withoutSummary.constitutionSummary).toBeUndefined();

    const summary = {
      threadRole: "reviewer" as const,
      revision: NonNegativeInt.make(2),
      promptRevision: NonNegativeInt.make(0),
      hasThreadDoc: true,
    };
    const withSummary = presentThreadShell(ENVIRONMENT_ID, {
      ...v2ThreadShell,
      constitutionSummary: summary,
    });
    expect(withSummary.constitutionSummary).toEqual(summary);
  });

  it.effect("forwards bootstrap.createThread.constitution to launchThread", () =>
    Effect.gen(function* () {
      let launchedPayload: Record<string, unknown> | undefined;
      const harness = yield* makeHarness({
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        onLaunchThread: (payload) =>
          Effect.sync(() => {
            launchedPayload = payload as Record<string, unknown>;
            return { sequence: 1 };
          }),
      });

      const constitution = {
        threadRole: "worker" as const,
        threadDoc: "Reproduce before editing.",
      };
      yield* startThreadTurn({
        commandId: CommandId.make("cmd-constitution"),
        threadId: THREAD_ID,
        message: {
          messageId: MessageId.make("msg-1"),
          role: "user",
          text: "Investigate bug",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: ProjectId.make("proj-1"),
            title: "Fix bug",
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: "2026-12-19T00:00:00.000Z",
            constitution,
          },
        },
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, harness.supervisor),
        Effect.provideService(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(1)),
        ),
      );

      expect(launchedPayload?.constitution).toEqual(constitution);
    }),
  );

  it.effect("gates update command with permissionAtom and blocks RPC without operate scope", () =>
    Effect.gen(function* () {
      let updateCalls = 0;
      const harness = yield* makeHarness({
        scopes: [AuthOrchestrationReadScope],
        onUpdate: () =>
          Effect.sync(() => {
            updateCalls += 1;
            return { constitution: makeConstitution() };
          }),
      });

      expect(harness.registry.get(harness.atoms.get.permissionAtom(ENVIRONMENT_ID))).toBe(true);
      expect(harness.registry.get(harness.atoms.update.permissionAtom(ENVIRONMENT_ID))).toBe(false);

      const exit = yield* Effect.exit(
        harness.atoms.update.run(harness.registry, {
          environmentId: ENVIRONMENT_ID,
          input: {
            threadId: THREAD_ID,
            threadRole: "owner",
            threadDoc: "No unauthorized write",
          },
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(updateCalls).toBe(0);
    }),
  );

  it.effect("gates syncDefault on operate scope and caches the synced constitution", () =>
    Effect.gen(function* () {
      const readOnly = yield* makeHarness({ scopes: [AuthOrchestrationReadScope] });
      expect(readOnly.registry.get(readOnly.atoms.syncDefault.permissionAtom(ENVIRONMENT_ID))).toBe(
        false,
      );
      const denied = yield* Effect.exit(
        readOnly.atoms.syncDefault.run(readOnly.registry, {
          environmentId: ENVIRONMENT_ID,
          input: { threadId: THREAD_ID },
        }),
      );
      expect(Exit.isFailure(denied)).toBe(true);

      const harness = yield* makeHarness({
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      const cachedAtom = harness.atoms.cachedAtom(THREAD_REF);
      yield* AtomRegistry.mount(harness.registry, cachedAtom);
      yield* harness.atoms.syncDefault.run(harness.registry, {
        environmentId: ENVIRONMENT_ID,
        input: { threadId: THREAD_ID, expectedRevision: NonNegativeInt.make(4) },
      });
      expect(harness.registry.get(cachedAtom)?.promptSnapshot).toBe("Synced default.");
      expect(harness.registry.get(cachedAtom)?.revision).toBe(5);
    }),
  );

  it.effect(
    "caches get and update results and prevents stale get from overwriting newer update",
    () =>
      Effect.gen(function* () {
        const releaseGet = yield* Deferred.make<void>();
        const getStarted = yield* Deferred.make<void>();
        const rev1 = makeConstitution({
          threadRole: "worker",
          threadDoc: "Rev 1 doc",
          revision: NonNegativeInt.make(1),
        });
        const rev2 = makeConstitution({
          threadRole: "reviewer",
          threadDoc: "Rev 2 doc",
          revision: NonNegativeInt.make(2),
        });

        const harness = yield* makeHarness({
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          onGet: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(getStarted, undefined);
              yield* Deferred.await(releaseGet);
              return { constitution: rev1 };
            }),
          onUpdate: () => Effect.succeed({ constitution: rev2 }),
        });

        const cachedAtom = harness.atoms.cachedAtom(THREAD_REF);
        yield* AtomRegistry.mount(harness.registry, cachedAtom);
        expect(harness.registry.get(harness.atoms.update.permissionAtom(ENVIRONMENT_ID))).toBe(
          true,
        );
        expect(harness.registry.get(cachedAtom)).toBeNull();

        // Start an older get that will resolve late with rev 1.
        const getFiber = yield* harness.atoms.get
          .run(harness.registry, {
            environmentId: ENVIRONMENT_ID,
            input: { threadId: THREAD_ID },
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(getStarted);

        // Complete an update to rev 2 while get is still in flight.
        const updated = yield* harness.atoms.update.run(harness.registry, {
          environmentId: ENVIRONMENT_ID,
          input: {
            threadId: THREAD_ID,
            threadRole: "reviewer",
            threadDoc: "Rev 2 doc",
            expectedRevision: NonNegativeInt.make(1),
          },
        });
        expect(updated.constitution).toEqual(rev2);
        expect(harness.registry.get(cachedAtom)).toEqual(rev2);

        // Release stale rev 1 get; cache must retain rev 2.
        yield* Deferred.succeed(releaseGet, undefined);
        yield* Fiber.join(getFiber);
        expect(harness.registry.get(cachedAtom)).toEqual(rev2);
      }),
  );

  it("resolves summary preferring higher revision and detects revision conflict errors", () => {
    const cachedRev2 = makeConstitution({
      threadRole: "reviewer",
      threadDoc: "Plan doc",
      revision: NonNegativeInt.make(2),
    });
    const shellRev1 = {
      threadRole: "worker" as const,
      revision: NonNegativeInt.make(1),
      promptRevision: NonNegativeInt.make(0),
      hasThreadDoc: false,
    };
    const shellRev3 = {
      threadRole: "reviewer" as const,
      revision: NonNegativeInt.make(3),
      promptRevision: NonNegativeInt.make(0),
      hasThreadDoc: true,
    };

    expect(resolveThreadConstitutionSummary(null, shellRev1)).toEqual(shellRev1);
    expect(resolveThreadConstitutionSummary(cachedRev2, shellRev1)).toEqual({
      threadRole: "reviewer",
      revision: 2,
      promptRevision: 0,
      hasThreadDoc: true,
    });
    expect(resolveThreadConstitutionSummary(cachedRev2, shellRev3)).toEqual(shellRev3);

    const conflict = new ThreadConstitutionRevisionConflictError({
      threadId: THREAD_ID,
      expectedRevision: NonNegativeInt.make(1),
      actualRevision: NonNegativeInt.make(2),
    });
    expect(isThreadConstitutionRevisionConflictError(conflict)).toBe(true);
    expect(isThreadConstitutionRevisionConflictError(new Error("other"))).toBe(false);
  });
});

describe("persistent prompt", () => {
  const empty = summarizeThreadConstitution(
    makeConstitution({
      threadDoc: "",
      threadRole: "none",
      revision: NonNegativeInt.make(0),
    }),
  );

  it("skips missing and unconfigured summaries", () => {
    for (const summary of [null, undefined, empty]) {
      expect(shouldFetchThreadConstitution(null, summary)).toBe(false);
      expect(derivePersistentPromptPreview({ cached: null, summary })).toMatchObject({
        isConfigured: false,
        source: "none",
        previewText: "",
        isTruncated: false,
        needsHydration: false,
      });
    }
  });

  it("hydrates each indicator independently, but only above the cached revision", () => {
    for (const summary of [
      { ...empty, hasThreadDoc: true },
      { ...empty, threadRole: "owner" as const },
      { ...empty, customRoleId: "build" },
      { ...empty, revision: NonNegativeInt.make(1) },
    ]) {
      expect(shouldFetchThreadConstitution(undefined, summary)).toBe(true);
      expect(shouldFetchThreadConstitution(makeConstitution(), summary)).toBe(false);
    }
    const newer = { ...empty, revision: NonNegativeInt.make(2) };
    expect(
      derivePersistentPromptPreview({ cached: makeConstitution(), summary: newer }),
    ).toMatchObject({
      needsHydration: true,
      revision: 2,
      fullText: "",
      hasRole: false,
      hasDoc: false,
    });
  });

  it("preserves Markdown and the role name while compacting long previews", () => {
    const threadDoc = "  # Test\r\n  \r\n\r\nDo A\nDo B\nDo C  ";
    const cached = makeConstitution({
      threadDoc,
      customRoleId: "build",
      promptSnapshot: "Fallback",
    });
    const summary = summarizeThreadConstitution(cached, { customRoleName: "Builder" });
    expect(derivePersistentPromptPreview({ cached, summary })).toMatchObject({
      isConfigured: true,
      role: "worker",
      customRoleId: "build",
      customRoleName: "Builder",
      hasRole: true,
      hasDoc: true,
      hasPromptSnapshot: true,
      source: "threadDoc",
      fullText: threadDoc,
      previewText: "# Test\nDo A\nDo B…",
      isTruncated: true,
      needsHydration: false,
    });
    expect(derivePersistentPromptPreview({ cached, summary, maxLines: 1 }).previewText).toBe(
      "# Test…",
    );
  });

  it("falls back to a snapshot without splitting unicode or retaining a cleared role", () => {
    const cached = makeConstitution({
      threadRole: "none",
      threadDoc: "  ",
      promptSnapshot: "🚀 abc",
    });
    const summary = { ...empty, threadRole: "owner" as const };
    expect(derivePersistentPromptPreview({ cached, summary, maxChars: 2 })).toMatchObject({
      isConfigured: true,
      hasRole: false,
      hasDoc: false,
      source: "promptSnapshot",
      previewText: "🚀…",
      isTruncated: true,
    });
    expect(derivePersistentPromptPreview({ cached, summary, maxChars: 5 }).isTruncated).toBe(false);
    expect(
      derivePersistentPromptPreview({ cached: { ...cached, promptSnapshot: " " }, summary })
        .isConfigured,
    ).toBe(false);
  });

  it("patches only edits and leaves prompt selection to the server when changing roles", () => {
    const base = constitutionDraftFrom(makeConstitution({ customRoleId: "build" }));
    expect(isConstitutionDraftDirty(base, base)).toBe(false);
    expect(buildConstitutionPatch(base, { ...base, threadDoc: "" })).toEqual({ threadDoc: "" });
    expect(buildConstitutionPatch(base, { ...base, promptSnapshot: "new" })).toEqual({
      promptSnapshot: "new",
    });
    const draft = { ...base, customRoleId: undefined, promptSnapshot: "old" };
    expect(isRoleSelectionChanged(base, draft)).toBe(true);
    expect(isConstitutionDraftDirty(base, draft)).toBe(true);
    expect(buildConstitutionPatch(base, draft)).toEqual({
      threadRole: "worker",
      customRoleId: null,
    });
    expect(constitutionDraftFrom(null)).toMatchObject({ threadRole: "none", threadDoc: "" });
  });
});

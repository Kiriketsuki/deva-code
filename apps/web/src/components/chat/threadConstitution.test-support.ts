import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type HierarchyPolicyRevisionConflict,
  type HierarchyRequestError,
  type AuthSessionState,
  type ServerConfig,
  type ServerSettings,
  type ThreadConstitution,
  type ThreadConstitutionError,
  type ThreadConstitutionGetInput,
  type ThreadConstitutionGetResult,
  type ThreadConstitutionUpdateInput,
  type ThreadConstitutionUpdateResult,
} from "@deva/contracts";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import { layerRemoteHttpClient, type RpcSession } from "@deva/client-runtime/rpc";
import { executeAtomQuery } from "@deva/client-runtime/state/runtime";
import { createCoordinatorQueuesEnvironmentAtoms } from "@deva/client-runtime/state/coordinator-queues";
import { createEnvironmentSessionAtoms } from "@deva/client-runtime/state/session";
import { createThreadConstitutionEnvironmentAtoms } from "@deva/client-runtime/state/thread-constitution";
import { createHierarchyEnvironmentAtoms } from "@deva/client-runtime/state/hierarchy";
import { createThreadGovernanceEnvironmentAtoms } from "@deva/client-runtime/state/thread-governance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { environmentCatalog } from "~/connection/catalog";
import { environmentThreadShells } from "~/state/threads";

export const ENVIRONMENT_ID = EnvironmentId.make("env-web-constitution");
export const THREAD_ID = ThreadId.make("thread-web-constitution");
const THREAD_REF = scopeThreadRef(ENVIRONMENT_ID, THREAD_ID);

const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: ENVIRONMENT_ID,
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

export function makeConstitution(overrides: Partial<ThreadConstitution> = {}): ThreadConstitution {
  return {
    threadId: THREAD_ID,
    threadRole: "worker",
    stakeholders: [],
    mainMergeGrant: null,
    promptSnapshot: GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker,
    promptRevision: NonNegativeInt.make(1),
    promptSourceHash: "",
    threadDoc: "Write tests first.",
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

export async function createConstitutionHarness(options: {
  readonly shell?: EnvironmentThreadShell;
  readonly serverConfig?: ServerConfig | null;
  readonly canEdit?: boolean;
  readonly initial?: ThreadConstitution | null;
  readonly onGet?: (
    input: ThreadConstitutionGetInput,
  ) => Effect.Effect<ThreadConstitutionGetResult, ThreadConstitutionError>;
  readonly onUpdate?: (
    input: ThreadConstitutionUpdateInput,
  ) => Effect.Effect<ThreadConstitutionUpdateResult, ThreadConstitutionError>;
  readonly onSyncDefault?: (
    input: unknown,
  ) => Effect.Effect<ThreadConstitutionUpdateResult, ThreadConstitutionError>;
  readonly governance?: Readonly<
    Record<
      string,
      (
        input: never,
      ) => Effect.Effect<unknown, HierarchyRequestError | HierarchyPolicyRevisionConflict>
    >
  >;
}) {
  const scopes: ReadonlyArray<AuthEnvironmentScope> =
    options.canEdit === false
      ? [AuthOrchestrationReadScope]
      : [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope];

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
      [WS_METHODS.threadConstitutionSyncDefault]: (input: unknown) =>
        options.onSyncDefault?.(input) ?? Effect.succeed({ constitution: makeConstitution() }),
      [WS_METHODS.governanceBranchProtectionCheck]: () =>
        Effect.succeed({ protected: true, issues: [] }),
      [WS_METHODS.governanceApprovalsList]: () => Effect.succeed({ approvals: [] }),
      [WS_METHODS.coordinatorQueuesSubscribe]: () =>
        Stream.make({
          sequence: NonNegativeInt.make(0),
          counts: {
            openNeedsYou: NonNegativeInt.make(0),
            openWaits: NonNegativeInt.make(0),
            activeDecisions: NonNegativeInt.make(0),
          },
          waits: [],
          needsYou: [],
          decisions: [],
        }),
      ...options.governance,
    },
  } as unknown as RpcSession;

  const envRegistryLayer = Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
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

      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
        _environmentId,
        effect,
      ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _environmentId,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      return EnvironmentRegistry.EnvironmentRegistry.of({
        run,
        followStream,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    }),
  );

  const runtime = Atom.runtime(
    Layer.mergeAll(
      envRegistryLayer,
      layerRemoteHttpClient(async () => Response.json(makeSessionState(scopes))),
    ),
  );
  const shellAtom = environmentThreadShells.quietThreadShellAtom(THREAD_REF);
  const liveShellAtom = environmentThreadShells.threadShellAtom(THREAD_REF);
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentCatalog.catalogValueAtom,
        { isReady: true, entries: new Map() },
        { skipInitialRun: true },
      ),
      Atom.initialValue(liveShellAtom, options.shell ?? null, { skipInitialRun: true }),
      Atom.initialValue(shellAtom, options.shell ?? null, { skipInitialRun: true }),
    ],
  });
  const unmountCatalog = registry.mount(environmentCatalog.catalogValueAtom);
  const unmountLiveShell = registry.mount(liveShellAtom);
  const unmountShell = registry.mount(shellAtom);
  const serverConfigAtom = Atom.make<ServerConfig | null>(options.serverConfig ?? null);
  const serverSettingsAtom = Atom.make<ServerSettings | null>(
    options.serverConfig?.settings ?? null,
  );
  const sessionAtom = createEnvironmentSessionAtoms(runtime).sessionStateAtom(ENVIRONMENT_ID);
  const unmountSession = registry.mount(sessionAtom);
  const sessionResult = await executeAtomQuery(registry, sessionAtom);
  expect(sessionResult._tag).toBe("Success");

  const constitutionEnvironment = createThreadConstitutionEnvironmentAtoms(runtime);
  if (options.initial !== undefined && options.initial !== null) {
    registry.set(constitutionEnvironment.cachedAtom(THREAD_REF), options.initial);
  }

  return {
    registry,
    constitutionEnvironment,
    queuesEnvironment: createCoordinatorQueuesEnvironmentAtoms(runtime),
    hierarchyEnvironment: createHierarchyEnvironmentAtoms(runtime),
    governanceEnvironment: createThreadGovernanceEnvironmentAtoms(runtime),
    serverEnvironment: {
      configValueAtom: () => serverConfigAtom,
      settingsValueAtom: () => serverSettingsAtom,
    },
    [Symbol.dispose]: () => {
      unmountShell();
      unmountLiveShell();
      unmountCatalog();
      unmountSession();
      registry.dispose();
    },
  };
}

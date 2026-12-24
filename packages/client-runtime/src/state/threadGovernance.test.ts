import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  computePromptSourceHash,
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  GovernanceMergeDeniedError,
  IsoDateTime,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type GovernanceEvent,
  type GovernanceMergeApproval,
  type RoleDefinition,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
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
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import {
  actOnMainMerge,
  approvalsForOwner,
  computePromptLineDiff,
  createThreadGovernanceEnvironmentAtoms,
  hasRoleDefaultPromptChanged,
  listSelectableRoles,
  mainMergeRequestsAtom,
  makeCustomRoleId,
  mergeOverrideArmed,
  offersMergeOverride,
  resolveCurrentDefaultPrompt,
} from "./threadGovernance.ts";

const ENVIRONMENT_ID = EnvironmentId.make("env-governance");
const OWNER_THREAD_ID = ThreadId.make("thread-owner");

const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Governance test environment",
  httpBaseUrl: "https://governance.example.test",
  wsBaseUrl: "wss://governance.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: "https://governance.example.test",
  socketUrl: "wss://governance.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};

const NARROW_ORCH: RoleDefinition = {
  id: "release-orch",
  name: "Release Orch",
  baseRole: "orch",
  deny: ["merge"],
  prompt: "Coordinate the release train.",
};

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

function makeApproval(overrides: Partial<GovernanceMergeApproval> = {}): GovernanceMergeApproval {
  return {
    id: "approval-1",
    threadId: ThreadId.make("thread-orch"),
    prUrl: "https://github.com/acme/app/pull/7",
    headSha: "abc123",
    baseRef: "main",
    cappingOwnerThreadIds: [OWNER_THREAD_ID],
    ownerDecisions: {},
    status: "pending",
    decidedByActor: null,
    decisionNote: null,
    createdAt: IsoDateTime.make("2026-12-19T00:00:00.000Z"),
    decidedAt: null,
    ...overrides,
  };
}

const makeHarness = Effect.fn("TestThreadGovernance.makeHarness")(function* (options: {
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly calls: Array<string>;
  readonly approvals?: () => ReadonlyArray<GovernanceMergeApproval>;
  readonly events?: Queue.Queue<GovernanceEvent>;
  readonly executeMerge?: () => Effect.Effect<never, GovernanceMergeDeniedError>;
}) {
  const record = (method: string, result: unknown) =>
    Effect.sync(() => {
      options.calls.push(method);
      return result;
    });
  const rpcSession = {
    closed: Effect.never,
    client: {
      [WS_METHODS.governanceKillSwitchSet]: (input: { paused: boolean }) =>
        record(WS_METHODS.governanceKillSwitchSet, {
          paused: input.paused,
          updatedAt: "2026-12-19T00:00:00.000Z",
        }),
      [WS_METHODS.governanceApprovalsList]: () =>
        record(WS_METHODS.governanceApprovalsList, {
          approvals: options.approvals?.() ?? [makeApproval()],
        }),
      [WS_METHODS.governanceEventsSubscribe]: () =>
        options.events ? Stream.fromQueue(options.events) : Stream.never,
      [WS_METHODS.governanceApprovalsDecide]: () =>
        record(WS_METHODS.governanceApprovalsDecide, {
          approval: makeApproval({ status: "approved" }),
        }),
      [WS_METHODS.governanceMergeExecute]: () =>
        options.executeMerge
          ? options.executeMerge()
          : record(WS_METHODS.governanceMergeExecute, {
              merged: true,
              mergeCommitSha: "c".repeat(40),
            }),
      [WS_METHODS.governanceMergeRevert]: () =>
        record(WS_METHODS.governanceMergeRevert, { revertPrUrl: "https://github.com/x/y/pull/8" }),
      [WS_METHODS.governanceBranchProtectionCheck]: () =>
        record(WS_METHODS.governanceBranchProtectionCheck, {
          protected: false,
          issues: ["Branch main has no GitHub branch protection."],
        }),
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
  const sessionAtom = createEnvironmentSessionAtoms(runtime).sessionStateAtom(ENVIRONMENT_ID);
  yield* AtomRegistry.mount(registry, sessionAtom);
  yield* AtomRegistry.getResult(registry, sessionAtom, { suspendOnWaiting: true });

  return { atoms: createThreadGovernanceEnvironmentAtoms(runtime), registry };
});

describe("thread governance helpers", () => {
  it("lists the built-in governance roles, then custom roles that only narrow authority", () => {
    const roles = listSelectableRoles({ threadCustomRoles: [NARROW_ORCH] });
    expect(roles.map((role) => role.key)).toEqual([
      "none",
      "owner",
      "orch",
      "worker",
      "reviewer",
      "answerer",
      "custom:release-orch",
    ]);
    const custom = roles.at(-1);
    expect(custom).toMatchObject({
      threadRole: "orch",
      customRoleId: "release-orch",
      name: "Release Orch",
    });
    expect(custom?.authority).toEqual({ canWrite: true, canMerge: false, canSpawn: true });
  });

  it("resolves the default prompt like the server: custom prompt, override, then shipped", () => {
    const settings = {
      threadRoleDefaultPrompts: { orch: "Override orch." },
      threadCustomRoles: [NARROW_ORCH, { ...NARROW_ORCH, id: "blank", prompt: "  " }],
    };
    expect(resolveCurrentDefaultPrompt({ threadRole: "orch" }, settings)).toBe("Override orch.");
    expect(
      resolveCurrentDefaultPrompt({ threadRole: "orch", customRoleId: "release-orch" }, settings),
    ).toBe("Coordinate the release train.");
    expect(
      resolveCurrentDefaultPrompt({ threadRole: "orch", customRoleId: "blank" }, settings),
    ).toBe("Override orch.");
    expect(resolveCurrentDefaultPrompt({ threadRole: "worker" }, settings)).toBe(
      GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker,
    );
  });

  it("detects a changed default from the source hash, and never for role none", () => {
    const owner = GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner;
    const synced = {
      threadRole: "owner" as const,
      promptSnapshot: owner,
      promptSourceHash: computePromptSourceHash(owner),
    };
    expect(hasRoleDefaultPromptChanged(synced, {})).toBe(false);
    expect(
      hasRoleDefaultPromptChanged(synced, { threadRoleDefaultPrompts: { owner: "New owner." } }),
    ).toBe(true);
    // An edited snapshot keeps its source hash, so an edit alone is not a changed default.
    expect(hasRoleDefaultPromptChanged({ ...synced, promptSnapshot: "Edited." }, {})).toBe(false);
    expect(
      hasRoleDefaultPromptChanged(
        { threadRole: "none", promptSnapshot: "", promptSourceHash: "" },
        { threadRoleDefaultPrompts: { none: "Anything." } },
      ),
    ).toBe(false);
    // Rows from older builds carry no hash and compare the snapshot text.
    expect(
      hasRoleDefaultPromptChanged({ ...synced, promptSourceHash: "", promptSnapshot: "Old." }, {}),
    ).toBe(true);
  });

  it("computes a line diff that keeps shared lines", () => {
    expect(computePromptLineDiff("a\nb\nc", "a\nx\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "x" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
    expect(computePromptLineDiff("", "")).toEqual([]);
  });

  it("filters approvals to the ones an Owner caps or requested", () => {
    const capped = makeApproval();
    const own = makeApproval({ id: "own", threadId: OWNER_THREAD_ID, cappingOwnerThreadIds: [] });
    const other = makeApproval({ id: "other", cappingOwnerThreadIds: [] });
    expect(approvalsForOwner([capped, own, other], OWNER_THREAD_ID)).toEqual([capped, own]);
  });

  it("makes a unique slug id for a custom role", () => {
    expect(makeCustomRoleId("Release Orch!", [])).toBe("release-orch");
    expect(makeCustomRoleId("Release Orch", ["release-orch", "release-orch-2"])).toBe(
      "release-orch-3",
    );
    expect(makeCustomRoleId("***", [])).toBe("role");
  });
});

describe("thread governance commands", () => {
  it.effect("gates settings-write and operate commands on their scopes", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const harness = yield* makeHarness({ scopes: [AuthOrchestrationReadScope], calls });
      const { atoms, registry } = harness;

      expect(registry.get(atoms.listApprovals.permissionAtom(ENVIRONMENT_ID))).toBe(true);
      expect(registry.get(atoms.checkBranchProtection.permissionAtom(ENVIRONMENT_ID))).toBe(true);
      expect(registry.get(atoms.setKillSwitch.permissionAtom(ENVIRONMENT_ID))).toBe(false);
      expect(registry.get(atoms.decideApproval.permissionAtom(ENVIRONMENT_ID))).toBe(false);
      expect(registry.get(atoms.revertMerge.permissionAtom(ENVIRONMENT_ID))).toBe(false);
      expect(registry.get(atoms.executeMerge.permissionAtom(ENVIRONMENT_ID))).toBe(false);
      expect(registry.get(atoms.authorizeMerge.permissionAtom(ENVIRONMENT_ID))).toBe(false);

      const killExit = yield* Effect.exit(
        atoms.setKillSwitch.run(registry, {
          environmentId: ENVIRONMENT_ID,
          input: { paused: true },
        }),
      );
      const revertExit = yield* Effect.exit(
        atoms.revertMerge.run(registry, {
          environmentId: ENVIRONMENT_ID,
          input: { threadId: OWNER_THREAD_ID, prUrl: "https://x/pull/1", reason: "Bad merge." },
        }),
      );
      expect(Exit.isFailure(killExit)).toBe(true);
      expect(Exit.isFailure(revertExit)).toBe(true);

      const listed = yield* atoms.listApprovals.run(registry, {
        environmentId: ENVIRONMENT_ID,
        input: { status: "pending" },
      });
      expect(listed.approvals).toHaveLength(1);
      expect(calls).toEqual([WS_METHODS.governanceApprovalsList]);
    }),
  );

  it.effect("runs kill switch, decide, revert, and protection check with full scopes", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const { atoms, registry } = yield* makeHarness({
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthSettingsWriteScope],
        calls,
      });
      const target = { environmentId: ENVIRONMENT_ID };

      const paused = yield* atoms.setKillSwitch.run(registry, {
        ...target,
        input: { paused: true },
      });
      const decided = yield* atoms.decideApproval.run(registry, {
        ...target,
        input: { approvalId: "approval-1", decision: "approved" },
      });
      const reverted = yield* atoms.revertMerge.run(registry, {
        ...target,
        input: { threadId: OWNER_THREAD_ID, prUrl: "https://x/pull/1", reason: "Bad merge." },
      });
      const protection = yield* atoms.checkBranchProtection.run(registry, {
        ...target,
        input: { threadId: OWNER_THREAD_ID, baseRef: "main" },
      });

      expect(paused.paused).toBe(true);
      expect(decided.approval.status).toBe("approved");
      expect(reverted.revertPrUrl).toBe("https://github.com/x/y/pull/8");
      expect(protection.protected).toBe(false);
      expect(calls).toEqual([
        WS_METHODS.governanceKillSwitchSet,
        WS_METHODS.governanceApprovalsDecide,
        WS_METHODS.governanceMergeRevert,
        WS_METHODS.governanceBranchProtectionCheck,
      ]);
    }),
  );
});

describe("main merge request card state", () => {
  it.effect.each([
    { reason: "expired", type: "governance.merge.approval_decided" },
    { reason: "merged", type: "governance.merge.executed" },
  ] as const)("withdraws a request when the server reports it $reason", ({ type }) =>
    Effect.gen(function* () {
      const request = makeApproval({
        threadId: OWNER_THREAD_ID,
        cappingOwnerThreadIds: [],
        mainRequest: { prNumber: 7, prTitle: "Fix", changedLines: 3, reasons: ["Human only."] },
      });
      let pending: ReadonlyArray<GovernanceMergeApproval> = [request];
      const events = yield* Queue.unbounded<GovernanceEvent>();
      const { atoms, registry } = yield* makeHarness({
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        calls: [],
        approvals: () => pending,
        events,
      });
      const constitution = {
        get: { run: () => Effect.void },
      } as unknown as Parameters<typeof mainMergeRequestsAtom>[3];
      const cards = mainMergeRequestsAtom(ENVIRONMENT_ID, OWNER_THREAD_ID, atoms, constitution);
      // Each card list the atom shows. The test waits on these, not on a clock.
      const shown = yield* Queue.unbounded<ReadonlyArray<string>>();
      const unsubscribe = registry.subscribe(
        cards,
        (value) =>
          Queue.offerUnsafe(
            shown,
            value.map((item) => item.id),
          ),
        { immediate: true },
      );
      const waitFor = (ids: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          // The atom can show other lists before it reaches the expected one.
          let current = yield* Queue.take(shown);
          while (JSON.stringify(current) !== JSON.stringify(ids))
            current = yield* Queue.take(shown);
        });
      yield* waitFor([request.id]);
      pending = [];
      yield* Queue.offer(events, {
        type,
        occurredAt: IsoDateTime.make("2026-12-21T00:00:00.000Z"),
        actor: "system",
        threadId: OWNER_THREAD_ID,
        prUrl: request.prUrl,
        headSha: request.headSha,
        reasons: [],
        approvalId: request.id,
      });
      yield* waitFor([]);
      expect(registry.get(cards)).toEqual([]);
      unsubscribe();
    }),
  );

  it.effect("shows the message of a legacy merge error that carries no cause code", () =>
    Effect.gen(function* () {
      const request = makeApproval({
        threadId: OWNER_THREAD_ID,
        cappingOwnerThreadIds: [],
        mainRequest: { prNumber: 7, prTitle: "Fix", changedLines: 3, reasons: ["Human only."] },
      });
      const legacyError = new GovernanceMergeDeniedError({
        threadId: OWNER_THREAD_ID,
        prUrl: request.prUrl,
        reasons: ["Legacy merge block text."],
      });
      const { atoms, registry } = yield* makeHarness({
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        calls: [],
        executeMerge: () => Effect.fail(legacyError),
      });
      const constitution = {
        get: { run: () => Effect.void },
        update: { run: () => Effect.void },
      } as unknown as Parameters<typeof actOnMainMerge>[5];
      const caught = yield* Effect.promise(() =>
        actOnMainMerge(registry, ENVIRONMENT_ID, request, "approve", atoms, constitution).then(
          () => undefined,
          (error: unknown) => error,
        ),
      );
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain("Legacy merge block text.");
    }),
  );

  it.effect("sends only executeMerge on retry when the approval is already approved", () =>
    Effect.gen(function* () {
      const approvedRequest = makeApproval({
        threadId: OWNER_THREAD_ID,
        cappingOwnerThreadIds: [],
        status: "approved",
        mainRequest: { prNumber: 7, prTitle: "Fix", changedLines: 3, reasons: ["Human only."] },
      });
      const calls: Array<string> = [];
      const { atoms, registry } = yield* makeHarness({
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        calls,
      });
      const constitution = {
        get: { run: () => Effect.void },
        update: { run: () => Effect.void },
      } as unknown as Parameters<typeof actOnMainMerge>[5];
      yield* Effect.promise(() =>
        actOnMainMerge(registry, ENVIRONMENT_ID, approvedRequest, "approve", atoms, constitution),
      );
      expect(calls).toEqual([WS_METHODS.governanceMergeExecute]);
    }),
  );

  it.effect(
    "lists only pending approvals in mainMergeRequestsAtom and ignores stale approved entries",
    () =>
      Effect.gen(function* () {
        const pendingRequest = makeApproval({
          id: "req-pending",
          threadId: OWNER_THREAD_ID,
          cappingOwnerThreadIds: [],
          status: "pending",
          mainRequest: { prNumber: 9, prTitle: "Pending PR", changedLines: 5, reasons: ["Rule."] },
        });
        const oldApproved = makeApproval({
          id: "req-old-approved",
          threadId: OWNER_THREAD_ID,
          cappingOwnerThreadIds: [],
          status: "approved",
          mainRequest: {
            prNumber: 10,
            prTitle: "Old approved PR",
            changedLines: 5,
            reasons: ["Rule."],
          },
        });
        const listInputs: Array<unknown> = [];
        const { atoms, registry } = yield* makeHarness({
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          calls: [],
          approvals: () => [pendingRequest, oldApproved],
        });
        const wrappedList = {
          ...atoms.listApprovals,
          run: (reg: typeof registry, payload: Parameters<typeof atoms.listApprovals.run>[1]) => {
            listInputs.push(payload.input);
            return atoms.listApprovals.run(reg, payload);
          },
        };
        const wrappedAtoms = { ...atoms, listApprovals: wrappedList } as typeof atoms;
        const constitution = {
          get: { run: () => Effect.void },
        } as unknown as Parameters<typeof mainMergeRequestsAtom>[3];
        const cards = mainMergeRequestsAtom(
          ENVIRONMENT_ID,
          OWNER_THREAD_ID,
          wrappedAtoms,
          constitution,
        );
        const shown = yield* Queue.unbounded<ReadonlyArray<string>>();
        const unsubscribe = registry.subscribe(
          cards,
          (value) =>
            Queue.offerUnsafe(
              shown,
              value.map((item) => item.id),
            ),
          { immediate: true },
        );
        let current = yield* Queue.take(shown);
        while (current.length === 0) current = yield* Queue.take(shown);
        expect(current).toEqual(["req-pending"]);
        expect(listInputs[0]).toEqual({ threadId: OWNER_THREAD_ID, status: "pending" });
        unsubscribe();
      }),
  );
});

describe("merge override switch", () => {
  it("stays on for its thread while no view reads it", () => {
    const cleanups: Array<() => void> = [];
    const registry = AtomRegistry.make({
      scheduleTask: (cleanup) => {
        cleanups.push(cleanup);
        return () => {};
      },
    });
    const unmount = registry.mount(mergeOverrideArmed("env:owner"));
    registry.set(mergeOverrideArmed("env:owner"), true);
    unmount();
    for (const cleanup of cleanups) cleanup();
    expect(registry.get(mergeOverrideArmed("env:owner"))).toBe(true);
    expect(registry.get(mergeOverrideArmed("env:other"))).toBe(false);
  });

  it.each([
    { threadRole: "owner", offered: true },
    { threadRole: "orch", offered: true },
    { threadRole: "worker", offered: false },
    { threadRole: undefined, offered: false },
    { threadRole: "worker", armed: true, offered: true },
    { threadRole: "owner", canOperate: false, offered: false },
    { threadRole: "owner", armed: true, canOperate: false, offered: false },
    { threadRole: "owner", armed: true, editingQueuedMessage: true, offered: false },
  ] as const)("offers the switch: $offered for %o", ({ offered, ...input }) => {
    expect(
      offersMergeOverride({
        canOperate: true,
        armed: false,
        editingQueuedMessage: false,
        ...input,
      }),
    ).toBe(offered);
  });
});

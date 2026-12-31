import {
  NO_GOVERNANCE_AUTHORITY,
  type GovernanceEvent,
  type ThreadConstitutionUpdateInput,
} from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ordinaryThreadAuthority } from "../../testkit/OrdinaryThreadAuthority.ts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  CHECK_APP_ID,
  HEAD_SHA,
  ORCH,
  OWNER,
  OWNER_B,
  PR_URL,
  USER,
  agent,
  makeFakeDirectory,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeDirectory,
  type FakeForge,
  type FakeReviewer,
} from "./governance.testkit.ts";
import { classifyProtectionFailure } from "./GovernanceForgeGateway.ts";
import { GovernanceEventSink } from "./GovernanceEventSink.ts";
import { MainMergeGateService } from "./MainMergeGateService.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  GovernanceThreadDirectory,
  ThreadGovernanceService,
  layerThreadDirectory,
} from "./ThreadGovernanceService.ts";

interface Setup {
  readonly forge: FakeForge;
  readonly reviewer: FakeReviewer;
  readonly directory: FakeDirectory;
}

const provide = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  edit?: (setup: Setup) => void,
  settings?: Parameters<typeof makeGovernanceLayer>[0]["settings"],
) => {
  const setup = {
    forge: makeFakeForge(),
    reviewer: makeFakeReviewer(),
    directory: makeFakeDirectory(),
  };
  edit?.(setup);
  return effect.pipe(
    Effect.provide(makeGovernanceLayer({ ...setup, ...(settings ? { settings } : {}) })),
  );
};

const INTEGRATION = "feature/26-integration";

const integrationBase = ({ forge }: Setup) => {
  forge.pr = { ...forge.pr, baseRef: INTEGRATION };
};

const update = (
  input: ThreadConstitutionUpdateInput,
  actor: typeof USER | ReturnType<typeof agent> = USER,
) =>
  Effect.gen(function* () {
    const service = yield* ThreadConstitutionService;
    return yield* service.update(input, actor);
  });

const failedWith = <A, E, R>(effect: Effect.Effect<A, E, R>, tag: string) =>
  Effect.exit(effect).pipe(
    Effect.map((exit) => Exit.isFailure(exit) && JSON.stringify(exit.cause).includes(tag)),
  );

const execute = { threadId: ORCH, prUrl: PR_URL, headSha: HEAD_SHA };

/** An Orch whose two Owners both cap its integration merges. */
const twoCappingOwners = Effect.gen(function* () {
  const governance = yield* ThreadGovernanceService;
  yield* update({ threadId: OWNER, threadRole: "owner" });
  yield* update({ threadId: OWNER_B, threadRole: "owner" });
  yield* update({
    threadId: ORCH,
    threadRole: "orch",
    stakeholders: [
      { ownerThreadId: OWNER, orchMergeMode: "report_to_owner" },
      { ownerThreadId: OWNER_B, orchMergeMode: "report_to_owner" },
    ],
  });
  const result = yield* governance.authorizeMerge(agent(ORCH), {
    ...execute,
    baseRef: INTEGRATION,
  });
  assert.strictEqual(result.decision, "approval_required");
  assert.sameMembers([...result.cappingOwnerThreadIds], [OWNER, OWNER_B]);
  return result.approvalId!;
});

describe("F6 multi-Owner approvals", () => {
  it.effect("needs every capping Owner, and the strictest Owner wins", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const approvalId = yield* twoCappingOwners;
        const first = yield* governance.decideApproval(agent(OWNER_B), {
          approvalId,
          decision: "approved",
        });
        assert.strictEqual(first.status, "pending");
        assert.isTrue(
          yield* failedWith(
            governance.executeMerge(agent(ORCH), { ...execute, approvalId }),
            "GovernanceMergeDenied",
          ),
        );
        const second = yield* governance.decideApproval(agent(OWNER), {
          approvalId,
          decision: "approved",
        });
        assert.strictEqual(second.status, "approved");
        assert.deepStrictEqual(second.ownerDecisions, {
          [OWNER]: "approved",
          [OWNER_B]: "approved",
        });
        const merged = yield* governance.executeMerge(agent(ORCH), { ...execute, approvalId });
        assert.isTrue(merged.merged);
      }),
      integrationBase,
    ),
  );

  it.effect("one Owner rejection rejects the approval", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const approvalId = yield* twoCappingOwners;
        yield* governance.decideApproval(agent(OWNER), { approvalId, decision: "approved" });
        const rejected = yield* governance.decideApproval(agent(OWNER_B), {
          approvalId,
          decision: "rejected",
        });
        assert.strictEqual(rejected.status, "rejected");
      }),
      integrationBase,
    ),
  );

  it.effect("the user decision is final without any Owner vote", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const approvalId = yield* twoCappingOwners;
        const decided = yield* governance.decideApproval(USER, {
          approvalId,
          decision: "approved",
        });
        assert.strictEqual(decided.status, "approved");
        assert.isTrue(
          (yield* governance.executeMerge(agent(ORCH), { ...execute, approvalId })).merged,
        );
      }),
      integrationBase,
    ),
  );
});

describe("N3 approval role recheck", () => {
  it.effect("an Orch demoted after its approval cannot execute the merge", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const approvalId = yield* twoCappingOwners;
        yield* governance.decideApproval(USER, { approvalId, decision: "approved" });
        yield* update({ threadId: ORCH, threadRole: "worker" });
        assert.isTrue(
          yield* failedWith(
            governance.executeMerge(agent(ORCH), { ...execute, approvalId }),
            "GovernanceMergeDenied",
          ),
        );
      }),
      integrationBase,
    ),
  );
});

const mainOwner = update({
  threadId: OWNER,
  threadRole: "owner",
  mainMergeGrant: { preset: "strict", allowedCheckAppIds: [CHECK_APP_ID] },
});

const mainInput = { threadId: OWNER, prUrl: PR_URL, headSha: HEAD_SHA };

describe("F9 daily cap reservation", () => {
  it.effect("two parallel main merges under strict cap 1 merge exactly once", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const gate = yield* MainMergeGateService;
        yield* mainOwner;
        const results = yield* Effect.forEach(
          [0, 1],
          () => Effect.exit(governance.executeMerge(agent(OWNER), mainInput)),
          { concurrency: "unbounded" },
        );
        assert.strictEqual(results.filter(Exit.isSuccess).length, 1);
        assert.strictEqual(yield* gate.mergesToday(OWNER), 1);
      }),
    ),
  );

  it.effect("a failed forge merge releases the reserved slot", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const gate = yield* MainMergeGateService;
        yield* mainOwner;
        assert.isTrue(
          Exit.isFailure(yield* Effect.exit(governance.executeMerge(agent(OWNER), mainInput))),
        );
        assert.strictEqual(yield* gate.mergesToday(OWNER), 0);
      }),
      ({ forge }) => {
        forge.fail = new Set(["merge"]);
      },
    ),
  );
});

describe("F10 and F11 live governance events", () => {
  it.effect("a main merge event carries the base class and merge commit", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const sink = yield* GovernanceEventSink;
        yield* mainOwner;
        const collected = yield* sink.subscribe.pipe(
          Stream.filter((event) => event.type === "governance.merge.executed"),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* governance.executeMerge(agent(OWNER), mainInput);
        const [event] = yield* Fiber.join(collected);
        assert.strictEqual(event?.type, "governance.merge.executed");
        if (event?.type !== "governance.merge.executed") return;
        assert.strictEqual(event.baseBranchClass, "main");
        assert.strictEqual(event.mergeCommitSha, "c".repeat(40));
      }),
    ),
  );

  it.effect("the constitution service emits grant.updated only on governance changes", () =>
    provide(
      Effect.gen(function* () {
        const sink = yield* GovernanceEventSink;
        yield* update({ threadId: ORCH, threadRole: "orch" });
        const collected = yield* sink.subscribe.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        // A THREAD.md edit changes no authority, so it emits nothing.
        yield* update({ threadId: ORCH, threadDoc: "notes" });
        yield* update({
          threadId: ORCH,
          stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
        });
        const events: ReadonlyArray<GovernanceEvent> = yield* Fiber.join(collected);
        const [event] = events;
        assert.strictEqual(event?.type, "governance.grant.updated");
        if (event?.type !== "governance.grant.updated") return;
        assert.strictEqual(event.threadRole, "orch");
        assert.strictEqual(event.stakeholders?.length, 1);
      }),
    ),
  );
});

describe("F5 deleted custom role", () => {
  it.effect("a role deleted from settings leaves the thread with no authority", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const constitutions = yield* ThreadConstitutionService;
        yield* update({
          threadId: OWNER,
          threadRole: "owner",
          customRoleId: "merger",
          mainMergeGrant: { preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] },
        });
        assert.isTrue((yield* constitutions.authorityFor(OWNER)).canMerge);
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({ threadCustomRoles: [] });
        assert.deepStrictEqual(yield* constitutions.authorityFor(OWNER), {
          ...NO_GOVERNANCE_AUTHORITY,
          threadRole: "owner",
        });
        const result = yield* governance.authorizeMerge(agent(OWNER), {
          ...mainInput,
          baseRef: "main",
        });
        assert.strictEqual(result.decision, "denied");
      }),
      undefined,
      {
        threadCustomRoles: [
          { id: "merger", name: "Merger", baseRole: "owner", deny: [], prompt: "" },
        ],
      },
    ),
  );
});

describe("F3 every author family", () => {
  it.effect("a reviewer from an earlier run's family cannot pass the gate", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* mainOwner;
        const result = yield* governance.authorizeMerge(agent(OWNER), {
          ...mainInput,
          baseRef: "main",
        });
        assert.strictEqual(result.decision, "denied");
        const review = result.invariantResults?.find(
          (entry) => entry.invariant === "independent_gate_review",
        );
        assert.isFalse(review?.passed);
      }),
      ({ directory, reviewer }) => {
        // The thread ran on an OpenAI model before it switched to Claude.
        directory.runModels = [{ instanceId: "codex-default", model: "gpt-5.5" }];
        reviewer.family = "openai";
      },
    ),
  );
});

describe("P1 unknown branch protection", () => {
  it("only GitHub's explicit body means unprotected", () => {
    assert.strictEqual(
      classifyProtectionFailure('{"message":"Branch not protected"}', "gh: (HTTP 404)")?.status,
      "unprotected",
    );
    assert.strictEqual(
      classifyProtectionFailure('{"message":"Not Found"}', "gh: Not Found (HTTP 404)")?.status,
      "unknown",
    );
    assert.isNull(classifyProtectionFailure("", "gh: Bad credentials (HTTP 401)"));
  });

  it.effect("an unknown protection status takes the main path and fails closed", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* update({
          threadId: ORCH,
          threadRole: "orch",
          stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
        });
        const result = yield* governance.authorizeMerge(agent(ORCH), {
          ...execute,
          baseRef: INTEGRATION,
        });
        assert.strictEqual(result.decision, "denied");
        assert.strictEqual(result.baseBranchClass, "main");
        const check = yield* governance.checkBranchProtection(ORCH, INTEGRATION);
        assert.strictEqual(check.status, "unknown");
        assert.isNotEmpty(check.issues);
      }),
      (setup) => {
        integrationBase(setup);
        setup.forge.protection = {
          [INTEGRATION]: {
            status: "unknown",
            protected: false,
            requiredCheckNames: [],
            enforceAdmins: false,
            allowsForcePushes: true,
          },
        };
      },
    ),
  );
});

describe("F3 thread directory SQL", () => {
  it.effect("reads every run model of the thread from the migrated schema", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const insertRun = (runId: string, ordinal: number, instanceId: string, model: string) =>
        sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_instance_id, provider_thread_id,
            status, requested_at, completed_at, payload_json
          )
          VALUES (
            ${runId}, ${OWNER}, ${ordinal}, ${instanceId}, ${instanceId}, NULL,
            'completed', '2026-12-19T00:00:00.000Z', NULL,
            ${JSON.stringify({ modelSelection: { instanceId, model } })}
          )
        `;
      yield* insertRun("run-1", 1, "codex-default", "gpt-5.5");
      yield* insertRun("run-2", 2, "claude-default", "claude-opus-5-5");
      const directory = yield* GovernanceThreadDirectory;
      const facts = yield* directory.read(OWNER);
      assert.sameDeepMembers(
        [...facts.runModels],
        [
          { instanceId: "codex-default", model: "gpt-5.5" },
          { instanceId: "claude-default", model: "claude-opus-5-5" },
        ],
      );
    }).pipe(
      Effect.provide(
        layerThreadDirectory.pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
          Layer.provide(
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              botAuthority: ordinaryThreadAuthority,
              getThreadShell: () => Effect.succeed(null),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          ),
        ),
      ),
    ),
  );
});

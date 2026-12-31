import {
  BotExecutionContext,
  BotComputerId,
  RunAttemptId,
  BotInvocationId,
  BotLinkId,
  CheckpointId,
  CheckpointScopeId,
  NodeId,
  RunId,
  type OrchestrationV2ServerCommand,
  NO_GOVERNANCE_AUTHORITY,
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Command,
} from "@deva/contracts";
import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { layerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { layerFromAdapters } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import { withCreationProvenance } from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { BotExecutionPolicy } from "./BotPolicy.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ThreadConstitutionService } from "../orchestration-v2/ThreadConstitutionService.ts";
import { HandheldCompactionService } from "../orchestration-v2/HandheldCompactionService.ts";
import { OrchestrationEffectWorkerV2 } from "../orchestration-v2/EffectWorker.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { loadCaller } from "../mcp/threadAccess.ts";
import { make, withAdmission } from "./BotRunAuthority.ts";
import * as BotComputer from "./BotComputer.ts";
import * as BotStore from "./BotStore.ts";

const instanceId = ProviderInstanceId.make("sample");
const modelSelection = { instanceId, model: "sample" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("A protected turn must never open this driver."),
} as ProviderAdapter.ProviderAdapter["Service"];
const threadId = ThreadId.make("private");
const projectId = ProjectId.make("app");
const limit = { runtimeMode: "approval-required", interactionMode: "plan" } as const;
const grant = {
  threadId,
  commandId: CommandId.make("create"),
  messageId: MessageId.make("first"),
  limit,
  context: Schema.decodeSync(BotExecutionContext)({
    ref: { homeEnvironmentId: "home", botId: "office" },
    kind: "bot",
    audienceId: "operator",
    conversationId: "chat",
    generation: 1,
    invocationId: "invocation",
    source: "web",
    revision: 1,
    epoch: 1,
    policyDigest: "policy",
    target: { environmentId: "home", projectId, strategy: "local" },
    memoryGeneration: 1,
    fence: 7,
    expiresAt: "2099-01-01T00:00:00.000Z",
  }),
};
const create = {
  type: "thread.create",
  threadId,
  projectId,
  commandId: grant.commandId,
  modelSelection,
  title: "Office",
  ...limit,
  branch: null,
  worktreePath: null,
  createdBy: "user",
  creationSource: "web",
  initialMessage: { messageId: grant.messageId, text: "Check status", attachments: [] },
} as const;
const send = {
  type: "message.dispatch",
  threadId,
  commandId: CommandId.make("send"),
  messageId: MessageId.make("next"),
  createdBy: "user",
  creationSource: "web",
  text: "Next",
  attachments: [],
  dispatchMode: { type: "queue_after_active" },
} as const;
const directive = {
  ...send,
  createdBy: "system",
  creationSource: "server",
  freshContext: true,
  envelope: {
    origin: "system_event",
    eventType: "bot.directive",
    sourceId: grant.context.invocationId,
  },
} as const;
const directiveGrant = {
  ...grant,
  ownerLink: { linkId: BotLinkId.make("link"), linkRevision: 1, incarnation: "first" },
  commandId: send.commandId,
  messageId: send.messageId,
  context: { ...grant.context, source: "directive" },
} as const;
const ordinaryMessage = {
  ...send,
  commandId: CommandId.make("ordinary"),
  messageId: MessageId.make("ordinary"),
};
const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const definition = JSON.stringify({
    ref: grant.context.ref,
    revision: 1,
    state: "active",
    name: "Office",
    purpose: "Collect status",
    instructions: "Ask first",
    allowedProjects: [projectId],
    role: { kind: "bot", rights: ["direct"] },
    route: { primary: modelSelection, mode: "off", candidates: [] },
    limits: {
      queuedPerConversation: 8,
      queuedPerBot: 50,
      activePerBot: 1,
      startsPerDay: 10,
      activeMinutes: 10,
    },
    triggers: [],
    delivery: "deva_only",
    resources: {
      computer: { kind: "unassigned" },
      memory: { storeId: "store", generation: 1, revision: 1 },
    },
  });
  yield* sql`INSERT INTO bots VALUES ('home','office',1,1,1,'active','2026-01-01')`;
  yield* sql`INSERT INTO bot_revisions VALUES ('home','office',1,${definition})`;
  yield* sql`INSERT OR IGNORE INTO projection_projects
    (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Office', 'app', '[]', '2026-01-01', '2026-01-01')`;
});
const link = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO bot_owner_links
    SELECT 'home', 'office', 'link', 'home', ${projectId}, thread_id, 'first', 1, 1,
      revision, 'policy', '["direct"]', 'active', NULL
    FROM thread_constitutions WHERE thread_id = ${threadId}`;
});
function open(databaseLayer = Sqlite.layerMemory, permits = () => true) {
  return Layer.merge(
    databaseLayer,
    layerWithRegistry({ name: "bot-authority" }, layerFromAdapters([adapter]), {
      databaseLayer,
      runEffectWorker: false,
    }),
  ).pipe(Layer.provide(Layer.succeed(BotExecutionPolicy, { permits: () => Effect.sync(permits) })));
}

it("strips public Bot provenance before the server stamps a send", () => {
  const forged = {
    ...send,
    botOrigin: grant.context,
    botExecutionContext: grant.context,
    allowMergeOverride: true,
  };
  expect(withCreationProvenance(forged, { createdBy: "user", creationSource: "web" })).toEqual(
    send,
  );
});

it.effect(
  "rejects unadmitted commands and keeps the private marker after loss of the grant and association",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const engine = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      yield* withAdmission(grant, engine.dispatch(create));
      const constitutions = yield* ThreadConstitutionService;
      expect(yield* constitutions.authorityFor(threadId)).toEqual({
        threadRole: "none",
        ...NO_GOVERNANCE_AUTHORITY,
      });
      expect(
        yield* Effect.isFailure(
          constitutions.update({ threadId, threadDoc: "More rights" }, { kind: "user" }),
        ),
      ).toBe(true);
      const compact = yield* HandheldCompactionService;
      expect(yield* Effect.flip(compact.start({ threadId }))).toMatchObject({
        code: "invalid_state",
        cause: { _tag: "BotError" },
      });
      const admitted = { ...grant, commandId: send.commandId, messageId: send.messageId };
      for (const invalid of [
        { ...send, createdBy: "agent" as const },
        { ...send, envelope: directive.envelope },
        { ...send, text: "/compact" },
      ]) {
        expect(
          yield* withAdmission(admitted, engine.botAuthority.guard(threadId, invalid, create)).pipe(
            Effect.flip,
          ),
        ).toMatchObject({ _tag: "BotError" });
      }
      const commands: OrchestrationV2Command[] = [
        send,
        { ...send, scheduledTaskId: ScheduledTaskId.make("schedule") },
        { ...send, text: "/compact" },
        {
          type: "thread.runtime-mode.set",
          threadId,
          commandId: send.commandId,
          runtimeMode: "full-access",
        },
        { type: "provider.switch", threadId, commandId: send.commandId, modelSelection },
        {
          type: "thread.fork",
          sourceThreadId: threadId,
          targetThreadId: ThreadId.make("fork"),
          sourcePoint: { type: "latest_stable" },
          createdBy: "user",
          creationSource: "web",
          commandId: send.commandId,
        },
      ];
      for (const command of commands)
        expect(yield* Effect.isFailure(engine.dispatch(command))).toBe(true);
      yield* sql`DELETE FROM bot_run_grants`;
      yield* sql`DELETE FROM bot_run_origins`;
      expect(yield* Effect.isFailure(engine.dispatch(send))).toBe(true);
      expect(yield* Effect.isFailure(engine.botAuthority.genericTools({ threadId }))).toBe(true);
    }).pipe(Effect.provide(open())),
);

it.effect(
  "reopens a pruned queue with its admitted limit and checks live policy and epoch again",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const filename = path.join(yield* fs.makeTempDirectoryScoped(), "app.sqlite");
      const reopen = () =>
        open(
          Sqlite.layerFromPath(filename).pipe(Layer.provide(NodeServices.layer), Layer.orDie),
          () => roleExists,
        );
      let roleExists = true;
      yield* Effect.gen(function* () {
        yield* seed;
        const engine = yield* OrchestratorV2;
        const sql = yield* SqlClient.SqlClient;
        yield* withAdmission(grant, engine.dispatch(create));
        yield* withAdmission(
          {
            ...grant,
            commandId: send.commandId,
            messageId: send.messageId,
            context: {
              ...grant.context,
              invocationId: BotInvocationId.make("queued"),
            },
          },
          engine.dispatch(send),
        );
        yield* sql`DELETE FROM orchestration_v2_events`;
      }).pipe(Effect.provide(reopen()));
      yield* Effect.gen(function* () {
        const engine = yield* OrchestratorV2;
        const sql = yield* SqlClient.SqlClient;
        const { thread, runs } = yield* engine.getThreadRecords(threadId, ["runs"]);
        const queued = runs.find((run) => run.status === "queued")!;
        expect((yield* engine.botAuthority.restore(threadId, queued, thread))?.limit).toEqual(
          limit,
        );
        const worker = yield* OrchestrationEffectWorkerV2;
        yield* worker.drain();
        const errors = yield* sql`SELECT last_error FROM orchestration_v2_effect_outbox`;
        expect(JSON.stringify(errors)).toContain("isolated provider session");
        roleExists = false;
        expect(yield* Effect.isFailure(engine.botAuthority.restore(threadId, queued, thread))).toBe(
          true,
        );
        roleExists = true;
        yield* sql`UPDATE bots SET epoch=2`;
        expect(yield* Effect.isFailure(engine.botAuthority.restore(threadId, queued, thread))).toBe(
          true,
        );
        yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed', payload_json=json_set(payload_json,'$.status','completed') WHERE run_id<>${queued.id}`;
        yield* engine.resumeQueuedRuns;
        expect(
          (yield* engine.getThreadRecords(threadId, ["runs"])).runs.some(
            (run) => run.status === "starting",
          ),
        ).toBe(false);
      }).pipe(Effect.provide(reopen()));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "keeps a directive on one Owner attempt and refuses its late caller on the next turn",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const engine = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      yield* engine.dispatch({
        ...create,
        constitution: { threadRole: "owner" },
        initialMessage: undefined,
      });
      expect(
        yield* Effect.isFailure(
          withAdmission(directiveGrant, engine.botAuthority.guard(threadId, directive, create)),
        ),
      ).toBe(true);
      yield* link;
      const stale = {
        ...directiveGrant,
        ownerLink: { ...directiveGrant.ownerLink, incarnation: "old" },
      };
      expect(
        yield* Effect.isFailure(
          withAdmission(stale, engine.botAuthority.guard(threadId, directive, create)),
        ),
      ).toBe(true);
      for (const invalid of [
        { ...directive, text: "/compact" },
        { ...directive, requiresIdleAfterRunId: RunId.make("prior") },
        { ...directive, modelSelection: { ...modelSelection, model: "other" } },
        { ...directive, createdBy: "agent" as const },
        { ...directive, envelope: { ...directive.envelope, sourceId: "other" } },
        { ...directive, envelope: undefined },
      ]) {
        expect(
          yield* withAdmission(
            directiveGrant,
            engine.botAuthority.guard(threadId, invalid, create),
          ).pipe(Effect.flip),
        ).toMatchObject({ _tag: "BotError" });
      }
      yield* withAdmission(directiveGrant, engine.dispatch(directive));
      const [run] = (yield* engine.getThreadRecords(threadId, ["runs"])).runs;
      const botAttempt = { runId: run!.id, attemptId: run!.activeAttemptId!, fence: 7 };
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='running' WHERE run_id=${botAttempt.runId}`;
      expect(
        yield* engine.botAuthority.withAttempt(threadId, botAttempt, DispatchModeLimit),
      ).toEqual(limit);
      expect(
        yield* Effect.flip(engine.botAuthority.genericTools({ threadId, botAttempt })),
      ).toMatchObject({
        reason: "source_denied",
      });
      expect(
        yield* Effect.isFailure(
          engine.botAuthority.checkAttempt(threadId, { ...botAttempt, fence: 6 }),
        ),
      ).toBe(true);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed', payload_json=json_set(payload_json,'$.status','completed') WHERE run_id=${botAttempt.runId}`;
      const source = {
        commandId: send.commandId,
        createdBy: "user",
        creationSource: "web",
        sourceThreadId: threadId,
        targetThreadId: ThreadId.make("another"),
        sourcePoint: { type: "latest_stable" },
      } as const;
      const parent = {
        commandId: send.commandId,
        parentThreadId: threadId,
        parentRunId: botAttempt.runId,
        parentNodeId: NodeId.make("node"),
        task: "Check",
        modelSelection,
      } as const;
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json=json_set(payload_json,'$.checkpointId','point') WHERE run_id=${botAttempt.runId}`;
      yield* sql`INSERT INTO orchestration_v2_projection_checkpoints VALUES ('point',${threadId},'scope',${botAttempt.runId},'node',NULL,1,1,'captured','2026-01-01','{}')`;
      const references: OrchestrationV2ServerCommand[] = [
        { ...source, type: "thread.fork" },
        { ...source, type: "thread.merge_back" },
        {
          type: "checkpoint.rollback",
          threadId,
          commandId: send.commandId,
          scopeId: CheckpointScopeId.make("scope"),
          checkpointId: CheckpointId.make("point"),
        },
        {
          type: "delegated_task.request",
          ...parent,
          ...limit,
          createdBy: "user",
          creationSource: "web",
        },
        {
          type: "delegated_task.remote.request",
          ...parent,
          driver: adapter.driver,
          remoteChild: {
            environmentId: grant.context.ref.homeEnvironmentId,
            threadId,
            label: "Office",
          },
        },
        {
          type: "queued-run.reorder",
          threadId,
          commandId: send.commandId,
          runId: RunId.make("other"),
          beforeRunId: botAttempt.runId,
        },
      ];
      for (const reference of references) {
        expect(
          yield* Effect.flip(engine.botAuthority.guard(threadId, reference, null)),
        ).toMatchObject({ _tag: "BotError" });
      }
      yield* sql`DELETE FROM orchestration_v2_projection_checkpoints`;
      yield* engine.dispatch({
        type: "thread.settle",
        threadId,
        commandId: CommandId.make("settle"),
      });
      expect((yield* engine.getThreadRecords(threadId, ["runs"])).thread.settledOverride).toBe(
        "settled",
      );
      yield* engine.dispatch({
        type: "thread.unsettle",
        reason: "user",
        threadId,
        commandId: CommandId.make("unsettle"),
      });
      yield* engine.dispatch(ordinaryMessage);
      const constitutions = yield* ThreadConstitutionService;
      const helperId = ThreadId.make("helper");
      yield* constitutions.initializeForThread(
        helperId,
        { threadRole: "answerer", pairedOwnerThreadId: threadId },
        { kind: "user" },
      );
      expect((yield* constitutions.getSummary(helperId))?.pairedOwnerThreadId).toBe(threadId);
      expect((yield* constitutions.forProvider(helperId))?.renderedText).toContain(threadId);
      expect(yield* constitutions.authorityFor(threadId)).toEqual({
        threadRole: "owner",
        canWrite: true,
        canMerge: true,
        canSpawn: true,
      });
      yield* constitutions.update({ threadId, threadDoc: "Project rules" }, { kind: "user" });
      expect(
        yield* Effect.flip(
          loadCaller().pipe(
            Effect.provideService(McpInvocationContext, {
              environmentId: grant.context.ref.homeEnvironmentId,
              capabilities: new Set(["orchestration"] as const),
              issuedAt: 1,
              requestNamespace: "sample",
              thread: {
                threadId,
                botAttempt,
                providerInstanceId: instanceId,
                providerSessionId: "expired",
              },
              client: undefined,
            }),
          ),
        ),
      ).toMatchObject({ code: "orchestration_error" });
      yield* engine.botAuthority.genericTools({ threadId });
      expect(yield* Effect.isFailure(engine.botAuthority.checkAttempt(threadId, botAttempt))).toBe(
        true,
      );
      expect(
        yield* Effect.isFailure(engine.botAuthority.genericTools({ threadId, botAttempt })),
      ).toBe(true);
    }).pipe(Effect.provide(open())),
);

it.effect("holds a revoked directive during recovery and starts an unrelated Owner send", () =>
  Effect.gen(function* () {
    yield* seed;
    const engine = yield* OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    yield* engine.dispatch({ ...create, constitution: { threadRole: "owner" } });
    yield* link;
    yield* withAdmission(directiveGrant, engine.dispatch(directive));
    const { thread, runs } = yield* engine.getThreadRecords(threadId, ["runs"]);
    const queued = runs.find((run) => run.status === "queued")!;
    expect(queued.userMessageId).toBe(send.messageId);
    const settings = yield* ServerSettingsService;
    const authority = yield* make().pipe(
      Effect.provideService(BotExecutionPolicy, { permits: () => Effect.succeed(true) }),
    );
    yield* sql`UPDATE thread_constitutions SET custom_role_id='sample' WHERE thread_id=${threadId}`;
    expect(yield* authority.restore(threadId, queued, thread)).toEqual(directiveGrant);
    yield* settings.updateSettings({ threadCustomRoles: [] });
    expect(yield* Effect.flip(authority.restore(threadId, queued, thread))).toMatchObject({
      _tag: "BotError",
    });
    yield* sql`UPDATE thread_constitutions SET custom_role_id=NULL WHERE thread_id=${threadId}`;
    yield* sql`UPDATE bot_owner_links SET state='revoked',revision=2`;
    expect(yield* Effect.flip(authority.restore(threadId, queued, thread))).toMatchObject({
      _tag: "BotError",
    });
    yield* sql`UPDATE bots SET epoch=2`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed',payload_json=json_set(payload_json,'$.status','completed') WHERE run_id<>${queued.id}`;
    yield* engine.resumeQueuedRuns;
    yield* engine.dispatch(ordinaryMessage);
    const after = (yield* engine.getThreadRecords(threadId, ["runs"])).runs;
    expect(after.find((run) => run.id === queued.id)?.status).toBe("queued");
    expect(after.find((run) => run.status === "starting")?.userMessageId).toBe(
      ordinaryMessage.messageId,
    );
    const workerId = ThreadId.make("worker");
    yield* engine.dispatch({
      ...create,
      threadId: workerId,
      commandId: CommandId.make("worker"),
      initialMessage: undefined,
      constitution: { threadRole: "worker" },
    });
    expect(yield* (yield* ThreadConstitutionService).authorityFor(workerId)).toEqual({
      threadRole: "worker",
      canWrite: true,
      canMerge: false,
      canSpawn: false,
    });
  }).pipe(
    Effect.provide(
      Layer.merge(
        open(),
        ServerSettingsService.layerTest({
          threadCustomRoles: [
            { id: "sample", baseRole: "owner", name: "Office", prompt: "", deny: ["write"] },
          ],
        }),
      ),
    ),
  ),
);

it.effect(
  "requires a private target lease and an isolated supervised profile with no fallback",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const { ref, invocationId, fence } = grant.context;
      const { definition } = yield* (yield* BotStore.make(ref.homeEnvironmentId)).get(ref.botId);
      const approved = { ...grant, context: { ...grant.context, computerGeneration: 1 } };
      const attempt = { fence, runId: RunId.make("run"), attemptId: RunAttemptId.make("attempt") };
      const guest = { kind: "personal", computerId: BotComputerId.make("guest") } as const;
      const host = { kind: "host", environmentId: ref.homeEnvironmentId } as const;
      const profile = {
        selection: modelSelection,
        driver: adapter.driver,
        revision: 1,
        isolated: true,
        nativeMemoryDisabled: true,
        restrictedTools: true,
        approvals: true,
        stop: true,
      };
      const target = {
        ref,
        computer: guest,
        online: true,
        generation: 1,
        trustedPrivateHost: false,
        profile,
        lease: { ...attempt, invocationId },
        openSession: () => Effect.die("Unexpected launch"),
      };
      const fake = BotComputer.fakeGuest(target);
      const computer = yield* BotComputer.BotComputer.pipe(
        Effect.provide(BotComputer.layer(fake.resolve)),
      );
      const placed = { ...definition, resources: { ...definition.resources, computer: guest } };
      const acquire = computer.acquire(approved, attempt, placed);
      expect(yield* acquire).toEqual(target);
      fake.setOnline(false);
      expect((yield* Effect.flip(acquire)).reason).toBe("computer_offline");
      for (const changed of [
        { ...target, generation: 2 },
        { ...target, computer: { ...guest, computerId: BotComputerId.make("other") } },
        { ...target, lease: { ...target.lease, attemptId: RunAttemptId.make("old") } },
        { ...target, lease: { ...target.lease, fence: 2 } },
        { ...target, profile: { ...profile, nativeMemoryDisabled: false } },
        { ...target, profile: { ...profile, isolated: false } },
        { ...target, profile: { ...profile, restrictedTools: false } },
        { ...target, profile: { ...profile, approvals: false } },
        { ...target, profile: { ...profile, stop: false } },
        ...["antigravity", "opencode", "pi", "acpRegistry"].map((name) => ({
          ...target,
          profile: { ...profile, driver: ProviderDriverKind.make(name) },
        })),
      ]) {
        fake.replace(changed);
        expect(yield* Effect.isFailure(acquire)).toBe(true);
      }
      fake.replace(target);
      expect(yield* Effect.isFailure(computer.acquire(approved, attempt, definition))).toBe(true);
      for (const route of [
        { ...definition.route, mode: "auto" as const },
        { ...definition.route, candidates: [modelSelection] },
      ])
        expect(
          yield* Effect.isFailure(computer.acquire(approved, attempt, { ...placed, route })),
        ).toBe(true);
      const local = { ...definition, resources: { ...definition.resources, computer: host } };
      let trustedPrivateHost = false;
      const controller = yield* BotComputer.BotComputer.pipe(
        Effect.provide(
          BotComputer.layer(() =>
            Effect.succeed({ ...target, computer: host, trustedPrivateHost }),
          ),
        ),
      );
      expect(yield* Effect.isFailure(controller.acquire(approved, attempt, local))).toBe(true);
      trustedPrivateHost = true;
      expect((yield* controller.acquire(approved, attempt, local)).computer).toEqual(host);
      expect(yield* Effect.isFailure(controller.acquire(approved, attempt, placed))).toBe(true);
      expect(yield* Effect.isFailure(controller.acquire(grant, attempt, local))).toBe(true);
      expect(
        yield* Effect.isFailure(
          controller.acquire(
            { ...approved, context: { ...approved.context, source: "channel" } },
            attempt,
            local,
          ),
        ),
      ).toBe(true);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

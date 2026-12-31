import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
  RunId,
  ThreadId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ordinaryThreadAuthority } from "../../../../testkit/OrdinaryThreadAuthority.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as CoordinatorQueueService from "../../../orchestration-v2/CoordinatorQueueService.ts";
import * as ThreadConstitutionService from "../../../orchestration-v2/ThreadConstitutionService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import { runMigrations } from "../../../persistence/Migrations.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { layer as ThreadHandlersLayer, normalizeAnswerKeys, queueEntry } from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";

it("queueEntry cuts queued text at a whole grapheme", () => {
  const runId = RunId.make("run-1");
  const entry = (text: string) =>
    queueEntry(
      {
        runs: [{ id: runId, status: "queued", userMessageId: MessageId.make("message-1") }],
        messages: [{ id: MessageId.make("message-1"), text }],
      } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
      runId,
      1000,
    );

  expect(entry(`${"a".repeat(999)}🇺🇸`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry(`${"a".repeat(999)}ကါ`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry("a".repeat(1000))).toMatchObject({ text: "a".repeat(1000), truncated: false });
});

it("normalizeAnswerKeys unwraps a quoted key only when it uniquely matches a question id", () => {
  expect(normalizeAnswerKeys({ '"0"': "Allow" }, new Set(["0"]))).toEqual({ "0": "Allow" });

  const withQuotes = 'Should I update "fs_backend.py"?';
  expect(
    normalizeAnswerKeys({ [JSON.stringify(withQuotes)]: "Yes" }, new Set([withQuotes])),
  ).toEqual({ [withQuotes]: "Yes" });
  expect(normalizeAnswerKeys({ [`"${withQuotes}"`]: "Yes" }, new Set([withQuotes]))).toEqual({
    [withQuotes]: "Yes",
  });

  for (const [answers, ids] of [
    [{ '"0"': "Literal" }, ['"0"']],
    [{ "0": "Direct", '"0"': "Quoted" }, ["0"]],
    [{ '"a\\"b"': "First", '"a"b"': "Second" }, ['a"b']],
    [{ '"99"': "Unknown" }, ["0"]],
  ] as const) {
    expect(normalizeAnswerKeys(answers, new Set(ids))).toBe(answers);
  }
});

it.effect(
  "deva_thread_constitution_read allows outside clients and deva_thread_constitution_update dispatches thread.constitution-summary.set",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:mcp-constitution");
      const shell = McpToolAccessTestkit.liveThreadShell(threadId);
      const projection = McpToolAccessTestkit.idleThreadProjection(shell);
      const dispatched: Array<OrchestrationV2ServerCommand> = [];

      const database = NodeSqliteClient.layer({ filename: ":memory:" });
      const constitutionsLayer = ThreadConstitutionService.layer.pipe(Layer.provide(database));
      const threadManagementLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
        botAuthority: ordinaryThreadAuthority,
        getThreadShell: () => Effect.succeed(shell),
        getThreadRecords: () => Effect.succeed(projection),
        getProjectThreadRecords: () => Effect.succeed(projection),
        dispatch: (command: OrchestrationV2ServerCommand) =>
          Effect.sync(() => {
            dispatched.push(command);
            return { sequence: dispatched.length };
          }),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]);

      const outsideScope: McpInvocationContext.McpInvocationScope = {
        environmentId: EnvironmentId.make("env:mcp-constitution"),
        requestNamespace: "client:outside",
        thread: undefined,
        client: {
          sessionId: "client-1",
          label: "Outside client",
          access: "full-access",
        },
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      const baseDeps = Layer.mergeAll(
        database,
        constitutionsLayer,
        threadManagementLayer,
        NodeCrypto.layerSecureRandom,
        Layer.succeed(McpInvocationContext.McpInvocationContext, outsideScope),
        Layer.succeed(
          ThreadSearch.ThreadSearch,
          {} as unknown as ThreadSearch.ThreadSearch["Service"],
        ),
        Layer.succeed(
          ProviderRegistry.ProviderRegistry,
          {} as unknown as ProviderRegistry.ProviderRegistry["Service"],
        ),
        Layer.succeed(
          CoordinatorQueueService.CoordinatorQueueService,
          {} as unknown as CoordinatorQueueService.CoordinatorQueueService["Service"],
        ),
        Layer.succeed(
          ScheduledTasks.ScheduledTaskService,
          {} as unknown as ScheduledTasks.ScheduledTaskService["Service"],
        ),
      );

      const fullLayer = Layer.merge(
        baseDeps,
        McpToolAccess.HandlersLayer.layer(ThreadHandlersLayer).pipe(Layer.provide(baseDeps)),
      );

      yield* Effect.gen(function* () {
        yield* runMigrations();
        const handlers = yield* ThreadToolkit;

        // Outside client can update constitution, which publishes thread.constitution-summary.set.
        const updatedParts = yield* handlers
          .handle("deva_thread_constitution_update", {
            threadId,
            threadRole: "reviewer",
            threadDoc: "Audit carefully.",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        const updated = updatedParts.at(-1)!;
        expect(updated.isFailure).toBe(false);
        expect(dispatched).toHaveLength(1);
        expect(dispatched[0]).toMatchObject({
          type: "thread.constitution-summary.set",
          threadId,
          constitutionSummary: {
            threadRole: "reviewer",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: true,
          },
        });

        // Outside client can symmetrically read the updated constitution.
        const readParts = yield* handlers
          .handle("deva_thread_constitution_read", { threadId })
          .pipe(Stream.unwrap, Stream.runCollect);
        const read = readParts.at(-1)!;
        expect(read.isFailure).toBe(false);
        expect(read.result).toMatchObject({
          constitution: {
            threadRole: "reviewer",
            revision: 1,
            threadDoc: "Audit carefully.",
          },
        });
      }).pipe(Effect.provide(fullLayer));
    }),
);

it.effect("thread callers edit only descendant constitutions and read-only roles are refused", () =>
  Effect.gen(function* () {
    const orch = ThreadId.make("thread:orch");
    const child = ThreadId.make("thread:child");
    const sibling = ThreadId.make("thread:sibling");
    const reviewer = ThreadId.make("thread:reviewer");
    const fork = ThreadId.make("thread:fork");
    const forkOfChild = ThreadId.make("thread:fork-of-child");
    const subagent = ThreadId.make("thread:subagent");
    const cycleA = ThreadId.make("thread:cycle-a");
    const cycleB = ThreadId.make("thread:cycle-b");
    const shellOf = (
      id: ThreadId,
      parentThreadId: ThreadId | null = null,
      extra: {
        readonly relationshipToParent?: "fork" | "subagent";
        readonly hierarchyParentThreadId?: ThreadId;
      } = {},
    ) => {
      const shell = McpToolAccessTestkit.liveThreadShell(id);
      return {
        ...shell,
        lineage: {
          ...shell.lineage,
          parentThreadId,
          relationshipToParent: extra.relationshipToParent ?? null,
        },
        hierarchyParentThreadId: extra.hierarchyParentThreadId ?? null,
        // The stub edges stand for launch edges, which the server marks trusted.
        hierarchyParentTrusted: extra.hierarchyParentThreadId !== undefined,
      };
    };
    // A chain longer than the walk's depth cap ends at the Orch, out of reach.
    const deep = Array.from({ length: 70 }, (_, index) => ThreadId.make(`thread:deep-${index}`));
    // A corrupt cycle where the target points at the caller, but the way back is longer than the
    // walk's depth cap. Exhaustion must not count as "no mutual descent".
    const loopCaller = ThreadId.make("thread:loop-caller");
    const loopTarget = ThreadId.make("thread:loop-target");
    const loop = Array.from({ length: 65 }, (_, index) => ThreadId.make(`thread:loop-${index}`));
    const shells = new Map([
      [orch, shellOf(orch)],
      [child, shellOf(child, orch)],
      [sibling, shellOf(sibling)],
      [reviewer, shellOf(reviewer, orch)],
      // A fork is not a child of its source. It inherits the source's hierarchy parent.
      [fork, shellOf(fork, orch, { relationshipToParent: "fork" })],
      [
        forkOfChild,
        shellOf(forkOfChild, child, {
          relationshipToParent: "fork",
          hierarchyParentThreadId: orch,
        }),
      ],
      // A subagent always belongs to its lineage parent.
      [
        subagent,
        shellOf(subagent, orch, {
          relationshipToParent: "subagent",
          hierarchyParentThreadId: sibling,
        }),
      ],
      [cycleA, shellOf(cycleA, null, { hierarchyParentThreadId: cycleB })],
      [cycleB, shellOf(cycleB, null, { hierarchyParentThreadId: cycleA })],
      ...deep.map((id, index) => [id, shellOf(id, deep[index + 1] ?? orch)] as const),
      [loopCaller, shellOf(loopCaller, loop[0]!)],
      ...loop.map((id, index) => [id, shellOf(id, loop[index + 1] ?? loopTarget)] as const),
      [loopTarget, shellOf(loopTarget, loopCaller)],
    ]);
    const database = NodeSqliteClient.layer({ filename: ":memory:" });
    const settings = ServerSettings.layerTest({
      threadCustomRoles: [
        { id: "release-lead", name: "Release Lead", baseRole: "worker", deny: [], prompt: "" },
      ],
    });
    const constitutionsLayer = ThreadConstitutionService.layer.pipe(
      Layer.provide(Layer.merge(database, settings)),
    );
    const threadManagementLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
      botAuthority: ordinaryThreadAuthority,
      getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
      // No thread has a stored hierarchy change, so every parent edge counts as launched.
      getThreadRecords: (id: ThreadId) =>
        Effect.succeed(McpToolAccessTestkit.idleThreadProjection(shells.get(id)!)),
      getProjectThreadRecords: (input: { readonly threadId: ThreadId }) =>
        Effect.succeed(McpToolAccessTestkit.idleThreadProjection(shells.get(input.threadId)!)),
      dispatch: () => Effect.succeed({ sequence: 1 }),
    } as unknown as ThreadManagement.ThreadManagementService["Service"]);
    const baseDeps = Layer.mergeAll(
      database,
      settings,
      constitutionsLayer,
      threadManagementLayer,
      NodeCrypto.layerSecureRandom,
      Layer.succeed(
        ThreadSearch.ThreadSearch,
        {} as unknown as ThreadSearch.ThreadSearch["Service"],
      ),
      Layer.succeed(
        ProviderRegistry.ProviderRegistry,
        {} as unknown as ProviderRegistry.ProviderRegistry["Service"],
      ),
      Layer.succeed(
        CoordinatorQueueService.CoordinatorQueueService,
        {} as unknown as CoordinatorQueueService.CoordinatorQueueService["Service"],
      ),
      Layer.succeed(
        ScheduledTasks.ScheduledTaskService,
        {} as unknown as ScheduledTasks.ScheduledTaskService["Service"],
      ),
    );
    const fullLayer = Layer.merge(
      baseDeps,
      McpToolAccess.HandlersLayer.layer(ThreadHandlersLayer).pipe(Layer.provide(baseDeps)),
    );
    const scopeOf = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
      environmentId: EnvironmentId.make("env:mcp-constitution"),
      requestNamespace: `thread:${threadId}`,
      thread: {
        threadId,
        providerSessionId: `session:${threadId}`,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    });

    yield* Effect.gen(function* () {
      yield* runMigrations();
      const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;
      const user = { kind: "user" } as const;
      yield* constitutions.update({ threadId: orch, threadRole: "orch" }, user);
      yield* constitutions.update({ threadId: loopCaller, threadRole: "orch" }, user);
      yield* constitutions.update({ threadId: reviewer, threadRole: "reviewer" }, user);
      yield* constitutions.update(
        { threadId: child, threadRole: "worker", customRoleId: "release-lead" },
        user,
      );
      const handlers = yield* ThreadToolkit;
      const call = (caller: ThreadId, name: "update" | "read", params: object) =>
        handlers
          .handle(
            name === "update" ? "deva_thread_constitution_update" : "deva_thread_constitution_read",
            params as never,
          )
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((parts) => parts.at(-1)!),
            Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
          );

      // P2: an Orch edits a descendant, but not a sibling.
      const descendant = yield* call(orch, "update", {
        threadId: child,
        threadDoc: "Child notes.",
      });
      expect(descendant.isFailure).toBe(false);
      const unrelated = yield* call(orch, "update", { threadId: sibling, threadDoc: "Injected." });
      expect(unrelated.isFailure).toBe(true);
      expect(JSON.stringify(unrelated.result)).toContain("does not descend");

      // Issue 147: the walk follows the effective parent, as hierarchy broadcasts do.
      for (const [target, allowed] of [
        [fork, false],
        [forkOfChild, true],
        [subagent, true],
        [cycleA, false],
        [deep[0]!, false],
      ] as const) {
        const result = yield* call(orch, "update", { threadId: target, threadDoc: "Notes." });
        expect(result.isFailure, target).toBe(!allowed);
      }
      expect((yield* call(orch, "update", { threadId: deep[10]!, threadDoc: "x" })).isFailure).toBe(
        false,
      );
      const longCycle = yield* call(loopCaller, "update", { threadId: loopTarget, threadDoc: "x" });
      expect(longCycle.isFailure).toBe(true);
      expect(JSON.stringify(longCycle.result)).toContain("does not descend");

      // F4: the gate refuses a write tool to a read-only reviewer, even on its own thread.
      const readOnly = yield* call(reviewer, "update", { threadId: reviewer, threadDoc: "x" });
      expect(readOnly.isFailure).toBe(true);
      expect(JSON.stringify(readOnly.result)).toContain("read-only");

      // N2: the rendered text names the custom role from settings.
      const read = yield* call(orch, "read", { threadId: child });
      expect(read.isFailure).toBe(false);
      expect(JSON.stringify(read.result)).toContain("Release Lead");
    }).pipe(Effect.provide(fullLayer));
  }),
);

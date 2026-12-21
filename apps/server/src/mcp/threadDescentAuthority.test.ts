import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  type GovernanceRoleId,
  ThreadId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadConstitutionService from "../orchestration-v2/ThreadConstitutionService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import {
  call,
  failureCode,
  instanceId,
  launch,
  makeTestLayer,
  projectId,
  claudeCode,
  laptop,
  trusted,
} from "../../testkit/McpThreadHarness.ts";

// Issue 147: authority over a thread follows the effective parent chain, the one that
// hierarchy broadcasts use, and an agent cannot adopt a thread to gain that authority.

const agent = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:box"),
  requestNamespace: `session:${threadId}`,
  thread: { threadId, providerSessionId: `session:${threadId}`, providerInstanceId: instanceId },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  threadGroups: true,
});

const setRole = (threadId: ThreadId, threadRole: GovernanceRoleId) =>
  ThreadConstitutionService.ThreadConstitutionService.pipe(
    Effect.flatMap((constitutions) =>
      constitutions.update({ threadId, threadRole }, { kind: "user" }),
    ),
  );

/** A user's root thread with an active run, so its agent can call tools. */
const rootThread = (name: string, threadRole?: GovernanceRoleId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`thread:descent-${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:descent-${name}`),
      threadId,
      projectId,
      title: name,
      modelSelection: { instanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* startRun(threadId);
    if (threadRole !== undefined) yield* setRole(threadId, threadRole);
    return threadId;
  });

const startRun = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.pipe(
    Effect.flatMap((orchestrator) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`start:${threadId}`),
        threadId,
        messageId: MessageId.make(`message:${threadId}`),
        text: "Go.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      }),
    ),
  );

const editDoc = (caller: ThreadId, threadId: ThreadId, threadDoc: string) =>
  call(agent(caller), "deva_thread_constitution_update", { threadId, threadDoc });

const reparent = (caller: ThreadId, threadId: ThreadId, parentThreadId: ThreadId | null) =>
  call(agent(caller), "deva_thread_organize", {
    threadId,
    action: "set_hierarchy",
    parentThreadId,
  });

const hierarchyParent = (threadId: ThreadId) =>
  ProjectionStore.ProjectionStoreV2.pipe(
    Effect.flatMap((projections) => projections.getThreadShell(threadId)),
    Effect.map((shell) => shell?.hierarchyParentThreadId ?? null),
  );

const edgeTrusted = (threadId: ThreadId) =>
  ProjectionStore.ProjectionStoreV2.pipe(
    Effect.flatMap((projections) => projections.getThreadShell(threadId)),
    Effect.map((shell) => shell?.hierarchyParentTrusted === true),
  );

/**
 * Dispatches thread.hierarchy.set. With a session actor it takes the WebSocket path, which sets the
 * actor from the session. The command always claims a user actor, so the test also covers a forge.
 */
const hierarchySet = (
  name: string,
  threadId: ThreadId,
  fields: { readonly parentThreadId?: ThreadId | null; readonly role?: "review" },
  session?: "user" | "agent",
) =>
  Orchestrator.OrchestratorV2.pipe(
    Effect.flatMap((orchestrator) => {
      const command = {
        type: "thread.hierarchy.set" as const,
        commandId: CommandId.make(`hierarchy:${name}`),
        threadId,
        ...fields,
      };
      return orchestrator.dispatch(
        session === undefined
          ? command
          : (ThreadManagementService.withCreationProvenance(
              { ...command, createdBy: "user" },
              { createdBy: session, creationSource: "web" },
            ) as typeof command),
      );
    }),
  );

/** An Orch with an active run, launched under `owner`. */
const directingOrch = (owner: ThreadId, name: string) =>
  Effect.gen(function* () {
    const orch = yield* launch(agent(owner), `Orch: ${name}`);
    yield* startRun(orch);
    yield* setRole(orch, "orch");
    return orch;
  });

const deniedWith = (
  result: { readonly isError?: boolean | undefined; readonly content: ReadonlyArray<unknown> },
  text: string,
  label: string,
) => {
  assert.equal(failureCode(result as never), "capability_denied", label);
  assert.include(JSON.stringify(result.content), text, label);
};

it.layer(makeTestLayer())("thread descent authority", (it) => {
  it.effect("an Owner edits the constitution of a child it launched", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("owner", "owner");
      const child = yield* launch(agent(owner), "Orch: child");
      yield* startRun(child);
      const grandchild = yield* launch(agent(child), "Build: grandchild");
      assert.equal(yield* hierarchyParent(child), owner);

      const edited = yield* editDoc(owner, child, "Child notes.");
      assert.isFalse(edited.isError, JSON.stringify(edited.content));
      // A deeper descendant follows the same chain.
      const deep = yield* editDoc(owner, grandchild, "Grandchild notes.");
      assert.isFalse(deep.isError, JSON.stringify(deep.content));
    }),
  );

  it.effect("refuses edits to threads outside the caller's subtree", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("matrix-owner", "owner");
      const child = yield* launch(agent(owner), "Orch: child");
      const sibling = yield* launch(agent(owner), "Build: sibling");
      yield* startRun(child);
      yield* setRole(child, "orch");
      const unrelated = yield* rootThread("matrix-unrelated");
      const otherOwner = yield* rootThread("matrix-other-owner", "owner");

      for (const [label, target] of [
        ["sibling", sibling],
        ["parent", owner],
        ["unrelated root", unrelated],
        ["another Owner", otherOwner],
      ] as const) {
        deniedWith(yield* editDoc(child, target, "Injected."), "does not descend", label);
      }
    }),
  );

  it.effect("refuses an agent that changes the parent of an existing thread", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("adopt-owner", "owner");
      const orch = yield* launch(agent(owner), "Orch: adopt");
      yield* startRun(orch);
      yield* setRole(orch, "orch");
      const sibling = yield* launch(agent(owner), "Build: adopt sibling");
      const worker = yield* launch(agent(orch), "Build: adopt worker");
      yield* startRun(worker);
      const orphan = yield* rootThread("adopt-orphan");

      const noReparent = "does not change the parent";
      // An unrelated root thread cannot be adopted and then edited.
      deniedWith(yield* reparent(orch, orphan, orch), noReparent, "adopt orphan");
      deniedWith(yield* editDoc(orch, orphan, "Injected."), "does not descend", "edit orphan");
      assert.equal(yield* hierarchyParent(orphan), null);
      // No agent moves or detaches a thread, even one it directs.
      deniedWith(yield* reparent(owner, sibling, orch), noReparent, "owner moves");
      deniedWith(yield* reparent(owner, worker, null), noReparent, "owner detaches");
      deniedWith(yield* reparent(orch, orch, null), noReparent, "self detach");
      deniedWith(yield* reparent(worker, worker, owner), noReparent, "self re-parent");
      assert.equal(yield* hierarchyParent(sibling), owner);
      assert.equal(yield* hierarchyParent(worker), orch);
    }),
  );

  it.effect(
    "refuses a linked client that changes a parent, and keeps its other organize actions",
    () =>
      Effect.gen(function* () {
        const owner = yield* rootThread("link-owner", "owner");
        const orch = yield* launch(agent(owner), "Orch: link");
        const target = yield* launch(agent(owner), "Build: link target");
        const noReparent = "does not change the parent";
        const organize = (args: Record<string, unknown>) =>
          call(trusted, "deva_thread_organize", { threadId: target, ...args });

        deniedWith(
          yield* organize({ action: "set_hierarchy", parentThreadId: orch }),
          noReparent,
          "link moves",
        );
        deniedWith(
          yield* organize({ action: "set_hierarchy", parentThreadId: null }),
          noReparent,
          "link detaches",
        );
        assert.equal(yield* hierarchyParent(target), owner);
        const role = yield* organize({ action: "set_hierarchy", hierarchyRole: "review" });
        assert.isFalse(role.isError, JSON.stringify(role.content));
        const pinned = yield* organize({ action: "pin" });
        assert.isFalse(pinned.isError, JSON.stringify(pinned.content));
      }),
  );

  it.effect("refuses a constitution edit from a linked environment, own threads included", () =>
    Effect.gen(function* () {
      const local = yield* rootThread("linked-edit-local");
      const ownLaunch = yield* launch(laptop, "Build: linked edit own");
      const refusal = "linked environment does not edit a constitution";
      const edit = (scope: McpInvocationContext.McpInvocationScope, threadId: ThreadId) =>
        call(scope, "deva_thread_constitution_update", { threadId, threadDoc: "From a link." });

      deniedWith(yield* edit(trusted, local), refusal, "full-access link on a local thread");
      deniedWith(yield* edit(laptop, ownLaunch), refusal, "link on its own thread");
      // An outside client that is not linked keeps the current rules.
      const plain = yield* edit(claudeCode, local);
      assert.isFalse(plain.isError, JSON.stringify(plain.content));
    }),
  );

  it.effect("lets an outside client that is not linked keep its parent changes", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("client-owner", "owner");
      const target = yield* rootThread("client-target");
      const moved = yield* call(claudeCode, "deva_thread_organize", {
        threadId: target,
        action: "set_hierarchy",
        parentThreadId: owner,
      });
      assert.isFalse(moved.isError, JSON.stringify(moved.content));
      assert.equal(yield* hierarchyParent(target), owner);
    }),
  );

  it.effect("grants no authority through a legacy edge that no user marked", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("legacy-owner", "owner");
      const orch = yield* directingOrch(owner, "legacy");
      const legacy = yield* rootThread("legacy-orphan");
      const byUser = yield* rootThread("legacy-by-user");
      // A command with no session actor stands for an edge made before the marker existed.
      yield* hierarchySet("legacy-edge", legacy, { parentThreadId: orch });
      assert.equal(yield* hierarchyParent(legacy), orch);
      assert.isFalse(yield* edgeTrusted(legacy));
      deniedWith(yield* editDoc(orch, legacy, "Injected."), "does not descend", "legacy edge");

      yield* hierarchySet("user-edge", byUser, { parentThreadId: orch }, "user");
      assert.isTrue(yield* edgeTrusted(byUser));
      const trustedEdit = yield* editDoc(orch, byUser, "User notes.");
      assert.isFalse(trustedEdit.isError, JSON.stringify(trustedEdit.content));
      // The user detaches and adopts the thread again, so the edge becomes trusted.
      yield* hierarchySet("legacy-detach", legacy, { parentThreadId: null }, "user");
      yield* hierarchySet("legacy-readopt", legacy, { parentThreadId: orch }, "user");
      const readopted = yield* editDoc(orch, legacy, "Readopted notes.");
      assert.isFalse(readopted.isError, JSON.stringify(readopted.content));
    }),
  );

  it.effect("ignores a forged actor or marker from an agent session or an MCP client", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("forge-owner", "owner");
      const orch = yield* directingOrch(owner, "forge");
      const bySession = yield* rootThread("forge-session");
      const byClient = yield* rootThread("forge-client");
      // The command claims a user actor, but the session is an agent's.
      yield* hierarchySet("forge-session", bySession, { parentThreadId: orch }, "agent");
      assert.equal(yield* hierarchyParent(bySession), orch);
      assert.isFalse(yield* edgeTrusted(bySession));
      deniedWith(yield* editDoc(orch, bySession, "Forged."), "does not descend", "forged actor");

      // The MCP tool refuses a forged field, and its plain parent change is not trusted.
      const refused = yield* Effect.exit(
        call(claudeCode, "deva_thread_organize", {
          threadId: byClient,
          action: "set_hierarchy",
          parentThreadId: orch,
          hierarchyParentTrusted: true,
          createdBy: "user",
        }),
      );
      assert.isTrue(Exit.isFailure(refused));
      yield* call(claudeCode, "deva_thread_organize", {
        threadId: byClient,
        action: "set_hierarchy",
        parentThreadId: orch,
      });
      assert.equal(yield* hierarchyParent(byClient), orch);
      assert.isFalse(yield* edgeTrusted(byClient));
      deniedWith(yield* editDoc(orch, byClient, "Forged."), "does not descend", "forged marker");
    }),
  );

  it.effect("keeps the marker on a role change and clears it on a detach", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("marker-owner", "owner");
      const worker = yield* launch(agent(owner), "Build: marker worker");
      yield* startRun(worker);
      assert.isTrue(yield* edgeTrusted(worker), "a launch edge is trusted");
      yield* hierarchySet("marker-role", worker, { role: "review" }, "user");
      const roleOnly = yield* call(agent(worker), "deva_thread_organize", {
        threadId: worker,
        action: "set_hierarchy",
        hierarchyRole: "build",
      });
      assert.isFalse(roleOnly.isError, JSON.stringify(roleOnly.content));
      assert.isTrue(yield* edgeTrusted(worker), "a role change keeps the marker");
      yield* hierarchySet("marker-detach", worker, { parentThreadId: null }, "user");
      assert.equal(yield* hierarchyParent(worker), null);
      assert.isFalse(yield* edgeTrusted(worker), "a detach clears the marker");
    }),
  );

  it.effect("keeps a promoted edge trusted only when every replaced edge was trusted", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("promote-owner", "owner");
      const mid = yield* launch(agent(owner), "Orch: promote mid");
      yield* startRun(mid);
      const leaf = yield* launch(agent(mid), "Build: promote leaf");
      const loose = yield* rootThread("promote-loose");
      yield* hierarchySet("promote-loose-edge", loose, { parentThreadId: owner });
      const looseLeaf = yield* launch(agent(loose), "Build: promote loose leaf");
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      for (const threadId of [mid, loose]) {
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make(`delete:${threadId}`),
          threadId,
        });
      }
      assert.equal(yield* hierarchyParent(leaf), owner);
      assert.isTrue(yield* edgeTrusted(leaf));
      const promoted = yield* editDoc(owner, leaf, "Promoted notes.");
      assert.isFalse(promoted.isError, JSON.stringify(promoted.content));
      assert.equal(yield* hierarchyParent(looseLeaf), owner);
      assert.isFalse(yield* edgeTrusted(looseLeaf));
      deniedWith(yield* editDoc(owner, looseLeaf, "Promoted."), "does not descend", "loose");
    }),
  );

  it.effect("trusts a launch edge, and a linked launch only under its own link", () =>
    Effect.gen(function* () {
      const local = yield* rootThread("link-local");
      const linked = yield* launch(laptop, "Started from the laptop");
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const create = (name: string, parent: ThreadId) =>
        orchestrator
          .dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:link-${name}`),
            threadId: ThreadId.make(`thread:link-${name}`),
            projectId,
            title: name,
            modelSelection: { instanceId, model: "gpt-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "agent",
            creationSource: "mcp",
            hierarchyParentThreadId: parent,
            linkOrigin: { sessionId: "laptop", label: "T3 Code · laptop", access: "auto" },
          })
          .pipe(Effect.as(ThreadId.make(`thread:link-${name}`)));
      const underLocal = yield* create("under-local", local);
      const underOwn = yield* create("under-own", linked);
      assert.equal(yield* hierarchyParent(underLocal), local);
      assert.isFalse(yield* edgeTrusted(underLocal), "a linked launch under a local thread");
      assert.isTrue(yield* edgeTrusted(underOwn), "a linked launch under its own link");
    }),
  );

  it.effect("gives no authority to a caller in a parent cycle with the target", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("cycle-owner", "owner");
      const a = yield* launch(agent(owner), "Orch: cycle a");
      yield* startRun(a);
      yield* setRole(a, "orch");
      const b = yield* launch(agent(a), "Orch: cycle b");
      yield* startRun(b);
      yield* setRole(b, "orch");
      const fine = yield* editDoc(a, b, "Before the cycle.");
      assert.isFalse(fine.isError, JSON.stringify(fine.content));
      // The orchestrator refuses a cycle, so corrupt the projection the way a bad import would.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.hierarchyParentThreadId', ${b})
        WHERE thread_id = ${a}`;
      assert.equal(yield* hierarchyParent(a), b);

      deniedWith(yield* editDoc(a, b, "Cycle."), "does not descend", "a edits b");
      deniedWith(yield* editDoc(b, a, "Cycle."), "does not descend", "b edits a");
    }),
  );

  it.effect("keeps role-only changes and outside clients on the current rules", () =>
    Effect.gen(function* () {
      const owner = yield* rootThread("role-owner", "owner");
      const worker = yield* launch(agent(owner), "Build: role worker");
      yield* startRun(worker);
      const roleOnly = yield* call(agent(worker), "deva_thread_organize", {
        threadId: worker,
        action: "set_hierarchy",
        hierarchyRole: "review",
      });
      assert.isFalse(roleOnly.isError, JSON.stringify(roleOnly.content));
    }),
  );
});

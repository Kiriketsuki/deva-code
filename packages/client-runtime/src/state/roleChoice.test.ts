import {
  BUILTIN_ENVIRONMENT_TEMPLATES as roles,
  EnvironmentId,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS as prompts,
  IsoDateTime,
  NonNegativeInt,
  ThreadConstitutionOperationError,
  ThreadConstitutionRevisionConflictError,
  ThreadId,
  type ThreadConstitution,
  type ThreadConstitutionUpdateInput,
  type ThreadToolOverrides,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey, scopeThreadRef } from "../environment/index.ts";
import { editConstitutionDraft, keptConstitutionAtom } from "./keptConstitutionEdits.ts";
import {
  answerPromptQuestion,
  chooseRole,
  retryRole,
  roleChoiceAtom,
  type RoleChoiceContext,
} from "./roleChoice.ts";
import { constitutionDraftFrom } from "./threadConstitution.ts";

type Reply = "answers" | "loses the answer" | "refuses";
const threadRef = scopeThreadRef(EnvironmentId.make("office"), ThreadId.make("thread"));
const key = scopedThreadKey(threadRef);
const HAND_TEXT = "Only touch the docs.";

/** A server with one thread. It accepts a write only on its present revision. */
function createServer(initial: Partial<ThreadConstitution> = {}) {
  let stored: ThreadConstitution = {
    threadId: threadRef.threadId,
    threadRole: "worker",
    stakeholders: [],
    mainMergeGrant: null,
    promptSnapshot: prompts.worker,
    promptRevision: NonNegativeInt.make(1),
    promptSourceHash: "",
    threadDoc: "Write tests first.",
    revision: NonNegativeInt.make(3),
    updatedAt: IsoDateTime.make("2026-12-28T00:00:00.000Z"),
    ...initial,
  };
  const updates: Array<ThreadConstitutionUpdateInput> = [];
  const tools: Array<ThreadToolOverrides> = [];
  const plan = { update: [] as Array<Reply>, tools: [] as Array<Reply>, beforeUpdate: () => {} };
  const registry = AtomRegistry.make();
  const shell = Atom.make({
    runtime: null as { status: string } | null,
    toolOverrides: { templateId: "coder", skills: { lint: true } } as ThreadToolOverrides,
  }).pipe(Atom.keepAlive);
  const notify = vi.fn();
  const cached = Atom.make<ThreadConstitution | null>(null).pipe(Atom.keepAlive);
  const write = (changes: Partial<ThreadConstitution>) => {
    stored = { ...stored, ...changes, revision: NonNegativeInt.make(stored.revision + 1) };
  };
  const reads = vi.fn();
  const constitutionEnvironment = {
    cachedAtom: () => cached,
    get: {
      label: "get",
      run: () =>
        Effect.sync(() => {
          reads();
          registry.set(cached, stored);
          return { constitution: stored };
        }),
    },
    update: {
      label: "update",
      permissionAtom: () => Atom.make(true),
      run: (_: unknown, { input }: { input: ThreadConstitutionUpdateInput }) =>
        Effect.suspend(
          (): Effect.Effect<
            { readonly constitution: ThreadConstitution },
            ThreadConstitutionOperationError | ThreadConstitutionRevisionConflictError
          > => {
            updates.push(input);
            const reply = plan.update.shift() ?? "answers";
            plan.beforeUpdate();
            if (reply === "refuses")
              return Effect.fail(
                new ThreadConstitutionOperationError({
                  threadId: input.threadId,
                  operation: "update",
                }),
              );
            const { threadId, expectedRevision, threadRole, customRoleId, promptSnapshot } = input;
            if (expectedRevision !== stored.revision)
              return Effect.fail(
                new ThreadConstitutionRevisionConflictError({
                  threadId,
                  expectedRevision: expectedRevision!,
                  actualRevision: stored.revision,
                }),
              );
            write({
              threadRole: threadRole!,
              customRoleId: customRoleId ?? undefined,
              promptSnapshot: promptSnapshot ?? prompts[threadRole!],
            });
            if (reply === "loses the answer") return Effect.interrupt;
            registry.set(cached, stored);
            return Effect.succeed({ constitution: stored });
          },
        ),
    },
  } as unknown as RoleChoiceContext["constitutionEnvironment"];
  const ctx: RoleChoiceContext = {
    registry,
    threadRef,
    settings: {},
    constitutionEnvironment,
    setToolOverrides: async (overrides) => {
      tools.push(overrides);
      const reply = plan.tools.shift() ?? "answers";
      if (reply !== "refuses")
        registry.update(shell, (current) => ({ ...current, toolOverrides: overrides }));
      return reply === "answers"
        ? AsyncResult.success(undefined)
        : AsyncResult.failure(
            reply === "refuses" ? Cause.fail(new Error("offline")) : Cause.interrupt(),
          );
    },
    shellAtom: shell as unknown as RoleChoiceContext["shellAtom"],
    updateKept: (change) => registry.update(keptConstitutionAtom(key), change),
    notify,
  };
  return {
    ctx,
    registry,
    shell,
    notify,
    updates,
    tools,
    reads,
    plan,
    write,
    stored: () => stored,
    state: () => registry.get(roleChoiceAtom(key)),
    kept: () => registry.get(keptConstitutionAtom(key)),
    toolsNow: () => registry.get(shell).toolOverrides,
  };
}

describe("a role choice", () => {
  it("sets the role, the prompt and the tools, and leaves the other fields and pins alone", async () => {
    const server = createServer();
    await chooseRole(server.ctx, roles.owner);
    // Without the text, the server also stores the hash of the new default.
    expect(server.updates).toEqual([
      {
        threadId: threadRef.threadId,
        threadRole: "owner",
        customRoleId: null,
        expectedRevision: 3,
      },
    ]);
    expect(server.stored()).toMatchObject({
      threadRole: "owner",
      promptSnapshot: prompts.owner,
      threadDoc: "Write tests first.",
      revision: 4,
    });
    expect(server.toolsNow()).toEqual({ templateId: "owner", skills: { lint: true } });
    expect(server.state().choice).toBeNull();
    expect(server.notify.mock.calls).toEqual([[null]]);
  });

  it("keeps the choice when the first part fails, and sends both parts on Try again", async () => {
    const server = createServer();
    server.plan.update = ["refuses"];
    await chooseRole(server.ctx, roles.owner);
    expect(server.state()).toMatchObject({ failure: "constitution", saving: false });
    expect(server.state().choice?.templateId).toBe("owner");
    expect(server.tools).toEqual([]);
    expect(server.notify).toHaveBeenLastCalledWith("constitution");
    await retryRole(server.ctx);
    expect(server.stored()).toMatchObject({ threadRole: "owner", revision: 4 });
    expect(server.toolsNow()?.templateId).toBe("owner");
  });

  it("sends only the tools again when the second part fails", async () => {
    const server = createServer();
    server.plan.tools = ["refuses"];
    await chooseRole(server.ctx, roles.owner);
    expect(server.state().failure).toBe("tools");
    expect(server.toolsNow()?.templateId).toBe("coder");
    const readsBefore = server.reads.mock.calls.length;
    await retryRole(server.ctx);
    expect(server.updates).toHaveLength(1);
    expect(server.reads).toHaveBeenCalledTimes(readsBefore);
    expect(server.tools).toHaveLength(2);
    expect(server.state().choice).toBeNull();
  });

  it("goes on without a second change when only the answer of the first part is lost", async () => {
    const server = createServer();
    server.plan.update = ["loses the answer"];
    await chooseRole(server.ctx, roles.owner);
    expect(server.updates).toHaveLength(1);
    expect(server.stored().revision).toBe(4);
    expect(server.toolsNow()?.templateId).toBe("owner");
    expect(server.state().choice).toBeNull();
  });

  it("ends the failure when the shell brings the tools whose answer was lost", async () => {
    const server = createServer();
    server.plan.tools = ["loses the answer"];
    await chooseRole(server.ctx, roles.owner);
    expect(server.state().choice).toBeNull();
  });

  it("sends the choice again when another writer changed only other fields", async () => {
    const server = createServer();
    server.plan.beforeUpdate = () => {
      server.plan.beforeUpdate = () => {};
      server.write({ threadDoc: "Rules of another writer." });
    };
    await chooseRole(server.ctx, roles.owner);
    expect(server.stored()).toMatchObject({
      threadRole: "owner",
      threadDoc: "Rules of another writer.",
      revision: 5,
    });
    expect(server.state().choice).toBeNull();
  });

  it("stops at a role of another writer, and asks about that writer's edited prompt", async () => {
    const server = createServer();
    server.plan.beforeUpdate = () => {
      server.plan.beforeUpdate = () => {};
      server.write({ threadRole: "reviewer", promptSnapshot: HAND_TEXT });
    };
    await chooseRole(server.ctx, roles.owner);
    expect(server.state().failure).toBe("conflict");
    expect(server.updates).toHaveLength(1);
    await retryRole(server.ctx);
    expect(server.state().edited?.text).toBe(HAND_TEXT);
    answerPromptQuestion(server.ctx, "cancel");
    expect(server.state()).toMatchObject({ failure: "conflict", edited: null });
    expect(server.stored()).toMatchObject({ threadRole: "reviewer", revision: 4 });
  });

  it.each([
    { answer: "keep", prompt: HAND_TEXT, removed: [] },
    { answer: "replace", prompt: prompts.owner, removed: [HAND_TEXT] },
  ] as const)("asks before it replaces an edited prompt: $answer", async (row) => {
    const server = createServer({ promptSnapshot: HAND_TEXT });
    expect(await chooseRole(server.ctx, roles.owner)).toBe(true);
    expect(server.updates).toEqual([]);
    await answerPromptQuestion(server.ctx, row.answer);
    expect(server.stored()).toMatchObject({ threadRole: "owner", promptSnapshot: row.prompt });
    expect(server.toolsNow()?.templateId).toBe("owner");
    expect(server.kept().droppedPrompts.map(({ text }) => text)).toEqual(row.removed);
  });

  it("writes nothing when the person cancels the question", async () => {
    const server = createServer({ promptSnapshot: HAND_TEXT });
    await chooseRole(server.ctx, roles.owner);
    answerPromptQuestion(server.ctx, "cancel");
    expect(server.state().choice).toBeNull();
    expect(server.updates).toEqual([]);
  });

  it("asks about the unsaved prompt of the drawer and keeps the other unsaved text", async () => {
    const server = createServer();
    const base = constitutionDraftFrom(server.stored());
    server.registry.update(keptConstitutionAtom(key), (kept) =>
      editConstitutionDraft(kept, base, { promptSnapshot: HAND_TEXT, threadDoc: "Unsaved." }),
    );
    await chooseRole(server.ctx, roles.owner);
    expect(server.state().edited?.text).toBe(HAND_TEXT);
    await answerPromptQuestion(server.ctx, "replace");
    expect(server.kept().draft?.value).toMatchObject({
      threadRole: "owner",
      threadDoc: "Unsaved.",
      promptSnapshot: prompts.owner,
    });
    expect(server.kept().droppedPrompts.map(({ text }) => text)).toEqual([HAND_TEXT]);
    expect(server.stored().threadDoc).toBe("Write tests first.");
  });

  it("does nothing while a turn runs", async () => {
    const server = createServer();
    server.registry.update(server.shell, (shell) => ({ ...shell, runtime: { status: "running" } }));
    await chooseRole(server.ctx, roles.owner);
    expect(server.updates).toEqual([]);
    expect(server.state().choice).toBeNull();
  });
});

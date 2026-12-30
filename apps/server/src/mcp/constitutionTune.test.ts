import { assert, it } from "@effect/vitest";
import {
  CommandId,
  type CoordinatorNeedsYouItem,
  EnvironmentId,
  MessageId,
  OrchestrationV2Command,
  ProviderDriverKind,
  ThreadConstitutionUpdateInput,
  ThreadId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  call,
  failureCode,
  instanceId,
  launch,
  makeTestLayer,
  projectId,
  trusted,
} from "../../testkit/McpThreadHarness.ts";
import * as AnswererService from "../orchestration-v2/AnswererService.ts";
import {
  endTunes,
  settleEndedTunes,
  TUNE_HELPER_PROMPT,
  tuneOpening,
} from "../orchestration-v2/constitutionTune.ts";
import { CoordinatorQueueService } from "../orchestration-v2/CoordinatorQueueService.ts";
import { ThreadConstitutionService } from "../orchestration-v2/ThreadConstitutionService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";

// Issue 509: a helper proposes, a person applies, and the server decides who may change what.

const PERSON = { kind: "user" } as const;
const decodeUpdate = Schema.decodeUnknownSync(ThreadConstitutionUpdateInput);
const decodeCommand = Schema.decodeUnknownSync(OrchestrationV2Command);
const RULES = "Rule 1.\nRule 2.";
const NEW_RULES = "Rule 1.\nRule 2, shorter.";

const agent = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:box"),
  requestNamespace: `session:${threadId}`,
  thread: { threadId, providerSessionId: `session:${threadId}`, providerInstanceId: instanceId },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  threadGroups: true,
});

const startRun = (threadId: ThreadId) =>
  ThreadManagementService.pipe(
    Effect.flatMap((threads) =>
      threads.dispatch({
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

/** A thread of a person with a role and rules. Its agent runs, so it can call tools. */
const personThread = (name: string, threadRole: "owner" | "worker" = "owner") =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    const threadId = ThreadId.make(`thread:tune-${name}`);
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:tune-${name}`),
      threadId,
      projectId,
      title: `Owner: ${name}`,
      modelSelection: { instanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      constitution: { threadRole, threadDoc: RULES },
    });
    yield* startRun(threadId);
    return threadId;
  });

const tune = (threadId: ThreadId, actor: { readonly kind: "user" | "agent" } = PERSON) =>
  AnswererService.make.pipe(
    Effect.flatMap((answerers) => answerers.execute({ threadId, action: "tune" }, actor)),
    Effect.map((started) => started.threadId),
    Effect.provide(
      ProviderRegistryMock.layer([
        {
          instanceId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "test",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-12-28T00:00:00.000Z",
          models: [{ slug: "gpt-5", name: "gpt-5", isCustom: false, capabilities: null }],
          slashCommands: [],
          skills: [],
        },
      ]),
    ),
  );

const constitutionOf = (threadId: ThreadId) =>
  ThreadConstitutionService.pipe(Effect.flatMap((service) => service.get(threadId)));

const edit = (caller: ThreadId, threadId: ThreadId, fields: Record<string, unknown>) =>
  call(agent(caller), "deva_thread_constitution_update", { threadId, ...fields });

const propose = (helper: ThreadId, threadId: ThreadId, threadDoc = NEW_RULES) =>
  Effect.gen(function* () {
    const { revision } = yield* constitutionOf(threadId);
    const result = yield* edit(helper, threadId, { threadDoc, expectedRevision: revision });
    assert.isFalse(result.isError, JSON.stringify(result.content));
    return yield* openCard(helper);
  });

const cardsOf = (helper: ThreadId) =>
  CoordinatorQueueService.pipe(
    Effect.flatMap((queues) => queues.listNeedsYou({ threadId: helper })),
  );

const openCard = (helper: ThreadId) =>
  cardsOf(helper).pipe(
    Effect.map((cards) => {
      const open = cards.filter((card) => card.status === "open");
      assert.lengthOf(open, 1);
      return open[0]!;
    }),
  );

const answer = (
  card: CoordinatorNeedsYouItem,
  chosenOptionId: string,
  humanNote?: string,
  maker: { readonly kind: "user" | "agent" } = PERSON,
) =>
  CoordinatorQueueService.pipe(
    Effect.flatMap((queues) =>
      queues.answerNeedsYouBatch({
        threadId: card.threadId,
        items: [
          {
            id: card.id,
            expectedRevision: card.revision!,
            chosenOptionId,
            ...(humanNote === undefined ? {} : { humanNote }),
          },
        ],
        maker,
      }),
    ),
  );

const messagesOf = (threadId: ThreadId) =>
  ThreadManagementService.pipe(
    Effect.flatMap((threads) => threads.getThreadRecords(threadId, ["messages"])),
    Effect.map(({ messages }) => messages),
  );

const refusedWith = (
  result: { readonly isError?: boolean | undefined; readonly content: ReadonlyArray<unknown> },
  text: string,
  code = "capability_denied",
) => {
  assert.equal(failureCode(result as never), code, JSON.stringify(result.content));
  assert.include(JSON.stringify(result.content), text);
};

const failsWith = <A, E extends { readonly message: string }, R>(
  effect: Effect.Effect<A, E, R>,
  text: string,
) => Effect.flip(effect).pipe(Effect.map(({ message }) => assert.include(message, text)));

const closeEnded = (endedId?: ThreadId) =>
  CoordinatorQueueService.pipe(Effect.flatMap((queues) => queues.closeEndedHelpers(endedId)));

const lifecycle = (threadId: ThreadId, type: "thread.archive" | "thread.unarchive") =>
  ThreadManagementService.pipe(
    Effect.flatMap((threads) =>
      threads.dispatch({ type, threadId, commandId: CommandId.make(`${type}:${threadId}`) }),
    ),
  );

it("keeps the first texts of a helper short", () => {
  const opening = tuneOpening(ThreadId.make("thread:x"), "T".repeat(900));
  assert.isBelow(TUNE_HELPER_PROMPT.length + opening.length, 2_000);
});

it("drops the mark from each input of a client", () => {
  const mark = { tunesThreadId: "thread:x", tuneEndsAt: "2099-01-01T00:00:00.000Z" };
  const update = decodeUpdate({
    threadId: "thread:y",
    ...mark,
  });
  const create = decodeCommand({
    type: "thread.create",
    commandId: "command:mark",
    threadId: "thread:y",
    projectId,
    createdBy: "user",
    creationSource: "web",
    title: "Mark",
    modelSelection: { instanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    constitution: { threadRole: "answerer", ...mark },
  });
  assert.notInclude(JSON.stringify([update, create]), "tunesThreadId");
});

it.layer(makeTestLayer())("Constitution helper", (it) => {
  it.effect("a person starts one read-only helper for a thread", () =>
    Effect.gen(function* () {
      const target = yield* personThread("start");
      const refused = yield* Effect.flip(tune(target, { kind: "agent" }));
      assert.include(refused.message, "Only the user");

      const [helper, second] = yield* Effect.all([tune(target), tune(target)], {
        concurrency: "unbounded",
      });
      assert.equal(second, helper);
      assert.equal(yield* tune(target), helper);

      const threads = yield* ThreadManagementService;
      const { thread } = yield* threads.getThreadRecords(helper, []);
      assert.equal(thread.title, "Tune: Owner: start");
      assert.equal(thread.runtimeMode, "approval-required");
      assert.isNull(thread.worktreePath);
      assert.equal(thread.constitutionSummary?.tunesThreadId, target);
      assert.isUndefined(thread.hierarchyParentThreadId);
      const messages = yield* messagesOf(helper);
      assert.lengthOf(messages, 1);
      assert.equal(messages[0]?.createdBy, "system");

      const service = yield* ThreadConstitutionService;
      assert.deepInclude(yield* service.authorityFor(helper), {
        canWrite: false,
        canMerge: false,
        canSpawn: false,
      });
      assert.include((yield* Effect.flip(tune(helper))).message, "is a helper");
    }),
  );

  it.effect("a refused first message leaves no helper behind", () =>
    Effect.gen(function* () {
      const target = yield* personThread("refused");
      const threads = yield* ThreadManagementService;
      const refusing = ThreadManagementService.of({
        ...threads,
        dispatch: (command) =>
          command.type === "message.dispatch"
            ? threads.dispatch({ ...command, threadId: ThreadId.make("thread:none") })
            : threads.dispatch(command),
      });
      yield* Effect.flip(
        tune(target).pipe(Effect.provideService(ThreadManagementService, refusing)),
      );
      const service = yield* ThreadConstitutionService;
      const helper = yield* tune(target);
      assert.equal(yield* service.openTune(target, ThreadId.make("thread:unused")), helper);
      assert.lengthOf(yield* messagesOf(helper), 1);
    }),
  );

  it.effect("saves nothing before Apply, and then exactly the text on the card", () =>
    Effect.gen(function* () {
      const target = yield* personThread("apply");
      const helper = yield* tune(target);
      const before = yield* constitutionOf(target);
      const card = yield* propose(helper, target);
      assert.deepEqual(yield* constitutionOf(target), before);
      assert.equal(card.title, "New Constitution for Owner: apply");
      assert.lengthOf(card.options, 0);
      assert.deepEqual(card.constitutionProposal, {
        targetThreadId: target,
        targetTitle: "Owner: apply",
        baseRevision: before.revision,
        threadDoc: { before: RULES, after: NEW_RULES },
      });

      const result = yield* answer(card, "apply");
      assert.deepInclude(result.items[0], { status: "resolved", chosenOptionId: "apply" });
      const after = yield* constitutionOf(target);
      assert.deepEqual(after, {
        ...before,
        threadDoc: NEW_RULES,
        revision: before.revision + 1,
        updatedAt: after.updatedAt,
      });
      assert.deepInclude(result.decisions[0], {
        actor: "user",
        threadId: target,
        chosenOption: "Apply",
        sourceNeedsYouId: card.id,
      });
      assert.include(result.decisions[0]?.rationale, helper);
      const threads = yield* ThreadManagementService;
      const { thread } = yield* threads.getThreadRecords(target, []);
      assert.equal(thread.constitutionSummary?.revision, after.revision);

      refusedWith(yield* edit(helper, target, { threadDoc: "Again." }), "has ended");
      const twice = yield* Effect.flip(answer(card, "apply"));
      assert.include(twice.message, "already closed. Result: apply");
      assert.equal((yield* constitutionOf(target)).revision, after.revision);
      assert.notEqual(yield* tune(target), helper);
    }),
  );

  it.effect("only the parent and the open helper of a thread reach its Constitution", () =>
    Effect.gen(function* () {
      const target = yield* personThread("rights");
      const other = yield* personThread("rights-other");
      const helper = yield* tune(target);
      const child = yield* launch(agent(target), "Orch: rights child");
      const sibling = yield* launch(agent(target), "Orch: rights sibling");
      const service = yield* ThreadConstitutionService;
      for (const threadId of [child, sibling]) {
        yield* startRun(threadId);
        yield* service.update({ threadId, threadRole: "orch" }, PERSON);
      }
      const before = yield* constitutionOf(target);

      refusedWith(yield* edit(helper, other, { threadDoc: "x" }), "only for its own target");
      refusedWith(yield* edit(helper, helper, { threadDoc: "x" }), "only for its own target");
      refusedWith(yield* edit(child, target, { threadDoc: "x" }), "does not descend");
      refusedWith(yield* edit(sibling, child, { threadDoc: "x" }), "does not descend");
      refusedWith(yield* edit(other, target, { threadDoc: "x" }), "does not descend");
      refusedWith(yield* edit(other, helper, { threadDoc: "x" }), "does not descend");
      refusedWith(
        yield* call(trusted, "deva_thread_constitution_update", {
          threadId: target,
          threadDoc: "x",
        }),
        "linked environment",
      );
      assert.deepEqual(yield* constitutionOf(target), before);
      const direct = yield* edit(target, child, { threadDoc: "From the parent." });
      assert.isFalse(direct.isError, JSON.stringify(direct.content));
      assert.equal((yield* constitutionOf(child)).threadDoc, "From the parent.");
    }),
  );

  it.effect("a helper can ask the person on its own thread", () =>
    Effect.gen(function* () {
      const target = yield* personThread("ask");
      const helper = yield* tune(target);
      const question = {
        action: "add",
        title: "What bothers you most?",
        summary: "1 of 3",
        category: "other",
        options: [{ id: "long", label: "Its messages are too long" }],
      };
      const asked = yield* call(agent(helper), "deva_needs_you", question);
      assert.isFalse(asked.isError, JSON.stringify(asked.content));
      assert.equal((yield* openCard(helper)).title, question.title);
      const elsewhere = { ...question, threadId: target };
      refusedWith(yield* call(agent(helper), "deva_needs_you", elsewhere), "can only read");
    }),
  );

  it.effect("the service itself refuses a write by a helper and a change of a helper", () =>
    Effect.gen(function* () {
      const target = yield* personThread("service");
      const helper = yield* tune(target);
      const service = yield* ThreadConstitutionService;
      const byHelper = { kind: "agent", threadId: helper } as const;
      for (const attempt of [
        service.update({ threadId: target, threadDoc: "x" }, byHelper),
        service.update({ threadId: helper, threadRole: "owner" }, PERSON),
        service.syncDefault({ threadId: helper }, PERSON),
      ]) {
        assert.include((yield* Effect.flip(attempt)).message, "A helper thread keeps");
      }
    }),
  );

  it.effect("refuses each proposal that is not a change of the two texts", () =>
    Effect.gen(function* () {
      const target = yield* personThread("fields");
      const helper = yield* tune(target);
      const { revision } = yield* constitutionOf(target);
      const refusals = [
        [{ threadDoc: "x", threadRole: "worker" }, "cannot propose a role"],
        [{}, "cannot propose a role"],
        [{ threadDoc: RULES }, "changes nothing"],
        [{ threadDoc: "x".repeat(20_000) }, "too long"],
        [{ threadDoc: "x", expectedRevision: revision + 1 }, `expectedRevision ${revision}`],
      ] as const;
      for (const [fields, text] of refusals) {
        const result = yield* edit(helper, target, { expectedRevision: revision, ...fields });
        refusedWith(result, text, "invalid_request");
      }
      const blind = yield* edit(helper, target, { threadDoc: "x" });
      refusedWith(blind, `expectedRevision ${revision}`, "invalid_request");
      for (const field of ["mainMergeGrant", "standingAuthority", "stakeholders"]) {
        const attempt = edit(helper, target, { threadDoc: "x", [field]: "autonomous" });
        yield* failsWith(attempt, `Unknown argument "${field}"`);
      }
      assert.lengthOf(yield* cardsOf(helper), 0);
    }),
  );

  it.effect("Apply saves nothing when the Constitution changed after the proposal", () =>
    Effect.gen(function* () {
      const target = yield* personThread("conflict");
      const helper = yield* tune(target);
      const card = yield* propose(helper, target);
      const service = yield* ThreadConstitutionService;
      yield* service.update({ threadId: target, threadDoc: "Mine." }, PERSON);

      const refused = yield* Effect.flip(answer(card, "apply"));
      assert.include(refused.message, "Nothing was saved");
      assert.equal((yield* constitutionOf(target)).threadDoc, "Mine.");
      const [closed] = yield* cardsOf(helper);
      assert.deepInclude(closed, { status: "dismissed", chosenOptionId: "outdated" });
      const last = (yield* messagesOf(helper)).at(-1);
      assert.include(last?.text, "propose again");
      assert.equal(last?.createdBy, "system");

      const next = yield* propose(helper, target);
      assert.equal(next.constitutionProposal?.threadDoc?.before, "Mine.");
    }),
  );

  it.effect("only one of two answers at the same time wins", () =>
    Effect.gen(function* () {
      const target = yield* personThread("race");
      const helper = yield* tune(target);
      const card = yield* propose(helper, target);
      const [applied, discarded] = yield* Effect.all(
        [Effect.exit(answer(card, "apply")), Effect.exit(answer(card, "discard"))],
        { concurrency: "unbounded" },
      );
      assert.notEqual(Exit.isSuccess(applied), Exit.isSuccess(discarded));
      const [closed] = yield* cardsOf(helper);
      const saved = (yield* constitutionOf(target)).threadDoc === NEW_RULES;
      assert.equal(saved, Exit.isSuccess(applied));
      assert.equal(closed?.chosenOptionId, saved ? "apply" : "discard");
    }),
  );

  it.effect("never applies a text that the person did not see", () =>
    Effect.gen(function* () {
      const target = yield* personThread("unseen");
      const helper = yield* tune(target);
      const first = yield* propose(helper, target);
      const second = yield* propose(helper, target, "Rule 3.");
      assert.equal(second.id, first.id);
      const queues = yield* CoordinatorQueueService;
      yield* failsWith(answer(first, "apply"), "newer proposal");
      // An older app sends no revision, or a choice that is no button of the card.
      yield* failsWith(
        queues.resolveNeedsYou({ id: first.id, chosenOptionId: "apply", maker: PERSON }),
        "Update this app",
      );
      yield* failsWith(answer(second, "yes"), "Choose Apply");
      yield* failsWith(answer(second, "change"), "Write what");
      assert.equal((yield* constitutionOf(target)).threadDoc, RULES);
      assert.equal((yield* openCard(helper)).id, first.id);
    }),
  );

  it.effect("no agent answers or dismisses the card", () =>
    Effect.gen(function* () {
      const target = yield* personThread("maker");
      const helper = yield* tune(target);
      const card = yield* propose(helper, target);
      const byAgent = yield* Effect.flip(answer(card, "apply", undefined, { kind: "agent" }));
      assert.include(byAgent.message, "Only a person");
      const dismiss = { action: "dismiss", id: card.id };
      refusedWith(
        yield* call(agent(target), "deva_needs_you", dismiss),
        "Only a person",
        "invalid_request",
      );
      refusedWith(yield* call(agent(helper), "deva_needs_you", dismiss), "can only read");
      assert.equal((yield* openCard(helper)).status, "open");
    }),
  );

  it.effect("sends the words of the person to the helper, which proposes again", () =>
    Effect.gen(function* () {
      const target = yield* personThread("change");
      const helper = yield* tune(target);
      const card = yield* propose(helper, target);
      const result = yield* answer(card, "change", "Keep rule 2.");
      assert.deepInclude(result.items[0], { status: "resolved", chosenOptionId: "change" });
      const last = (yield* messagesOf(helper)).at(-1);
      assert.include(last?.text, "Keep rule 2.");
      assert.equal(last?.createdBy, "user");

      const next = yield* propose(helper, target, "Rule 1.");
      assert.notEqual(next.id, card.id);
      const queues = yield* CoordinatorQueueService;
      const { item } = yield* queues.dismissNeedsYou({ id: next.id, maker: PERSON });
      assert.deepInclude(item, { status: "dismissed", chosenOptionId: "discard" });
      assert.equal((yield* constitutionOf(target)).threadDoc, RULES);
      refusedWith(yield* edit(helper, target, { threadDoc: "Again." }), "has ended");
    }),
  );

  it.effect("ends after 24 hours without an answer", () =>
    Effect.gen(function* () {
      const target = yield* personThread("expire");
      const helper = yield* tune(target);
      const card = yield* propose(helper, target);
      yield* TestClock.adjust("23 hours");
      yield* closeEnded();
      assert.equal((yield* openCard(helper)).id, card.id);
      yield* TestClock.adjust("1 hour");
      refusedWith(yield* edit(helper, target, { threadDoc: "Late." }), "has ended");
      const late = yield* Effect.flip(answer(card, "apply"));
      assert.include(late.message, "Result: ended");
      assert.equal((yield* constitutionOf(target)).threadDoc, RULES);

      // The first run of this helper never ends here, so the archive closes the thread.
      yield* TestClock.adjust("5 minutes");
      yield* closeEnded();
      const threads = yield* ThreadManagementService;
      assert.isNotNull((yield* threads.getThreadRecords(helper, [])).thread.archivedAt);
      assert.notEqual(yield* tune(target), helper);
    }),
  );

  it.effect("settles an ended helper, and leaves a running one for the next sweep", () =>
    Effect.gen(function* () {
      const target = yield* personThread("settle");
      const helper = yield* tune(target);
      const sql = yield* SqlClient.SqlClient;
      const threads = yield* ThreadManagementService;
      const calls: Array<string> = [];
      const settleAt = (minutes: number, settles: boolean) =>
        Effect.gen(function* () {
          calls.length = 0;
          const time = DateTime.add(yield* DateTime.now, { minutes });
          yield* settleEndedTunes(
            sql,
            {
              settleThread: (input) => {
                if (input.threadId === helper) calls.push("settle");
                return settles
                  ? Effect.succeed({ sequence: 1 })
                  : threads.settleThread({ ...input, threadId: ThreadId.make("thread:none") });
              },
              dispatch: (command) => {
                if ("threadId" in command && command.threadId === helper) calls.push(command.type);
                return Effect.succeed({ sequence: 1, storedEvents: [] });
              },
            },
            time,
          );
          return [...calls];
        });
      assert.deepEqual(yield* settleAt(0, true), []);
      yield* endTunes(sql, DateTime.formatIso(yield* DateTime.now), helper);
      assert.deepEqual(yield* settleAt(0, true), ["settle"]);
      assert.deepEqual(yield* settleAt(4, false), ["settle"]);
      // A helper that works on and on changes its thread, but it gets no more time.
      yield* TestClock.adjust("4 minutes");
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`busy:${helper}`),
        threadId: helper,
        title: "Tune: still busy",
      });
      assert.deepEqual(yield* settleAt(0, false), ["settle"]);
      assert.deepEqual(yield* settleAt(1, false), ["settle", "thread.archive"]);
    }),
  );

  it.effect("ends for good when its target or the helper closes", () =>
    Effect.gen(function* () {
      for (const closes of ["target", "helper"] as const) {
        const target = yield* personThread(`closes-${closes}`);
        const helper = yield* tune(target);
        yield* propose(helper, target);
        const closing = closes === "target" ? target : helper;
        yield* lifecycle(closing, "thread.archive");
        yield* lifecycle(closing, "thread.unarchive");
        // The event of the archive arrives after the thread opened again.
        yield* closeEnded(closing);
        assert.equal((yield* cardsOf(helper))[0]?.chosenOptionId, "ended");
        const { tuneEndsAt, updatedAt } = yield* constitutionOf(helper);
        assert.equal(tuneEndsAt, updatedAt);
        if (closes === "target") assert.notEqual(yield* tune(target), helper);
      }
    }),
  );

  it.effect("finds a closed target without its event, and starts none for it", () =>
    Effect.gen(function* () {
      const target = yield* personThread("missed");
      const helper = yield* tune(target);
      const card = yield* propose(helper, target);
      yield* lifecycle(target, "thread.archive");
      assert.include((yield* Effect.flip(answer(card, "apply"))).message, "Result: ended");
      assert.include((yield* Effect.flip(tune(target))).message, "is closed");
    }),
  );

  it.effect("no tool of an agent starts or marks a helper", () =>
    Effect.gen(function* () {
      const target = yield* personThread("mark");
      const child = yield* launch(agent(target), "Tune: fake", { templateId: "answerer" });
      yield* startRun(child);
      const base = { threadId: child };
      const attempts = [
        ["deva_thread_launch", { title: "Tune: fake" }],
        ["deva_thread_configure", base],
        ["deva_thread_organize", { ...base, action: "set_hierarchy", hierarchyRole: "answerer" }],
        ["deva_thread_constitution_update", { ...base, threadDoc: "x" }],
      ] as const;
      for (const [tool, args] of attempts) {
        const attempt = call(agent(target), tool, { ...args, tunesThreadId: target });
        yield* failsWith(attempt, 'Unknown argument "tunesThreadId"');
      }
      assert.isUndefined((yield* constitutionOf(child)).tunesThreadId);
      const refused = yield* edit(child, target, { threadDoc: "x", expectedRevision: 1 });
      assert.equal(failureCode(refused), "capability_denied");
      assert.equal((yield* constitutionOf(target)).threadDoc, RULES);
    }),
  );
});

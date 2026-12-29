import {
  EventId,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  computePromptSourceHash,
  coordinatorPromptHistory,
  utf8ByteLength,
} from "@deva/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { BUILD_MIGRATION_HEAD, runMigrations } from "../persistence/Migrations.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";

const USER_ACTOR = { kind: "user" } as const;

const makeTestLayer = () => {
  const database = NodeSqliteClient.layer({ filename: ":memory:" });
  const digest = NodeCrypto.layerDigest;
  return Layer.mergeAll(
    database,
    ThreadConstitutionService.layer.pipe(Layer.provide(database)),
    ProjectionStore.layer.pipe(Layer.provide(Layer.merge(database, digest))),
  );
};

it.effect(
  "Migration 167 upgrades from 166 cleanly and preserves backward compatibility for existing threads",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.isTrue(BUILD_MIGRATION_HEAD >= 167);

      // Run through 166 first, insert a legacy thread row without any constitution row.
      yield* runMigrations({ toMigrationInclusive: 166 });
      const legacyThreadId = ThreadId.make("thread-legacy-166");
      const now = yield* DateTime.now;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      yield* projections.apply({
        id: EventId.make("event-legacy-1"),
        type: "thread.created",
        threadId: legacyThreadId,
        providerInstanceId: ProviderInstanceId.make("claude-default"),
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: legacyThreadId,
          projectId: ProjectId.make("project-1"),
          title: "Legacy Thread",
          providerInstanceId: ProviderInstanceId.make("claude-default"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("claude-default"),
            model: "claude-sonnet-4-6",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: legacyThreadId,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

      // Apply Migration 167
      const applied = yield* runMigrations({ toMigrationInclusive: 167 });
      assert.deepStrictEqual(applied, [[167, "ThreadConstitutions"]]);

      const columns = yield* sql<{ readonly name: string }>`
      PRAGMA table_info(thread_constitutions)
    `;
      assert.deepStrictEqual(
        columns.map((c) => c.name),
        [
          "thread_id",
          "thread_role",
          "custom_role_id",
          "owner_scope_json",
          "stakeholders_json",
          "main_merge_grant_json",
          "prompt_snapshot",
          "prompt_revision",
          "prompt_source_hash",
          "role_preset_overrides_json",
          "thread_doc",
          "revision",
          "updated_at",
        ],
      );

      yield* sql`INSERT INTO thread_constitutions(thread_id,updated_at) VALUES ('old-row',${DateTime.formatIso(now)})`;
      yield* runMigrations();
      const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;

      assert.strictEqual(
        (yield* constitutions.get(ThreadId.make("old-row"))).standingAuthority,
        "ask-first",
      );
      // Absent row defaults cleanly with zero breakage
      const absent = yield* constitutions.get(legacyThreadId);
      assert.strictEqual(absent.threadRole, "none");
      assert.strictEqual(absent.threadDoc, "");
      assert.strictEqual(absent.revision, 0);
      assert.isUndefined(yield* constitutions.getSummary(legacyThreadId));
      assert.isUndefined(yield* constitutions.forProvider(legacyThreadId));
      assert.isUndefined(
        yield* ThreadConstitutionService.getThreadConstitutionForReseed(legacyThreadId),
      );

      // ProjectionStore reads legacy thread & shell without constitutionSummary
      const legacyShell = yield* projections.getThreadShell(legacyThreadId);
      assert.isNotNull(legacyShell);
      assert.isUndefined(legacyShell?.constitutionSummary);

      // Updating constitution hydrates constitutionSummary on ProjectionStore without leaking threadDoc
      const updated = yield* constitutions.update(
        {
          threadId: legacyThreadId,
          threadRole: "owner",
          standingAuthority: "autonomous",
          customRoleId: "wave-a-builder",
          ownerScope: { kind: "repo", target: "deva-code" },
          mainMergeGrant: { preset: "strict" },
          threadDoc: "Secret detailed thread constitution doc.",
        },
        USER_ACTOR,
      );
      assert.strictEqual(updated.revision, 1);

      const hydratedThread = yield* projections.getThread(legacyThreadId);
      assert.deepStrictEqual(hydratedThread.constitutionSummary, {
        standingAuthority: "autonomous",
        threadRole: "owner",
        customRoleId: "wave-a-builder",
        revision: 1,
        promptRevision: 1,
        hasThreadDoc: true,
        mainMergePreset: "strict",
        ownerScopeTarget: "deva-code",
      });

      const hydratedShell = yield* projections.getThreadShell(legacyThreadId);
      assert.deepStrictEqual(hydratedShell?.constitutionSummary, {
        standingAuthority: "autonomous",
        threadRole: "owner",
        customRoleId: "wave-a-builder",
        revision: 1,
        promptRevision: 1,
        hasThreadDoc: true,
        mainMergePreset: "strict",
        ownerScopeTarget: "deva-code",
      });
      assert.notInclude(JSON.stringify(hydratedShell), "Secret detailed thread constitution doc.");
      assert.notInclude(JSON.stringify(hydratedShell), updated.promptSnapshot);
      assert.strictEqual(updated.promptSnapshot, GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner);
      assert.strictEqual(
        updated.promptSourceHash,
        computePromptSourceHash(GOVERNANCE_ROLE_DEFAULT_PROMPTS.owner),
      );
      assert.strictEqual(updated.mainMergeGrant?.maxChangedLines, 150);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "ThreadConstitutionService supports CRUD, optimistic locking, reseed seam, clearing, and chunking",
  () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const service = yield* ThreadConstitutionService.ThreadConstitutionService;
      const threadId = ThreadId.make("thread-crud-1");

      // initializeForThread creates revision 1 idempotently
      const init1 = yield* service.initializeForThread(
        threadId,
        {
          threadRole: "orch",
          threadDoc: "Coordinate Wave A and Wave B.",
        },
        USER_ACTOR,
      );
      assert.isDefined(init1);
      assert.strictEqual(init1?.revision, 1);
      assert.strictEqual(init1?.threadRole, "orch");
      assert.strictEqual(init1?.promptSnapshot, GOVERNANCE_ROLE_DEFAULT_PROMPTS.orch);

      const answerer = ThreadId.make("answerer");
      const paired = yield* service.initializeForThread(
        answerer,
        { threadRole: "answerer", pairedOwnerThreadId: threadId },
        USER_ACTOR,
      );
      assert.strictEqual(paired?.pairedOwnerThreadId, threadId);
      assert.strictEqual((yield* service.getSummary(answerer))?.pairedOwnerThreadId, threadId);
      const prompt = yield* service.forProvider(answerer, "/project");
      assert.include(prompt?.renderedText ?? "", "/project");
      assert.include(prompt?.renderedText ?? "", "Spawn write workers: denied [server-enforced]");
      assert.include(prompt?.renderedText ?? "", threadId);
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            service.initializeForThread(
              ThreadId.make("invalid"),
              {
                threadRole: "answerer",
                pairedOwnerThreadId: answerer,
              },
              USER_ACTOR,
            ),
          ),
        ),
      );
      // Repeated initializeForThread is idempotent and does not overwrite
      const initAgain = yield* service.initializeForThread(
        threadId,
        {
          threadRole: "worker",
          threadDoc: "Should be ignored.",
        },
        USER_ACTOR,
      );
      assert.strictEqual(initAgain?.threadRole, "orch");
      assert.strictEqual(initAgain?.revision, 1);

      // Optimistic lock succeeds with expectedRevision = 1
      const rev2 = yield* service.update(
        {
          threadId,
          threadRole: "reviewer",
          threadDoc: "Check every adapter.\n\n" + "🚀中文ルール ".repeat(1_500),
          expectedRevision: NonNegativeInt.make(1),
        },
        USER_ACTOR,
      );
      assert.strictEqual(rev2.revision, 2);
      assert.strictEqual(rev2.threadRole, "reviewer");
      assert.strictEqual(rev2.promptRevision, 2);

      // Stale expectedRevision fails with ThreadConstitutionRevisionConflictError
      const conflictExit = yield* Effect.exit(
        service.update(
          {
            threadId,
            threadRole: "worker",
            expectedRevision: NonNegativeInt.make(1),
          },
          USER_ACTOR,
        ),
      );
      assert.isTrue(Exit.isFailure(conflictExit));
      assert.include(String(conflictExit), "ThreadConstitutionRevisionConflictError");
      assert.strictEqual((yield* service.get(threadId)).revision, 2);

      // Reseed seam returns active constitution + bounded 4,000-byte UTF-8 sections + deterministic truncation
      const reseed = yield* ThreadConstitutionService.getThreadConstitutionForReseed(threadId);
      assert.isDefined(reseed);
      assert.strictEqual(reseed?.constitution.revision, 2);
      assert.strictEqual(reseed?.providerInput.truncated, true);
      assert.isAtMost(reseed?.rendered.byteLength ?? Infinity, THREAD_CONSTITUTION_HARD_MAX_BYTES);
      assert.isAtLeast(reseed?.providerInput.sections.length ?? 0, 3);
      assert.strictEqual(reseed?.providerInput.sections[0], reseed?.providerInput.authorityHeader);
      assert.include(
        reseed?.providerInput.authorityHeader ?? "",
        "## Effective Authority (enforced)",
      );
      for (const section of reseed?.providerInput.sections ?? []) {
        assert.isAtMost(utf8ByteLength(section), THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES);
      }

      // Clearing back to none + empty doc yields cleared=true for provider turns, undefined for reseed
      const rev3 = yield* service.update(
        {
          threadId,
          threadRole: "none",
          threadDoc: "",
          expectedRevision: NonNegativeInt.make(2),
        },
        USER_ACTOR,
      );
      assert.strictEqual(rev3.revision, 3);
      const providerAfterClear = yield* service.forProvider(threadId);
      assert.isDefined(providerAfterClear);
      assert.strictEqual(providerAfterClear?.cleared, true);
      assert.strictEqual(providerAfterClear?.revision, 3);
      assert.isUndefined(yield* ThreadConstitutionService.getThreadConstitutionForReseed(threadId));
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("ThreadConstitutionService syncDefault restores the role default prompt snapshot", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const service = yield* ThreadConstitutionService.ThreadConstitutionService;
    const threadId = ThreadId.make("thread-sync-default");

    const edited = yield* service.update(
      {
        threadId,
        threadRole: "worker",
        standingAuthority: "act-and-log",
        promptSnapshot: "Hand-edited worker prompt.",
      },
      USER_ACTOR,
    );
    assert.strictEqual(edited.promptSnapshot, "Hand-edited worker prompt.");
    assert.strictEqual(edited.promptRevision, 1);

    const synced = yield* service.syncDefault(
      {
        threadId,
        expectedRevision: edited.revision,
      },
      USER_ACTOR,
    );
    assert.strictEqual((yield* service.get(threadId)).standingAuthority, "act-and-log");
    assert.strictEqual(synced.standingAuthority, "act-and-log");
    assert.strictEqual(synced.promptSnapshot, GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker);
    assert.strictEqual(synced.promptRevision, 2);
    assert.strictEqual(
      synced.promptSourceHash,
      computePromptSourceHash(GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker),
    );
    assert.strictEqual(synced.revision, edited.revision + 1);

    const stale = yield* Effect.exit(
      service.syncDefault({ threadId, expectedRevision: edited.revision }, USER_ACTOR),
    );
    assert.isTrue(Exit.isFailure(stale));
    assert.include(String(stale), "ThreadConstitutionRevisionConflictError");
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("a provider turn refreshes only its own unchanged parent prompt and honors undo", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const service = yield* ThreadConstitutionService.ThreadConstitutionService;
    for (const role of ["owner", "orch"] as const) {
      const threadId = ThreadId.make("parent-" + role);
      const old = coordinatorPromptHistory(role).at(-2)!;
      const prompt = GOVERNANCE_ROLE_DEFAULT_PROMPTS[role];
      yield* service.initializeForThread(
        threadId,
        {
          threadRole: role,
          promptSnapshot: old,
          threadDoc: "Keep the project rules.",
        },
        USER_ACTOR,
      );
      if (role === "orch") {
        // Model a thread that already received one automatic update on an older build.
        const sql = yield* SqlClient.SqlClient;
        const prior = coordinatorPromptHistory(role).at(-3)!;
        const source = computePromptSourceHash(old) + ":" + computePromptSourceHash(prior);
        yield* sql`UPDATE thread_constitutions SET prompt_source_hash = ${source} WHERE thread_id = ${threadId}`;
        assert.strictEqual((yield* service.get(threadId)).previousDefaultPrompt, prior);
      }
      assert.strictEqual((yield* service.get(threadId)).promptSnapshot, old);
      const published: number[] = [];
      const turn = service.forProvider(threadId, undefined, (saved) =>
        Effect.sync(() => {
          published.push(saved.revision);
        }),
      );
      const [input, concurrent] = yield* Effect.all([turn, turn], { concurrency: 2 });
      assert.strictEqual(concurrent?.revision, 2);
      assert.include(input!.renderedText, prompt);
      assert.strictEqual(input?.revision, 2);
      const refreshed = yield* service.get(threadId);
      assert.strictEqual(refreshed.previousDefaultPrompt, old);
      assert.strictEqual(refreshed.promptRevision, 2);
      assert.strictEqual(refreshed.promptSourceHash, computePromptSourceHash(prompt));
      assert.strictEqual(refreshed.threadDoc, "Keep the project rules.");
      yield* turn;
      const changed = yield* service.update({ threadId, threadDoc: "New rules." }, USER_ACTOR);
      assert.strictEqual((yield* service.get(threadId)).previousDefaultPrompt, old);
      yield* service.update(
        {
          threadId,
          expectedRevision: changed.revision,
          promptSnapshot: old,
        },
        USER_ACTOR,
      );
      const restored = yield* turn;
      assert.include(restored!.renderedText, old);
      assert.notInclude(restored!.renderedText, prompt);
      assert.isUndefined((yield* service.get(threadId)).previousDefaultPrompt);
      assert.deepStrictEqual(published, [2]);
    }
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("the refresh leaves edits and custom roles intact even with an old source hash", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const service = yield* ThreadConstitutionService.ThreadConstitutionService;
    const old = coordinatorPromptHistory("owner")[0]!;
    const threadId = ThreadId.make("edited-owner");
    yield* service.initializeForThread(
      threadId,
      { threadRole: "owner", promptSnapshot: old },
      USER_ACTOR,
    );
    const edited = yield* service.update(
      { threadId, promptSnapshot: old + " " },
      { kind: "agent", threadId },
    );
    yield* service.forProvider(threadId);
    assert.strictEqual((yield* service.get(threadId)).revision, edited.revision);
    const overrideId = ThreadId.make("override-owner");
    yield* service.initializeForThread(
      overrideId,
      { threadRole: "owner", promptSnapshot: old },
      USER_ACTOR,
    );
    const settings = yield* ServerSettingsService;
    yield* settings.updateSettings({ threadRoleDefaultPrompts: { owner: "Workspace prompt." } });
    yield* service.forProvider(overrideId);
    assert.strictEqual((yield* service.get(overrideId)).revision, 1);
    yield* settings.updateSettings({ threadRoleDefaultPrompts: {} });
    const customId = ThreadId.make("custom-owner");
    yield* service.initializeForThread(
      customId,
      {
        threadRole: "owner",
        customRoleId: "project-owner",
        promptSnapshot: old,
      },
      USER_ACTOR,
    );
    yield* service.forProvider(customId);
    assert.strictEqual((yield* service.get(customId)).revision, 1);
  }).pipe(
    Effect.provide(makeTestLayer().pipe(Layer.provideMerge(ServerSettingsService.layerTest()))),
  ),
);

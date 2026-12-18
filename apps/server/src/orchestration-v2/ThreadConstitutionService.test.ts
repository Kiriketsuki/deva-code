import {
  EventId,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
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
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";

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
  "Migration 152 upgrades from 151 cleanly and preserves backward compatibility for existing threads",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.isTrue(BUILD_MIGRATION_HEAD >= 152);

      // Run through 151 first, insert a legacy thread row without any constitution row.
      yield* runMigrations({ toMigrationInclusive: 151 });
      const legacyThreadId = ThreadId.make("thread-legacy-151");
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

      // Apply Migration 152
      const applied = yield* runMigrations({ toMigrationInclusive: 152 });
      assert.deepStrictEqual(applied, [[152, "ThreadConstitutions"]]);

      const columns = yield* sql<{ readonly name: string }>`
      PRAGMA table_info(thread_constitutions)
    `;
      assert.deepStrictEqual(
        columns.map((c) => c.name),
        ["thread_id", "role", "role_preset_overrides_json", "thread_doc", "revision", "updated_at"],
      );

      const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;

      // Absent row defaults cleanly with zero breakage
      const absent = yield* constitutions.get(legacyThreadId);
      assert.strictEqual(absent.role, "none");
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
      const updated = yield* constitutions.update({
        threadId: legacyThreadId,
        role: "build",
        rolePresetOverrides: { customLabel: "Wave A Builder" },
        threadDoc: "Secret detailed thread constitution doc.",
      });
      assert.strictEqual(updated.revision, 1);

      const hydratedThread = yield* projections.getThread(legacyThreadId);
      assert.deepStrictEqual(hydratedThread.constitutionSummary, {
        role: "build",
        revision: 1,
        hasThreadDoc: true,
        customLabel: "Wave A Builder",
      });

      const hydratedShell = yield* projections.getThreadShell(legacyThreadId);
      assert.deepStrictEqual(hydratedShell?.constitutionSummary, {
        role: "build",
        revision: 1,
        hasThreadDoc: true,
        customLabel: "Wave A Builder",
      });
      assert.notInclude(JSON.stringify(hydratedShell), "Secret detailed thread constitution doc.");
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
      const init1 = yield* service.initializeForThread(threadId, {
        role: "orch",
        threadDoc: "Coordinate Wave A and Wave B.",
      });
      assert.isDefined(init1);
      assert.strictEqual(init1?.revision, 1);
      assert.strictEqual(init1?.role, "orch");

      // Repeated initializeForThread is idempotent and does not overwrite
      const initAgain = yield* service.initializeForThread(threadId, {
        role: "scratch",
        threadDoc: "Should be ignored.",
      });
      assert.strictEqual(initAgain?.role, "orch");
      assert.strictEqual(initAgain?.revision, 1);

      // Optimistic lock succeeds with expectedRevision = 1
      const rev2 = yield* service.update({
        threadId,
        role: "review",
        threadDoc: "Check every adapter.\n\n" + "🚀中文ルール ".repeat(1_500),
        expectedRevision: NonNegativeInt.make(1),
      });
      assert.strictEqual(rev2.revision, 2);
      assert.strictEqual(rev2.role, "review");

      // Stale expectedRevision fails with ThreadConstitutionRevisionConflictError
      const conflictExit = yield* Effect.exit(
        service.update({
          threadId,
          role: "fix",
          expectedRevision: NonNegativeInt.make(1),
        }),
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
      assert.isAtLeast(reseed?.providerInput.sections.length ?? 0, 2);
      for (const section of reseed?.providerInput.sections ?? []) {
        assert.isAtMost(utf8ByteLength(section), THREAD_CONSTITUTION_CODEX_SECTION_MAX_BYTES);
      }

      // Clearing back to none + empty doc yields cleared=true for provider turns, undefined for reseed
      const rev3 = yield* service.update({
        threadId,
        role: "none",
        rolePresetOverrides: null,
        threadDoc: "",
        expectedRevision: NonNegativeInt.make(2),
      });
      assert.strictEqual(rev3.revision, 3);
      const providerAfterClear = yield* service.forProvider(threadId);
      assert.isDefined(providerAfterClear);
      assert.strictEqual(providerAfterClear?.cleared, true);
      assert.strictEqual(providerAfterClear?.revision, 3);
      assert.isUndefined(yield* ThreadConstitutionService.getThreadConstitutionForReseed(threadId));
    }).pipe(Effect.provide(makeTestLayer())),
);

import { assert, expect, it } from "@effect/vitest";
import type { ThreadId } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import {
  instanceId,
  boxEnvironmentId,
  makeTestLayer,
  claudeCode,
  call,
  failureCode,
  launch,
} from "../../testkit/McpThreadHarness.ts";

it.layer(makeTestLayer())("thread groups", (it) => {
  it.effect(
    "launches nested groups at creation and validates entire batches before moving threads",
    () =>
      Effect.gen(function* () {
        const events = yield* EventStore.EventStoreV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const parent = yield* launch(claudeCode, "Group owner", { message: "Coordinate" });
        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId: boxEnvironmentId,
          requestNamespace: "session:nested",
          thread: {
            threadId: parent,
            providerSessionId: "session",
            providerInstanceId: instanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
          threadGroups: true,
        };
        const groupOf = (id: ThreadId) =>
          projections.getThreadShell(id).pipe(Effect.map((shell) => shell?.group ?? null));
        const nested = {
          name: "Build",
          nestUnderCurrentGroup: true,
          pinned: true,
          icon: { kind: "lucide", name: "rocket", color: "sky" } as const,
        };
        const request = {
          group: nested,
          title: "Builder",
          clientRequestId: "nested-single",
          groupPinned: true,
        };
        // Title generation can emit unrelated metadata while these requests run.
        const groupEvents = (afterSequence: number) =>
          events.read({ afterSequence }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "thread.created" || event.type === "thread.tags-updated",
            ),
            Stream.runCollect,
          );
        const before = yield* events.latestApplicationSequence;
        for (const [who, extra, code, detail] of [
          [{ ...scope, threadGroups: false }, {}, "capability_denied"],
          [{ ...claudeCode, threadGroups: true }, {}, "invalid_request"],
          [scope, { environmentId: "other" }, "invalid_request", "nestUnderCurrentGroup"],
          // A valid remote group reaches the (unavailable) link even if local groups are off.
          [
            { ...scope, threadGroups: false },
            { environmentId: "other", group: { name: "Remote" } },
            "invalid_request",
            "not linked to other",
          ],
          [
            { ...scope, threadGroups: false },
            {
              environmentId: "other",
              group: { name: "Remote", icon: { kind: "monogram", text: "ABC", color: "red" } },
            },
            "invalid_request",
            "monograms",
          ],
          [scope, { group: { ...nested, parentGroupId: null } }, "invalid_request"],
        ] as const) {
          const denied = yield* call(who, "deva_thread_launch", { ...request, ...extra });
          assert.equal(failureCode(denied), code, JSON.stringify(denied.content));
          if (detail) assert.include(JSON.stringify(denied.content), detail);
        }
        assert.deepEqual(yield* groupEvents(before), []);
        const failedLaunch = yield* call(scope, "deva_thread_launch", {
          ...request,
          clientRequestId: "missing-parent",
          parentThreadId: "missing",
        });
        assert.isTrue(failedLaunch.isError);
        assert.isNull(yield* groupOf(parent));
        const failedBatch = yield* call(scope, "deva_thread_launch", {
          group: nested,
          threads: [{ target: { model: "not-available" } }],
        });
        assert.isTrue(failedBatch.isError);
        assert.isNull(yield* groupOf(parent));
        const first = yield* launch(scope, request.title, request);
        const root = yield* groupOf(parent);
        assert.isNotNull(root);
        const build = (yield* groupOf(first))!;
        assert.deepEqual(build, {
          id: build.id,
          name: nested.name,
          pinned: true,
          icon: nested.icon,
          parentGroupId: root!.id,
        });
        const created = yield* Stream.runCollect(events.read({ threadId: first }));
        assert.deepEqual(
          created
            .filter(
              ({ event }) =>
                event.type === "thread.created" || event.type === "thread.tags-updated",
            )
            .map(({ event }) => event.type),
          ["thread.created"],
        );
        assert.isDefined((yield* projections.getThreadShell(first))?.groupPinnedAt);
        const sibling = yield* launch(scope, "Sibling", {
          group: { id: build.id, name: build.name },
        });
        assert.deepEqual(yield* groupOf(sibling), build);

        const mid = { id: "tests", name: "Tests", nestUnderCurrentGroup: true };
        const leaf = { id: "unit", name: "Unit", parentGroupId: mid.id };
        const batch = {
          clientRequestId: "nested-batch",
          group: nested,
          threads: [
            { title: "A" },
            { title: "B" },
            { title: "C", group: mid },
            { title: "D", group: leaf },
          ],
        };
        const start = yield* events.latestApplicationSequence;
        for (const group of [
          { name: "Too deep", parentGroupId: leaf.id },
          { name: "Missing", parentGroupId: "missing" },
          { name: "Bad", icon: { kind: "monogram", text: "ABC", color: "red" } },
        ]) {
          const bad = yield* call(scope, "deva_thread_launch", {
            ...batch,
            threads: [...batch.threads, { group }],
          });
          assert.equal(failureCode(bad), "invalid_request", JSON.stringify(bad.content));
          assert.deepEqual(yield* groupEvents(start), []);
        }
        const result = yield* call(scope, "deva_thread_launch", batch);
        assert.isFalse(result.isError, JSON.stringify(result.content));
        const ids = (
          result.structuredContent as { threads: Array<{ threadId: ThreadId }> }
        ).threads.map((thread) => thread.threadId);
        const [a, b, c, d] = yield* Effect.forEach(ids, groupOf);
        assert.deepEqual(a, b);
        assert.notEqual(a?.id, build.id);
        assert.equal(a?.parentGroupId, root!.id);
        assert.equal(c?.parentGroupId, root!.id);
        assert.deepEqual(d, leaf);
        const move = (args: Record<string, unknown>) =>
          call(scope, "deva_thread_group", { action: "group", group: nested, ...args });
        const beforeMove = yield* events.latestApplicationSequence;
        for (const args of [
          { threadId: first, threadIds: [sibling] },
          { threadIds: [first, parent] },
          { threadIds: [first, sibling], group: { name: "Invalid", parentGroupId: build.id } },
          { threadIds: [first, sibling], group: { name: "Deep", parentGroupId: leaf.id } },
        ]) {
          assert.equal(failureCode(yield* move(args)), "invalid_request");
          assert.deepEqual(yield* groupEvents(beforeMove), []);
        }
        const moved = yield* move({ threadIds: [first, sibling, first] });
        assert.isFalse(moved.isError, JSON.stringify(moved.content));
        const destination = yield* groupOf(first);
        assert.deepEqual(
          (moved.structuredContent as { updatedThreadIds: ThreadId[] }).updatedThreadIds,
          [first, sibling],
        );
        assert.deepEqual(yield* groupOf(sibling), destination);
        assert.equal(destination?.parentGroupId, root!.id);
        assert.notEqual(destination?.id, build.id);
        assert.isUndefined((yield* projections.getThreadShell(first))?.groupPinnedAt);
        const changes = yield* Stream.runCollect(
          events.read({ afterSequence: beforeMove, eventType: "thread.tags-updated" }),
        );
        assert.deepEqual(
          changes.map(({ event }) => event.threadId),
          [first, sibling],
        );
        const join = yield* move({
          threadId: ids[0],
          group: { id: destination!.id, name: destination!.name },
        });
        assert.isFalse(join.isError);
        assert.deepEqual(yield* groupOf(ids[0]!), destination);
        yield* call(scope, "deva_thread_group", {
          action: "ungroup",
          threadIds: [first, sibling, parent],
        });
        assert.equal(yield* launch(scope, request.title, request), first);
        assert.isFalse((yield* call(scope, "deva_thread_launch", batch)).isError);
        assert.isNull(yield* groupOf(first));
        assert.isNull(yield* groupOf(parent));
      }),
  );

  it.effect.each([
    { label: "a sole member", count: 1, extra: false },
    { label: "all members", count: 2, extra: false },
    { label: "all members and an outsider", count: 2, extra: true },
  ])("promotes an existing child when moving $label into it", ({ count, extra }) =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const scope = { ...claudeCode, threadGroups: true };
      const parent = { id: `parent-${count}-${extra}`, name: "Parent" };
      const child = { id: `child-${count}-${extra}`, name: "Child" };
      const members = yield* Effect.forEach(Array.from({ length: count }), (_, i) =>
        launch(scope, `Member ${i}`, { group: parent }),
      );
      const original = yield* launch(scope, "Original", {
        group: { ...child, parentGroupId: parent.id, pinned: true },
      });
      if (extra) members.push(yield* launch(scope, "Outsider"));
      const result = yield* call(scope, "deva_thread_group", {
        action: "group",
        group: child,
        ...(count === 1 ? { threadId: members[0] } : { threadIds: members }),
      });
      assert.isFalse(result.isError, JSON.stringify(result.content));
      if (count > 1) expect(result.structuredContent).toMatchObject({ group: child });
      for (const id of [original, ...members]) {
        assert.deepEqual((yield* projections.getThreadShell(id))?.group, child);
      }
    }),
  );

  it.effect("rejects a new child of a parent the batch would empty before any moves", () =>
    Effect.gen(function* () {
      const scope = { ...claudeCode, threadGroups: true };
      const group = { id: "empty-source", name: "Parent" };
      const threadIds = yield* Effect.forEach(["One", "Two"], (title) =>
        launch(scope, title, { group }),
      );
      const events = yield* EventStore.EventStoreV2;
      const afterSequence = yield* events.latestApplicationSequence;
      const result = yield* call(scope, "deva_thread_group", {
        action: "group",
        threadIds,
        group: { name: "NewSub", parentGroupId: group.id },
      });
      const error = result.content[0];
      assert.isTrue(result.isError);
      assert(error?.type === "text");
      expect(JSON.parse(error.text)).toMatchObject({
        code: "invalid_request",
        message: `This move would empty parent group "${group.id}".`,
      });
      assert.deepEqual(
        yield* Stream.runCollect(events.read({ afterSequence, eventType: "thread.tags-updated" })),
        [],
      );
    }),
  );
});

import {
  CommandId,
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadShell,
  type ThreadGroup,
  type ThreadGroupInput,
  type ThreadId,
  validateThreadGroupParent,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  canShareGroup,
  groupIconProblem,
  newGroupFor,
  threadGroupParentErrorMessage,
} from "../orchestration-v2/threadGroups.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { dispatchFailure, launchCommandId, unavailable } from "./threadAccess.ts";

type Threads = ThreadManagement.ThreadManagementService["Service"];
type Caller = Pick<
  OrchestrationV2ThreadShell,
  "id" | "title" | "lineage" | "delegatedFrom" | "workflowRun" | "group"
>;
type Root = { readonly threadId: ThreadId; readonly group: ThreadGroup };

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const requireGroups = (scope: McpInvocationScope) =>
  scope.threadGroups === true
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Thread groups is off on this machine. The user can turn it on in its Settings.",
        }),
      );

export const checkInput = Effect.fn("ThreadGroupPlan.checkInput")(function* (
  scope: McpInvocationScope,
  input: ThreadGroupInput,
  caller: Caller | undefined,
) {
  yield* requireGroups(scope);
  const problem = groupIconProblem(input.icon);
  if (problem) return yield* invalid(problem);
  if (!input.nestUnderCurrentGroup) return;
  if (input.parentGroupId !== undefined)
    return yield* invalid("Choose either nestUnderCurrentGroup or parentGroupId.");
  if (!caller || !canShareGroup(caller))
    return yield* invalid(
      "nestUnderCurrentGroup requires a listed calling thread on this machine.",
    );
});

export const launchGroup = Effect.fn("ThreadGroupPlan.launchGroup")(function* (
  scope: McpInvocationScope,
  input: ThreadGroupInput | undefined,
  clientRequestId: string | undefined,
  index?: number,
) {
  if (!input || input.id !== undefined) return input;
  const id =
    clientRequestId === undefined
      ? yield* (yield* SecureRandom.SecureRandom).uuidV4()
      : (yield* launchCommandId(
          `group:${index ?? "shared"}:${scope.requestNamespace}`,
          clientRequestId,
        )).slice(-64);
  return { ...input, id };
});

export const plan = Effect.fn("ThreadGroupPlan.plan")(function* (
  threads: Threads,
  caller: Caller | undefined,
  inputs: readonly (ThreadGroupInput | undefined)[],
  moving: readonly Pick<OrchestrationV2ThreadShell, "id" | "group">[] = [],
) {
  const groups: Array<ThreadGroup | undefined> = [];
  let root: Root | undefined;
  if (!inputs.some(Boolean)) return { groups, root };
  const topology = yield* threads.listLiveThreadGroupTopology().pipe(Effect.mapError(unavailable));
  const parents = new Map([...topology].map(([id, entry]) => [id, entry.parentGroupId]));
  const resolved = new Map<string, ThreadGroup>();
  if (inputs.some((input) => input?.nestUnderCurrentGroup) && caller && !caller.group) {
    const group = newGroupFor(caller);
    if (!group || moving.some((target) => target.id === caller.id)) {
      return yield* invalid("The calling thread cannot leave its new parent group empty.");
    }
    root = { threadId: caller.id, group };
    parents.set(group.id, null);
  }
  for (const input of inputs) {
    if (!input) {
      groups.push(undefined);
      continue;
    }
    const id = input.id ?? (yield* (yield* SecureRandom.SecureRandom).uuidV4());
    let existing = resolved.get(id);
    if (!existing && topology.has(id)) {
      const snapshot = yield* threads
        .getShellSnapshot({ location: "active", groupId: id })
        .pipe(Effect.mapError(unavailable));
      // Older clients can leave some members without the group icon or pin.
      const members = snapshot.threads.flatMap((member) =>
        member.group?.id === id ? [member.group] : [],
      );
      existing = {
        id,
        name: input.name,
        icon: members.find((member) => member.icon)?.icon,
        parentGroupId: members.find((member) => member.parentGroupId != null)?.parentGroupId,
        pinned: members.some((member) => member.pinned),
      };
    }
    const parentGroupId = input.nestUnderCurrentGroup
      ? (caller?.group?.id ?? root?.group.id)
      : input.parentGroupId === undefined
        ? existing?.parentGroupId
        : input.parentGroupId;
    const icon = input.icon ?? existing?.icon;
    const problem = groupIconProblem(icon);
    if (problem) return yield* invalid(problem);
    const group: ThreadGroup = {
      id,
      name: input.name,
      ...(icon ? { icon } : {}),
      ...(parentGroupId == null ? {} : { parentGroupId }),
      ...(parentGroupId != null && (input.pinned ?? existing?.pinned) ? { pinned: true } : {}),
    };
    const validate = () => {
      if (parentGroupId == null) return;
      const result = validateThreadGroupParent({ groupId: id, parentGroupId, groups: parents });
      if (!result.ok)
        return invalid(threadGroupParentErrorMessage(result.reason, id, parentGroupId));
    };
    const error = validate();
    if (error) return yield* error;
    // Each move can empty a source group and promote its children before the next move.
    const leaving = new Map<string, number>();
    for (const target of moving) {
      const old = target.group?.id;
      if (!old || old === id) continue;
      const count = (leaving.get(old) ?? 0) + 1;
      leaving.set(old, count);
      if (count < (topology.get(old)?.memberCount ?? 0)) continue;
      const promoted = parents.get(old) ?? null;
      parents.delete(old);
      for (const [child, parent] of parents) {
        if (parent === old) parents.set(child, promoted);
      }
      const moveError = validate();
      if (moveError) return yield* moveError;
    }
    // Adding a member without a parent does not detach other members of the same group.
    parents.set(id, parentGroupId ?? parents.get(id) ?? null);
    resolved.set(id, group);
    groups.push(group);
  }
  return { groups, root };
});

export const withCallerRoot = <A, E, R>(
  threads: Threads,
  root: Root | undefined,
  work: Effect.Effect<A, E, R>,
) => {
  if (!root) return work;
  const set = (undo: boolean) =>
    threads.dispatch({
      type: "thread.group.set",
      commandId: CommandId.make(`group:${undo ? "undo" : "claim"}:${root.group.id}`),
      threadId: root.threadId,
      expectedGroup: undo ? root.group : null,
      group: undo ? null : root.group,
    });
  return Effect.acquireUseRelease(
    set(false).pipe(Effect.mapError(dispatchFailure)),
    () => work,
    (_, exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : Effect.gen(function* () {
            // A failed batch may already have created a child, or a concurrent launch may have joined.
            const topology = yield* threads.listLiveThreadGroupTopology();
            if ((topology.get(root.group.id)?.memberCount ?? 0) > 1) return;
            for (const entry of topology.values())
              if (entry.parentGroupId === root.group.id) return;
            yield* set(true);
          }).pipe(Effect.ignore),
  );
};

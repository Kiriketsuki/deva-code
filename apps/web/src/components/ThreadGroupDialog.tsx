import { useAtomValue } from "@effect/atom-react";
import { randomUUID } from "../lib/utils";
import { thrownErrorMessage } from "@deva/client-runtime/errors";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import { squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import { threadGroupName } from "@deva/client-runtime/state/thread-groups";
import {
  canNestThreadGroup,
  formatGroupBreadcrumb,
} from "@deva/client-runtime/state/thread-topology";
import { filterVisibleThreadListThreads } from "@deva/client-runtime/state/thread-list";
import { ThreadGroupId, type ThreadGroup } from "@deva/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { create } from "zustand";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../state/entities";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { textDirection } from "../textDirection";
import { Button } from "./ui/button";
import { DialogWindow } from "./DialogWindow";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { toastManager } from "./ui/toast";
import { ThreadGroupIcon } from "./ProjectFavicon";

// The full Lucide set loads only when a group is edited.
const GroupIconEditor = lazy(() => import("./ThreadGroupIconEditor"));

const NO_PARENT_VALUE = "__none__";

type Thread = EnvironmentThreadShell;
type Request =
  | { kind: "add"; threads: readonly Thread[]; defaultParentGroupId?: string | null }
  | {
      kind: "create-subgroup";
      parentGroup: ThreadGroup;
      threads?: readonly Thread[];
      onCreateSubgroup?: (group: ThreadGroup) => void;
    }
  | { kind: "rename" | "dissolve"; threads: readonly Thread[]; group: ThreadGroup };

const useRequest = create<{ request: (Request & { key: string }) | null }>(() => ({
  request: null,
}));
export function openThreadGroupDialog(request: Request) {
  useRequest.setState({ request: { ...request, key: randomUUID() } });
}

export function ThreadGroupDialogHost() {
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ThreadGroupDialog request={request} close={close} />
    </DialogWindow>
  );
}

type GroupChange = { readonly thread: Thread; readonly group: ThreadGroup | null };

/** The changes that take each grouped thread out of its group. */
export function ungrouped(threads: readonly Thread[]): GroupChange[] {
  return threads.flatMap((thread) => (thread.group ? [{ thread, group: null }] : []));
}

/**
 * Builds the changes to dissolve `group`: direct members become ungrouped and direct child
 * sub-groups are promoted to `group.parentGroupId ?? null`.
 */
function dissolveThreadGroupChanges(
  allThreads: readonly Thread[],
  group: ThreadGroup,
): { readonly changes: GroupChange[]; readonly promotedChildCount: number } {
  const promotedParentId = group.parentGroupId ?? null;
  const changes: GroupChange[] = [];
  const promotedChildGroupIds = new Set<string>();
  for (const thread of allThreads) {
    if (!thread.group) continue;
    if (thread.group.id === group.id) {
      changes.push({ thread, group: null });
    } else if (thread.group.parentGroupId === group.id) {
      promotedChildGroupIds.add(thread.group.id);
      changes.push({
        thread,
        group: {
          id: thread.group.id,
          name: thread.group.name,
          ...(thread.group.icon ? { icon: thread.group.icon } : {}),
          ...(promotedParentId !== null && thread.group.pinned === true ? { pinned: true } : {}),
          parentGroupId: promotedParentId,
        },
      });
    }
  }
  return { changes, promotedChildCount: promotedChildGroupIds.size };
}

/**
 * The groups a menu offers for `threads`, by name: each unsettled group that does not hold all
 * of them.
 * Null when a thread's machine has Thread groups off, so the menu has no group items.
 */
export function joinableGroups(threads: readonly Thread[]): ThreadGroup[] | null {
  if (!threads.every((thread) => readEnvironmentThreadGroupsEnabled(thread.environmentId)))
    return null;
  return appAtomRegistry
    .get(environmentThreadShells.listedThreadGroupsAtom)
    .filter((group) => threads.some((thread) => thread.group?.id !== group.id));
}

/**
 * Moves threads into or out of groups, each on its own environment. A thread that changed group
 * since the caller read it keeps its newer group. Returns the changes that failed.
 */
export function useSetThreadGroups() {
  const gt = useGT();
  const m = useMessages();
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  return async (changes: readonly GroupChange[]): Promise<readonly GroupChange[]> => {
    const results = await Promise.all(
      changes.map(({ thread, group }) =>
        setGroup({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, group, expectedGroup: thread.group ?? null },
        }),
      ),
    );
    const failed = results.find((result) => result._tag === "Failure");
    if (failed) {
      toastManager.add({
        type: "error",
        title: gt`Some threads could not be updated`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(failed), m) ??
          gt`Check the connection and try again.`,
      });
    }
    return changes.filter((_, index) => results[index]?._tag === "Failure");
  };
}

const EMPTY_THREAD_GROUPS_ATOM = Atom.make<ReadonlyArray<ThreadGroup>>(Object.freeze([]));
const ZERO_MEMBER_COUNT_ATOM = Atom.make(0);

const visibleThreadsAtom = Atom.make((get) =>
  filterVisibleThreadListThreads(get(environmentThreadShells.threadShellsAtom), {
    delegatedUnderParent: get(environmentThreadShells.delegatedUnderParentAtom),
  }),
);

const visibleGroupMemberCountAtom = Atom.family((groupId: string) =>
  Atom.make(
    (get) => get(visibleThreadsAtom).filter((thread) => thread.group?.id === groupId).length,
  ),
);

function ThreadGroupDialog({ request, close }: { request: Request; close: () => void }) {
  const gt = useGT();
  const groups = useAtomValue(
    request.kind === "dissolve"
      ? EMPTY_THREAD_GROUPS_ATOM
      : environmentThreadShells.listedThreadGroupsAtom,
  );
  const memberCount = useAtomValue(
    request.kind === "rename"
      ? visibleGroupMemberCountAtom(request.group.id)
      : ZERO_MEMBER_COUNT_ATOM,
  );
  const [name, setName] = useState(request.kind === "rename" ? request.group.name : "");
  const [parentGroupId, setParentGroupId] = useState<string | null>(() => {
    if (request.kind === "rename") return request.group.parentGroupId ?? null;
    if (request.kind === "create-subgroup") return request.parentGroup.id;
    if (request.kind === "add") return request.defaultParentGroupId ?? null;
    return null;
  });
  // The heading may miss the icon when a filter hides the member that holds it.
  const [icon, setIcon] = useState<ThreadGroup["icon"] | null>(() =>
    request.kind === "rename"
      ? (request.group.icon ??
        readThreadShells().find(
          (thread) => thread.group?.id === request.group.id && thread.group.icon,
        )?.group?.icon)
      : undefined,
  );
  const [busy, setBusy] = useState(false);
  // After a partial failure, retry only the threads that did not move: the moved ones no longer
  // match their snapshot group, so resending them would fail the server's membership check.
  const [pendingThreads, setPendingThreads] = useState(
    request.kind === "add" ? request.threads : [],
  );
  const setGroups = useSetThreadGroups();
  const removing = request.kind === "dissolve";
  const groupName = threadGroupName(name);
  const creatingSubgroup = request.kind === "create-subgroup";

  const hasChildSubgroups =
    removing &&
    readThreadShells().some((thread) => thread.group?.parentGroupId === request.group.id);

  // Filter candidate parents with canNestThreadGroup so cyclic or too-deep targets cannot be chosen.
  const editingGroupId = request.kind === "rename" ? request.group.id : null;
  const parentOptions = groups
    .filter((candidate) => canNestThreadGroup(editingGroupId, candidate.id, groups))
    .map((candidate) => ({
      id: candidate.id,
      label: formatGroupBreadcrumb(candidate.id, groups),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const effectiveParentGroupId =
    parentGroupId !== null && parentOptions.some((option) => option.id === parentGroupId)
      ? parentGroupId
      : null;

  // Match only offered groups so typing a name cannot silently reopen a settled group.
  const namedGroup =
    request.kind === "add"
      ? groups.find((g) => g.name.toLowerCase() === groupName?.toLowerCase())
      : undefined;

  const apply = async (target: ThreadGroup | null) => {
    setBusy(true);
    if (removing) {
      const { changes } = dissolveThreadGroupChanges(readThreadShells(), request.group);
      await setGroups(changes);
      close();
      return;
    }
    if (creatingSubgroup) {
      if (target !== null && request.threads && request.threads.length > 0) {
        await setGroups(request.threads.map((thread) => ({ thread, group: target })));
      } else if (target !== null && request.onCreateSubgroup) {
        request.onCreateSubgroup(target);
      }
      close();
      return;
    }
    // A rename or ungroup covers every member, including threads a filter or the archive hides.
    const targets =
      request.kind === "add"
        ? pendingThreads
        : readThreadShells().filter((thread) => thread.group?.id === request.group.id);
    const failed = await setGroups(targets.map((thread) => ({ thread, group: target })));
    if (failed.length === 0) {
      close();
      return;
    }
    setPendingThreads(failed.map((change) => change.thread));
    setBusy(false);
  };

  const title =
    request.kind === "rename"
      ? gt`Edit group`
      : removing
        ? gt`Ungroup threads`
        : creatingSubgroup
          ? gt`New sub-group`
          : gt`Add to group`;

  const submit = () => {
    if (busy) return;
    if (removing) return void apply(null);
    if (groupName === null || icon === null) return;
    if (request.kind === "rename") {
      const pinned =
        effectiveParentGroupId !== null &&
        (request.group.pinned === true ||
          readThreadShells().some(
            (thread) =>
              thread.archivedAt === null &&
              thread.group?.id === request.group.id &&
              thread.group.pinned === true,
          ));
      const nextGroup: ThreadGroup = {
        id: request.group.id,
        name: groupName,
        ...(icon ? { icon } : {}),
        ...(pinned ? { pinned: true } : {}),
        parentGroupId:
          effectiveParentGroupId !== null ? ThreadGroupId.make(effectiveParentGroupId) : null,
      };
      void apply(nextGroup);
      return;
    }
    if (creatingSubgroup) {
      const nextGroup: ThreadGroup = {
        id: ThreadGroupId.make(randomUUID()),
        name: groupName,
        ...(effectiveParentGroupId !== null
          ? { parentGroupId: ThreadGroupId.make(effectiveParentGroupId) }
          : {}),
      };
      void apply(nextGroup);
      return;
    }
    void apply(
      namedGroup ?? {
        id: ThreadGroupId.make(randomUUID()),
        name: groupName,
        ...(effectiveParentGroupId !== null
          ? { parentGroupId: ThreadGroupId.make(effectiveParentGroupId) }
          : {}),
      },
    );
  };

  const selectedParentLabel =
    effectiveParentGroupId !== null
      ? (parentOptions.find((option) => option.id === effectiveParentGroupId)?.label ??
        gt`None (top-level)`)
      : gt`None (top-level)`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className={request.kind === "rename" ? "sm:w-[34rem]" : "sm:max-w-md"}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <ListTreeIcon className="size-4" />
                {title}
              </span>
            </DialogTitle>
            {removing ? (
              <DialogDescription>
                {hasChildSubgroups ? (
                  <T>
                    Threads stay in their current lists. Direct sub-groups will be promoted one
                    level.
                  </T>
                ) : (
                  <T>Threads stay in their current lists.</T>
                )}
              </DialogDescription>
            ) : request.kind === "rename" ? (
              <DialogDescription>
                <T>Change the group's name, parent group, icon, and color.</T>
              </DialogDescription>
            ) : creatingSubgroup ? (
              <DialogDescription>
                <T>Create a nested sub-group inside another group.</T>
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel>
            {request.kind === "rename" ? (
              <Suspense fallback={<div className="h-[34rem]" />}>
                <GroupIconEditor
                  name={name}
                  onNameChange={setName}
                  fallbackName={request.group.name}
                  icon={icon}
                  onIconChange={setIcon}
                  parentGroupId={effectiveParentGroupId}
                  onParentGroupIdChange={setParentGroupId}
                  parentOptions={parentOptions}
                  count={memberCount}
                />
              </Suspense>
            ) : removing ? null : (
              <div className="space-y-3">
                <Input
                  aria-label={creatingSubgroup ? gt`Sub-group name` : gt`Group name`}
                  dir="auto"
                  autoFocus
                  placeholder={creatingSubgroup ? gt`Sub-group name` : gt`Group name`}
                  value={name}
                  maxLength={80}
                  onChange={(event) => setName(event.target.value)}
                />
                {parentOptions.length > 0 && (creatingSubgroup || !namedGroup) ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="thread-group-dialog-parent">
                      <T>Parent group</T>
                    </Label>
                    <div className="w-full">
                      <Select
                        value={effectiveParentGroupId ?? NO_PARENT_VALUE}
                        onValueChange={(value) => {
                          setParentGroupId(
                            value === null || value === NO_PARENT_VALUE ? null : value,
                          );
                        }}
                      >
                        <SelectTrigger
                          id="thread-group-dialog-parent"
                          size="sm"
                          aria-label={gt`Parent group`}
                        >
                          <SelectValue>{selectedParentLabel}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start" alignItemWithTrigger={false}>
                          <SelectItem value={NO_PARENT_VALUE}>{gt`None (top-level)`}</SelectItem>
                          {parentOptions.map((option) => (
                            <SelectItem key={option.id} value={option.id}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
            {request.kind === "add" && groups.length > 0 ? (
              <div className="mt-3 flex flex-col">
                {groups
                  .filter(
                    (g) =>
                      request.threads.some((t) => t.group?.id !== g.id) &&
                      formatGroupBreadcrumb(g.id, groups)
                        .toLowerCase()
                        .includes((groupName ?? "").toLowerCase()),
                  )
                  .map((g) => {
                    const label = formatGroupBreadcrumb(g.id, groups);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void apply(g)}
                        className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
                      >
                        <ThreadGroupIcon
                          icon={g.icon}
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate" dir={textDirection(label)}>
                          {label}
                        </span>
                      </button>
                    );
                  })}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              disabled={busy || (!removing && (groupName === null || icon === null))}
            >
              {removing
                ? title
                : request.kind === "rename"
                  ? gt`Save`
                  : creatingSubgroup
                    ? gt`Create sub-group`
                    : namedGroup
                      ? gt`Add to group`
                      : gt`Create group`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

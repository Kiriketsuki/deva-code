import { THREAD_SETTLE_POLICIES } from "@deva/contracts";
import { priorityChoices, priorityLabel } from "@deva/client-runtime/state/priority-quota";
import { DIRECT_DELIVERY_COPY } from "@deva/client-runtime/state/thread-workflows";
import type {
  ContextMenuItem,
  KeybindingCommand,
  ThreadGroup,
  ThreadId,
  ThreadSettlePolicy,
  ThreadSettlePolicyOverride,
  ThreadPriority,
} from "@deva/contracts";
import type { SnoozePreset } from "@deva/client-runtime/state/thread-settled";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

export type ThreadActionMenuId =
  | "priority"
  | `priority:${ThreadPriority | "clear"}`
  | "find"
  | "popout"
  | "broadcast"
  | "reveal-in-graph"
  | "new-thread-on-branch"
  | "turn-into-project"
  | "project-settings"
  | "pin"
  | "unpin"
  | "pin-in-group"
  | "unpin-in-group"
  | "settle"
  | "unsettle"
  | "settle-policy"
  | `settle-policy:${ThreadSettlePolicy}`
  | "settle-policy:protections"
  | "direct-delivery"
  | "template"
  | `template:${string}`
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | GroupMenuId
  | "set-parent"
  | `set-parent:${string}`
  | "clear-parent"
  | "rename"
  | "regenerate-title"
  | "handheld-compact"
  | "mark-unread"
  | "organize"
  | "hand-off"
  | "move-workspace"
  | "continue-elsewhere"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "archive"
  | "delete";

/** `group` opens the dialog. `group:<id>` joins that group. `groups` is the submenu itself. */
export type GroupMenuId = "groups" | "group" | `group:${string}` | "ungroup";

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(
  options: {
    readonly hasPath: boolean;
    readonly hasBranch: boolean;
    readonly hasProject: boolean;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return [
    {
      id: "copy",
      label: resolve(msg({ context: "submenu of things to copy" })`Copy`),
      icon: "copy",
      disabled: !options.hasPath && !options.hasBranch,
      children: [
        ...(options.hasPath
          ? [
              {
                id: "copy-path" as const,
                label: resolve(msg({ context: "copy the file path" })`Path`),
                icon: "folder",
              },
            ]
          : []),
        ...(options.hasBranch
          ? [
              {
                id: "copy-branch" as const,
                label: resolve(msg({ context: "copy the git branch name" })`Branch`),
                icon: "git-branch",
              },
            ]
          : []),
      ],
    },
    ...(options.hasProject
      ? [
          {
            id: "project-settings" as const,
            label: resolve(msg("Project settings")),
            icon: "settings",
          },
        ]
      : []),
    {
      id: "discard",
      label: resolve(msg("Discard draft")),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

export interface ThreadActionMenuState {
  readonly priority?: ThreadPriority | null | undefined;
  readonly canOperate: boolean;
  /** Settle, snooze and their undo stay available until the host denies the operate scope. */
  readonly canTriage?: boolean;
  readonly canFind?: boolean;
  /** Labs pop-out windows are on, or the thread has a window to return from. */
  readonly canPopout?: boolean;
  readonly isPoppedOut?: boolean;
  /** False where no inline title editor is rendered, such as sidebar search results. */
  readonly canRename?: boolean;
  readonly grouped?: boolean;
  /** True when the thread is pinned to the top of its current group or sub-group. */
  readonly isGroupPinned?: boolean;
  /** True when the thread's current group is a nested sub-group (`parentGroupId != null`). */
  readonly isInSubgroup?: boolean;
  /** The groups this thread can join. */
  readonly groups?: ReadonlyArray<ThreadGroup>;
  /** Server supports thread hierarchy & topology actions. */
  readonly supportsTopology?: boolean;
  readonly hasHierarchyChildren?: boolean;
  /** True when the thread currently has an explicit `hierarchyParentThreadId`. */
  readonly hasHierarchyParent?: boolean;
  /** Valid organizational parent candidates on the same environment. */
  readonly parentCandidates?: ReadonlyArray<{ readonly id: ThreadId; readonly title: string }>;
  readonly branch: string | null;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  /** The stored choice: `inherit` when the thread has no override. */
  readonly settlePolicy: ThreadSettlePolicy;
  /** What `inherit` resolves to for this thread's role. */
  readonly roleSettlePolicy: ThreadSettlePolicyOverride;
  /** Absent on a server without the choice, and where the thread is not open. */
  readonly directDelivery?: { readonly on: boolean; readonly takesNextTurnOnly: boolean };
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly templates?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly detail?: string;
  }>;
  readonly activeTemplateId?: string;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  /** The server marks unread against the latest run's completion, so in-flight runs cannot be. */
  readonly hasCompletedRun: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly settlePolicy: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** The thread's machine offers links, this client may move threads, and no move is under way. */
  readonly canContinueElsewhere?: boolean;
  readonly canMoveWorkspace?: boolean;
  /** The thread can start or review handheld pre-compaction & guided reseed. */
  readonly canHandheldCompact?: boolean;
  /** A handheld pre-compaction session is already active on this thread. */
  readonly handheldCompactionActive?: boolean;
  /** A No project thread with its own folder, on a server that can promote it. */
  readonly canTurnIntoProject?: boolean;
  /** Only for the open thread's menu: elsewhere these shortcuts would act on another thread. */
  readonly shortcutLabel?: (command: KeybindingCommand) => string | null;
}

/**
 * The sidebar row menu leaves out header-only actions such as Find and Settle policy. Group choices
 * open the group dialog, which lists the groups itself.
 */
export type SidebarThreadMenuState = Omit<
  ThreadActionMenuState,
  | "canFind"
  | "settlePolicy"
  | "roleSettlePolicy"
  | "directDelivery"
  | "groups"
  | "templates"
  | "activeTemplateId"
  | "supports"
> & {
  readonly supports: Omit<ThreadActionMenuState["supports"], "settlePolicy">;
  /** Delete asks first only while the confirm setting is on, so only then does it read Delete…. */
  readonly confirmsDelete: boolean;
};

/**
 * Local navigation, read markers, and copying remain available to read-only clients. Organize and
 * Hand off are only submenus; their children decide.
 */
function settlePolicyLabel(policy: ThreadSettlePolicy, resolve: MessageResolver): string {
  switch (policy) {
    case "inherit":
      return resolve(msg("Inherit from role"));
    case "immune":
      return resolve(msg({ context: "thread settle policy" })`Immune`);
    case "explicit":
      return resolve(msg({ context: "thread settle policy" })`Explicit only`);
    case "auto":
      return resolve(msg({ context: "thread settle policy" })`Auto`);
  }
}

function settlePolicyDetail(policy: ThreadSettlePolicyOverride, resolve: MessageResolver): string {
  switch (policy) {
    case "immune":
      return resolve(msg("Stays open after merges and inactivity. Agents cannot settle it."));
    case "explicit":
      return resolve(msg("Settles only when someone settles it."));
    case "auto":
      return resolve(msg("Follows the auto-settle settings."));
  }
}

const SETTLE_POLICY_BY_MENU_ID: Readonly<
  Record<`settle-policy:${ThreadSettlePolicy}`, ThreadSettlePolicy>
> = {
  "settle-policy:inherit": "inherit",
  "settle-policy:immune": "immune",
  "settle-policy:explicit": "explicit",
  "settle-policy:auto": "auto",
};

export function settlePolicyFromMenuId(
  id: `settle-policy:${ThreadSettlePolicy}`,
): ThreadSettlePolicy {
  return SETTLE_POLICY_BY_MENU_ID[id];
}

/** Owner threads inherit Immune and Orch threads inherit Explicit only. Other roles inherit Auto. */
function settlePolicyMenuItem(
  state: Pick<ThreadActionMenuState, "settlePolicy" | "roleSettlePolicy">,
  resolve: MessageResolver,
): ContextMenuItem<ThreadActionMenuId> {
  const effective = state.settlePolicy === "inherit" ? state.roleSettlePolicy : state.settlePolicy;
  return {
    id: "settle-policy",
    label: resolve(msg("Settle policy")),
    icon: "timer",
    detail: settlePolicyLabel(effective, resolve),
    children: [
      ...THREAD_SETTLE_POLICIES.map((policy) => ({
        id: `settle-policy:${policy}` as const,
        label: settlePolicyLabel(policy, resolve),
        detail:
          policy === "inherit"
            ? settlePolicyLabel(state.roleSettlePolicy, resolve)
            : settlePolicyDetail(policy, resolve),
        checked: policy === state.settlePolicy,
      })),
      {
        id: "settle-policy:protections" as const,
        label: resolve(
          msg("Pins, open child threads, open waits and Needs You cards also keep it open."),
        ),
        disabled: true,
        separatorBefore: true,
      },
    ],
  };
}

export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  return ![
    "find",
    "organize",
    "hand-off",
    "popout",
    "reveal-in-graph",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
  ].includes(action);
}

/**
 * The server marks unread against the latest run's completion, but a stopped run and a scheduled
 * check that said nothing never read as unread, so neither can be marked unread.
 */
export function canMarkLatestRunUnread(
  run: { readonly status: string; readonly completedAt?: string | null } | null | undefined,
  source?: { readonly latestRunQuiet?: boolean | undefined } | undefined,
): boolean {
  return (
    run?.completedAt != null &&
    run.status !== "interrupted" &&
    run.status !== "cancelled" &&
    source?.latestRunQuiet !== true
  );
}

export function isThreadTriageAction(action: string): boolean {
  return (
    action === "settle" ||
    action === "unsettle" ||
    action === "snooze" ||
    action === "unsnooze" ||
    action.startsWith("snooze:")
  );
}

/** Lists the groups to join. With none to join, the entry opens the dialog for a new group. */
export function buildGroupMenuItems(
  state: {
    readonly grouped: boolean;
    readonly groups: ReadonlyArray<ThreadGroup>;
    readonly disabled?: boolean;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<GroupMenuId>> {
  const { grouped, groups } = state;
  const lock = state.disabled ? { disabled: true } : {};
  return [
    groups.length === 0
      ? {
          id: "group",
          label: grouped ? resolve(msg("Move to group…")) : resolve(msg("Add to group…")),
          icon: "list-tree",
          ...lock,
        }
      : {
          id: "groups",
          label: grouped ? resolve(msg("Move to group")) : resolve(msg("Add to group")),
          icon: "list-tree",
          ...lock,
          children: [
            ...groups.map((group) => ({
              id: `group:${group.id}` as const,
              label: group.name,
              ...lock,
            })),
            { id: "group", label: resolve(msg("New group…")), separatorBefore: true, ...lock },
          ],
        },
    ...(grouped
      ? [
          {
            id: "ungroup" as const,
            label: resolve(msg("Remove from group")),
            icon: "ungroup",
            ...lock,
          },
        ]
      : []),
  ];
}

/** Thread actions whose keyboard shortcut runs the same action on the open thread. */
export const THREAD_ACTION_SHORTCUTS: Partial<Record<ThreadActionMenuId, KeybindingCommand>> = {
  popout: "thread.popout",
  settle: "thread.settle",
  unsettle: "thread.settle",
  pin: "thread.pin",
  unpin: "thread.pin",
  "regenerate-title": "thread.regenerateTitle",
  "handheld-compact": "thread.handheldCompact",
};

function withShortcutDetails(
  items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  shortcutLabel: ThreadActionMenuState["shortcutLabel"],
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  if (!shortcutLabel) return items;
  return items.map((item) => {
    const command = THREAD_ACTION_SHORTCUTS[item.id];
    const label = command ? shortcutLabel(command) : null;
    return label ? { ...item, detail: label } : item;
  });
}

function snoozeChildren(
  presets: ReadonlyArray<SnoozePreset>,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return [
    ...presets.map((preset) => ({
      id: `snooze:${preset.id}` as const,
      label: preset.label,
      detail: preset.whenLabel,
    })),
    {
      id: "snooze:custom" as const,
      label: resolve(msg("Custom…")),
      separatorBefore: presets.length > 0,
    },
  ];
}

/** Thread identifiers first, then workspace details. */
function copyChildren(
  branch: string | null,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return [
    { id: "copy-thread-id", label: resolve(msg("Thread ID")), icon: "hash" },
    ...(branch
      ? [
          {
            id: "copy-branch" as const,
            label: resolve(msg({ context: "copy the git branch name" })`Branch`),
            icon: "git-branch",
            separatorBefore: true,
          },
        ]
      : []),
    {
      id: "copy-path",
      label: resolve(msg({ context: "copy the file path" })`Path`),
      icon: "folder",
      separatorBefore: !branch,
    },
  ];
}

/** Joins groups of items with a separator before each group after the first non-empty one. */
export function joinMenuGroups<T extends string>(
  groups: ReadonlyArray<ReadonlyArray<ContextMenuItem<T>>>,
): ReadonlyArray<ContextMenuItem<T>> {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) =>
      group.map((item, itemIndex) =>
        index > 0 && itemIndex === 0 ? { ...item, separatorBefore: true } : item,
      ),
    );
}

function priorityMenu(
  state: Pick<ThreadActionMenuState, "priority">,
  resolve: MessageResolver,
): ContextMenuItem<ThreadActionMenuId> {
  return {
    id: "priority",
    label: resolve(msg("Set priority")),
    children: priorityChoices.map((priority) => ({
      id: `priority:${priority ?? "clear"}` as const,
      label: resolve(priorityLabel(priority)),
      checked: priority !== null && state.priority === priority,
    })),
  };
}

/** A submenu, or its only entry shown directly so a single choice needs no extra step. */
function submenuOrSingle(
  item: ContextMenuItem<ThreadActionMenuId>,
  children: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  if (children.length <= 1) return children;
  return [{ ...item, children }];
}

/** Without the operate scope, disable what needs it. A submenu is disabled when all its entries are. */
function lockForReadOnly(
  items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  canTriage: boolean,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return items.map((item) => {
    const locked =
      threadActionRequiresOperate(item.id) && !(canTriage && isThreadTriageAction(item.id));
    if (locked) {
      return {
        ...item,
        disabled: true,
        ...(item.children
          ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
          : {}),
      };
    }
    if (!item.children) return item;
    const children = lockForReadOnly(item.children, canTriage);
    return children.every((child) => child.disabled)
      ? { ...item, disabled: true, children }
      : { ...item, children };
  });
}

/**
 * The sidebar row menu: text only, in four groups (status, edit and organize, transfer and copy,
 * remove). Header-only actions such as New thread on branch and Auto-settle stay in the thread
 * header and command palette, and project settings and filters stay in the project controls.
 */
export function buildSidebarThreadMenuItems(
  state: SidebarThreadMenuState,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const status: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? {
                id: "unpin" as const,
                label: resolve(msg({ context: "verb, unpin the thread" })`Unpin`),
              }
            : { id: "pin" as const, label: resolve(msg({ context: "verb, pin the thread" })`Pin`) },
        ]
      : []),
    ...(state.grouped === true
      ? [
          state.isGroupPinned === true
            ? {
                id: "unpin-in-group" as const,
                label:
                  state.isInSubgroup === true
                    ? resolve(msg("Unpin from sub-group"))
                    : resolve(msg("Unpin from group")),
              }
            : {
                id: "pin-in-group" as const,
                label:
                  state.isInSubgroup === true
                    ? resolve(msg("Pin to top of sub-group"))
                    : resolve(msg("Pin to top of group")),
              },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? {
                id: "unsnooze" as const,
                label: resolve(msg({ context: "verb, wake a snoozed thread" })`Wake`),
              }
            : {
                id: "snooze" as const,
                label: resolve(msg({ context: "verb, snooze the thread" })`Snooze`),
                disabled: !state.canSnoozeNow,
                children: snoozeChildren(state.snoozePresets, resolve),
              },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? {
                id: "unsettle" as const,
                label: resolve(msg({ context: "verb, un-settle the thread" })`Un-settle`),
              }
            : {
                id: "settle" as const,
                label: resolve(msg({ context: "verb, settle the thread" })`Settle`),
              },
        ]
      : []),
    ...(state.hasCompletedRun && !state.isRunning
      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")) }]
      : []),
  ];
  const organize: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.grouped !== undefined
      ? [
          {
            id: "group" as const,
            label: state.grouped ? resolve(msg("Move to group…")) : resolve(msg("Add to group…")),
          },
          ...(state.grouped
            ? [{ id: "ungroup" as const, label: resolve(msg("Remove from group")) }]
            : []),
        ]
      : []),
    ...(state.supportsTopology === true &&
    state.parentCandidates &&
    state.parentCandidates.length > 0
      ? [
          {
            id: "set-parent" as const,
            label: state.hasHierarchyParent
              ? resolve(msg("Change parent thread"))
              : resolve(msg("Set parent thread")),
            children: state.parentCandidates.slice(0, 12).map((candidate) => ({
              id: `set-parent:${candidate.id}` as const,
              label: candidate.title,
            })),
          },
        ]
      : []),
    ...(state.supportsTopology === true && state.hasHierarchyParent === true
      ? [{ id: "clear-parent" as const, label: resolve(msg("Clear parent thread")) }]
      : []),
    ...(state.canHandheldCompact
      ? [
          {
            id: "handheld-compact" as const,
            label: state.handheldCompactionActive
              ? resolve(msg("Review pre-compaction…"))
              : resolve(msg("Pre-compact & reseed…")),
            icon: "list-checks",
          },
        ]
      : []),
    ...(state.canMoveWorkspace
      ? [
          {
            id: "move-workspace" as const,
            label: resolve(msg("Move to project…")),
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: resolve(msg("Turn into project")),
            disabled: state.isRunning,
          },
        ]
      : []),
  ];
  const handOff: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = state.canContinueElsewhere
    ? [
        {
          id: "continue-elsewhere" as const,
          label: resolve(msg("Continue on another machine…")),
          // A move waits for nothing: the server refuses one while a turn runs.
          disabled: state.isRunning,
        },
      ]
    : [];
  const groupedItems = joinMenuGroups([
    status,
    [
      priorityMenu(state, resolve),
      {
        id: "rename",
        label: resolve(msg("Rename…")),
        disabled: state.canRename === false,
      },
      ...(state.supports.titleRegeneration
        ? [
            {
              id: "regenerate-title" as const,
              label: state.isRegeneratingTitle
                ? resolve(msg("Regenerating…"))
                : resolve(msg("Regenerate title")),
              disabled: state.isRegeneratingTitle,
            },
          ]
        : []),
      ...submenuOrSingle(
        {
          id: "organize",
          label: resolve(msg({ context: "submenu, organize the thread" })`Organize`),
        },
        organize,
      ),
    ],
    [
      ...(state.canPopout
        ? [
            {
              id: "popout" as const,
              label: state.isPoppedOut
                ? resolve(msg("Return to main window"))
                : resolve(msg("Pop out into window")),
            },
          ]
        : []),
      { id: "reveal-in-graph" as const, label: resolve(msg("Reveal in graph")) },
      ...submenuOrSingle(
        {
          id: "hand-off",
          label: resolve(msg({ context: "submenu, move or share the thread" })`Hand off`),
        },
        handOff,
      ),
      { id: "copy-thread", label: resolve(msg("Copy link")) },
      {
        id: "copy",
        label: resolve(msg({ context: "submenu of other things to copy" })`Copy other`),
        children: copyChildren(state.branch, resolve).map(({ icon: _icon, ...child }) => child),
      },
    ],
    [
      {
        id: "archive",
        label: resolve(msg({ context: "verb, archive the thread" })`Archive`),
        disabled: state.isRunning,
      },
      {
        id: "delete",
        label: state.confirmsDelete
          ? resolve(msg({ context: "verb, delete the thread" })`Delete…`)
          : resolve(msg({ context: "verb, delete the thread" })`Delete`),
        destructive: true,
      },
    ],
  ]);
  const items = withShortcutDetails(groupedItems, state.shortcutLabel);
  return state.canOperate ? items : lockForReadOnly(items, state.canTriage === true);
}

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const menuItems: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    // The way back leads a popped-out thread's menu.
    ...(state.canPopout && state.isPoppedOut
      ? [
          {
            id: "popout" as const,
            label: resolve(msg("Return to main window")),
            icon: "square-arrow-down-left",
          },
        ]
      : []),
    ...(state.canFind
      ? [{ id: "find" as const, label: resolve(msg("Find in thread")), icon: "text-search" }]
      : []),
    ...(state.canPopout && !state.isPoppedOut
      ? [
          {
            id: "popout" as const,
            label: resolve(msg("Pop out into window")),
            icon: "square-arrow-out-up-right",
          },
        ]
      : []),
    ...(state.hasHierarchyChildren
      ? [{ id: "broadcast" as const, label: resolve(msg("Broadcast to active children")) }]
      : []),
    {
      id: "reveal-in-graph" as const,
      label: resolve(msg("Reveal in graph")),
      icon: "network",
    },
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: resolve(msg`New thread on ${{ branch: state.branch }}`),
            icon: "message-square-plus",
          },
        ]
      : []),
    priorityMenu(state, resolve),
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: resolve(msg("Unpin thread")), icon: "pin-off" }
            : { id: "pin" as const, label: resolve(msg("Pin thread")), icon: "pin" },
        ]
      : []),
    ...(state.grouped === true
      ? [
          state.isGroupPinned === true
            ? {
                id: "unpin-in-group" as const,
                label:
                  state.isInSubgroup === true
                    ? resolve(msg("Unpin from sub-group"))
                    : resolve(msg("Unpin from group")),
                icon: "pin-off",
              }
            : {
                id: "pin-in-group" as const,
                label:
                  state.isInSubgroup === true
                    ? resolve(msg("Pin to top of sub-group"))
                    : resolve(msg("Pin to top of group")),
                icon: "pin",
              },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? {
                id: "unsettle" as const,
                label: resolve(msg("Un-settle thread")),
                icon: "circle-check",
              }
            : { id: "settle" as const, label: resolve(msg("Settle thread")), icon: "circle-check" },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: resolve(msg("Wake thread")), icon: "clock" }
            : {
                id: "snooze" as const,
                label: resolve(msg({ context: "verb, snooze the thread" })`Snooze`),
                icon: "clock",
                disabled: !state.canSnoozeNow,
                children: snoozeChildren(state.snoozePresets, resolve),
              },
        ]
      : []),
    ...(state.grouped !== undefined
      ? buildGroupMenuItems({ grouped: state.grouped, groups: state.groups ?? [] }, resolve)
      : []),
    ...(state.supportsTopology === true &&
    state.parentCandidates &&
    state.parentCandidates.length > 0
      ? [
          {
            id: "set-parent" as const,
            label: state.hasHierarchyParent
              ? resolve(msg("Change parent thread"))
              : resolve(msg("Set parent thread")),
            icon: "git-branch",
            children: state.parentCandidates.slice(0, 12).map((candidate) => ({
              id: `set-parent:${candidate.id}` as const,
              label: candidate.title,
            })),
          },
        ]
      : []),
    ...(state.supportsTopology === true && state.hasHierarchyParent === true
      ? [
          {
            id: "clear-parent" as const,
            label: resolve(msg("Clear parent thread")),
            icon: "ungroup",
          },
        ]
      : []),
    {
      id: "rename",
      label: resolve(msg("Rename thread")),
      icon: "pencil",
      disabled: state.canRename === false,
      separatorBefore: true,
    },
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: state.isRegeneratingTitle
              ? resolve(msg("Regenerating…"))
              : resolve(msg("Regenerate title")),
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    ...(state.hasCompletedRun && !state.isRunning
      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")), icon: "mail-open" }]
      : []),
    ...(state.canHandheldCompact
      ? [
          {
            id: "handheld-compact" as const,
            label: state.handheldCompactionActive
              ? resolve(msg("Review pre-compaction…"))
              : resolve(msg("Pre-compact & reseed…")),
            icon: "list-checks",
          },
        ]
      : []),
    ...(state.canMoveWorkspace
      ? [
          {
            id: "move-workspace" as const,
            label: resolve(msg("Move to project…")),
            icon: "folder",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere" as const,
            label: resolve(msg("Continue on another machine…")),
            icon: "monitor-up",
            // A move waits for nothing: the server refuses one while a turn runs.
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: resolve(msg("Turn into project")),
            icon: "folder-plus",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.templates && state.templates.length > 0
      ? [
          {
            id: "template" as const,
            label: resolve(msg("Change the role")),
            icon: "layers",
            disabled: state.isRunning,
            children: state.templates.map((template) => ({
              id: `template:${template.id}` as const,
              label: template.name,
              ...(template.detail ? { detail: template.detail } : {}),
              checked: template.id === state.activeTemplateId,
            })),
          },
        ]
      : []),
    ...(state.supports.settlePolicy ? [settlePolicyMenuItem(state, resolve)] : []),
    ...(state.directDelivery
      ? [
          {
            id: "direct-delivery" as const,
            label: resolve(DIRECT_DELIVERY_COPY.label),
            checked: state.directDelivery.on,
            ...(state.directDelivery.takesNextTurnOnly
              ? { detail: resolve(DIRECT_DELIVERY_COPY.nextTurnOnly) }
              : {}),
          },
        ]
      : []),
    {
      id: "copy-thread",
      label: resolve(msg("Copy link")),
      icon: "message-square",
      separatorBefore: true,
    },
    {
      id: "copy",
      label: resolve(msg({ context: "submenu of other things to copy" })`Copy other`),
      icon: "copy",
      children: copyChildren(state.branch, resolve),
    },
    { id: "project-settings", label: resolve(msg("Project settings")), icon: "settings" },
    {
      id: "archive",
      label: resolve(msg("Archive thread")),
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: true,
    },
    {
      id: "delete",
      label: resolve(msg({ context: "verb, delete the thread" })`Delete`),
      destructive: true,
      icon: "trash",
    },
  ];
  const items = withShortcutDetails(menuItems, state.shortcutLabel);
  return state.canOperate ? items : lockForReadOnly(items, state.canTriage === true);
}

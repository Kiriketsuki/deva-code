import { openHierarchyDialog } from "../components/HierarchyBroadcastDialog";
import { priorityFromAction } from "@deva/client-runtime/state/priority-quota";
import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "../components/ThreadGroupDialog";
import { readableErrorReason, thrownErrorMessage } from "@deva/client-runtime/errors";
import { scopeProjectRef, scopedThreadKey } from "@deva/client-runtime/environment";
import { requestCustomSnooze } from "../components/customSnoozeDialogStore";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import { canSnooze, effectiveSnoozed } from "@deva/client-runtime/state/thread-settled";
import {
  resolveParentThreadId,
  AuthOrchestrationOperateScope,
  roleDefaultSettlePolicy,
  ThreadId,
  validateThreadHierarchyParent,
  type ScopedThreadRef,
  type ContextMenuSource,
} from "@deva/contracts";
import {
  estimateTemplateStartupBudget,
  listEnvironmentTemplates,
  resolveEffectiveEnvironmentTemplate,
} from "@deva/shared/environmentTemplates";
import {
  constitutionRoleLabel,
  groupTemplateTiles,
} from "@deva/client-runtime/state/constitution-role";
import { chooseRole } from "@deva/client-runtime/state/role-choice";
import { filterVisibleThreadListThreads } from "@deva/client-runtime/state/thread-list";
import { useRouter } from "@tanstack/react-router";
import { type M, useMessages, msg } from "gt-react";

import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
  type ThreadActionMenuId,
  type ThreadActionMenuState,
} from "../components/threadActionMenu.logic";
import { titleRegenerationToast } from "../components/threadTitleRegenerationToast";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { roleChoiceContext } from "../components/chat/roleChoice";
import { popOutThread } from "../threadPopoutActions";
import {
  closeThreadPopout,
  isThreadPoppedOut,
  revealThreadPopout,
  threadPopoutsSupported,
} from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { threadChipCopyTarget } from "@deva/client-runtime/thread-reference";
import { threadCanStartHandoff } from "@deva/client-runtime/state/peerLinks";
import { openHandheldCompactionSheet } from "../components/chat/ChatOverlayHosts";
import { providerSupportsHandheldCompaction } from "../components/chat/handheldCompaction.logic";
import { openThreadWorkspaceDialog, readCanMoveThreadWorkspace } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  handheldCompactionEnvironment,
  readCanRunHandheldCompaction,
  readHandheldCompactionSession,
} from "../state/handheldCompaction";
import { useAtomCommand } from "../state/use-atom-command";
import { environmentServerConfigsAtom } from "../state/server";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  createPendingThreadConstitutionOpen,
  pendingThreadConstitutionOpenAtom,
} from "../state/threadConstitution";
import { threadEnvironment } from "../state/threads";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope } from "../state/session";
import {
  readEnvironmentProviders,
  readEnvironmentServerConfigLoaded,
  readEnvironmentSettings,
  readEnvironmentSupportsSettlePolicy,
  readProjects,
  readEnvironmentSupportsThreadTopology,
  readThreadProjection,
  readThreadShell,
  readThreadShells,
} from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import {
  countKnownProviderSkills,
  formatCompactTemplateBudget,
} from "../components/settings/templatesSettings.logic";
import { readLocalApi } from "../localApi";
import { settleAndAdvance, snoozeAndAdvance } from "../settleAndAdvance";
import { configuredHostedAppUrl } from "../hostedPairing";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@deva/client-runtime/state/project-grouping";
import { buildPhysicalToLogicalProjectKeyMap } from "../sidebarProjectGrouping";
import {
  deriveThreadQueueWorkflowState,
  DIRECT_DELIVERY_COPY,
} from "@deva/client-runtime/state/thread-workflows";
import { threadRuntimeCanArchive } from "@deva/client-runtime/state/models";
import { useCopyToClipboard } from "./useCopyToClipboard";
import { useNewThreadHandler } from "./useHandleNewThread";
import { useClientSettings } from "./useSettings";
import { canTurnThreadIntoProject, useThreadActions } from "./useThreadActions";

function failureToast(title: string, error: unknown, m: M) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

export function useThreadActionMenu(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly projectCwd: string | null;
  /** Omitted where no inline title editor is rendered; the rename item is then disabled. */
  readonly onStartRename?: (() => void) | undefined;
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
  /** The page holds the full thread, so the menu can read its settings without a load. */
  readonly isOpenThread?: boolean;
  /** Only where the menu belongs to the open thread, which is what the shortcuts act on. */
  readonly shortcutLabel?: ThreadActionMenuState["shortcutLabel"];
}) {
  const m = useMessages();
  const { threadRef, projectCwd, onStartRename, onFind, shortcutLabel, isOpenThread } = input;
  const router = useRouter();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    archiveThread,
    deleteThread,
    markThreadUnread,
    turnThreadIntoProject,
  } = useThreadActions();
  const setThreadGroups = useSetThreadGroups();
  const setThreadGroupPinned = useOrchestrationCommand(threadEnvironment.setGroupPinned, {
    reportFailure: false,
  });
  const setThreadHierarchy = useOrchestrationCommand(threadEnvironment.setHierarchy, {
    reportFailure: false,
  });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const startHandheldCompaction = useAtomCommand(handheldCompactionEnvironment.start, {
    reportFailure: false,
  });
  const handleNewThread = useNewThreadHandler();
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => failureToast(m(msg("Failed to copy path")), error, m),
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => failureToast(m(msg("Failed to copy branch")), error, m),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => failureToast(m(msg("Failed to copy thread ID")), error, m),
  });

  /** The thread's menu as of now, and a runner for its actions. Null until the thread loads. */
  const readMenu = (shortcutLabel?: ThreadActionMenuState["shortcutLabel"]) => {
    if (threadRef === null) return null;
    const thread = readThreadShell(threadRef);
    if (!thread) return null;
    const now = new Date();
    const configLoaded = readEnvironmentServerConfigLoaded(threadRef.environmentId);
    const supports = {
      settlement: configLoaded,
      settlePolicy: readEnvironmentSupportsSettlePolicy(threadRef.environmentId),
      snooze: configLoaded,
      pinning: configLoaded,
      titleRegeneration: configLoaded,
    };
    const isRegeneratingTitle = thread.titleRegeneration != null;
    const snoozePresets = resolveSnoozePresets(now, timestampFormat, threadRef.environmentId, m);
    const groups = joinableGroups([thread]);
    const serverSettings = readEnvironmentSettings(threadRef.environmentId);
    const availableTemplates = serverSettings
      ? groupTemplateTiles(listEnvironmentTemplates(serverSettings)).flatMap(
          (group) => group.templates,
        )
      : [];
    const configuredMcpServerNames = serverSettings ? Object.keys(serverSettings.mcpServers) : [];
    const knownSkillCount = countKnownProviderSkills(
      readEnvironmentProviders(threadRef.environmentId),
    );
    const activeTemplate =
      serverSettings &&
      resolveEffectiveEnvironmentTemplate(serverSettings, thread.projectId, thread.toolOverrides);
    // No role has a check mark when the role and the tools of the thread do not fit.
    const activeTemplateId =
      activeTemplate &&
      (constitutionRoleLabel(activeTemplate, thread.constitutionSummary, serverSettings, m).matches
        ? activeTemplate.id
        : "");
    const templateItems = availableTemplates.map((template) => ({
      id: template.id,
      name: template.name,
      detail: formatCompactTemplateBudget(
        estimateTemplateStartupBudget({
          template,
          configuredMcpServerNames,
          knownSkillCount,
        }),
        m,
      ),
    }));
    const supportsTopology = readEnvironmentSupportsThreadTopology(threadRef.environmentId);
    const parentCandidates = supportsTopology
      ? (() => {
          const envThreads = filterVisibleThreadListThreads(readThreadShells()).filter(
            (candidate) =>
              candidate.environmentId === thread.environmentId && candidate.archivedAt === null,
          );
          const parentsMap = new Map(
            envThreads.map((candidate) => [
              candidate.id,
              candidate.hierarchyParentThreadId ?? null,
            ]),
          );
          return envThreads
            .filter(
              (candidate) =>
                candidate.id !== thread.id &&
                candidate.id !== thread.hierarchyParentThreadId &&
                validateThreadHierarchyParent({
                  threadId: thread.id,
                  parentThreadId: candidate.id,
                  parents: parentsMap,
                }).ok,
            )
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, 12)
            .map((candidate) => ({ id: candidate.id, title: candidate.title }));
        })()
      : [];
    // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
    const wasPoppedOut = isThreadPoppedOut(threadRef);
    const serverConfig = appAtomRegistry
      .get(environmentServerConfigsAtom)
      .get(threadRef.environmentId);
    const openProjection =
      isOpenThread === true && serverConfig?.environment.capabilities.queueDelivery === true
        ? readThreadProjection(threadRef)
        : null;
    const freshContextSupported = serverConfig?.environment.capabilities.freshContext === true;
    const threadDriverKind = serverConfig?.providers.find(
      (provider) => provider.instanceId === thread.modelSelection.instanceId,
    )?.driver;
    const canHandheldCompact =
      readCanRunHandheldCompaction(threadRef.environmentId) &&
      providerSupportsHandheldCompaction({
        freshContextSupported,
        driverKind: threadDriverKind,
      });
    const items = buildThreadActionMenuItems(
      {
        canOperate: readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope),
        priority: thread.priority,
        canTriage: threadTriagePermitted(threadRef.environmentId),
        canFind: onFind !== undefined,
        // With Labs off, an open window still offers its way back.
        canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
        isPoppedOut: wasPoppedOut,
        canRename: onStartRename !== undefined,
        ...(groups ? { grouped: !!thread.group, groups } : {}),
        ...(templateItems.length > 0 && activeTemplateId != null
          ? { templates: templateItems, activeTemplateId }
          : {}),
        isGroupPinned: thread.groupPinnedAt != null,
        isInSubgroup: thread.group?.parentGroupId != null,
        supportsTopology,
        hasHierarchyChildren: readThreadShells().some(
          (candidate) =>
            candidate.environmentId === thread.environmentId &&
            resolveParentThreadId(candidate) === thread.id,
        ),
        hasHierarchyParent: thread.hierarchyParentThreadId != null,
        parentCandidates,
        branch: thread.branch ?? null,
        isPinned: thread.pinnedAt != null,
        isSettled: supports.settlement && thread.settledOverride === "settled",
        settlePolicy:
          thread.settlePolicy ?? (thread.autoSettleDisabledAt == null ? "inherit" : "explicit"),
        roleSettlePolicy: roleDefaultSettlePolicy(thread.hierarchyRole),
        ...(openProjection
          ? {
              directDelivery: {
                on: openProjection.thread.directDelivery !== false,
                takesNextTurnOnly: deriveThreadQueueWorkflowState(openProjection, m)
                  .takesNextTurnOnly,
              },
            }
          : {}),
        isSnoozed: supports.snooze && effectiveSnoozed(thread, { now: now.toISOString() }),
        canSnoozeNow: canSnooze(thread, { now: now.toISOString() }),
        isRegeneratingTitle,
        isRunning: !threadRuntimeCanArchive(thread.runtime),
        hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
        supports,
        snoozePresets,
        canHandheldCompact,
        canMoveWorkspace:
          thread.lineage.relationshipToParent !== "subagent" &&
          threadCanStartHandoff(thread.handoff) &&
          readCanMoveThreadWorkspace(threadRef.environmentId),
        canContinueElsewhere:
          threadCanStartHandoff(thread.handoff) && readCanMoveThreads(threadRef.environmentId),
        canTurnIntoProject: canTurnThreadIntoProject(threadRef),
        ...(shortcutLabel ? { shortcutLabel } : {}),
      },
      m,
    );
    const run = async (action: ThreadActionMenuId) => {
      const api = readLocalApi();
      if (!api) return;
      if (
        threadActionRequiresOperate(action) &&
        !(isThreadTriageAction(action)
          ? threadTriagePermitted(threadRef.environmentId)
          : readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope))
      ) {
        failureToast(
          m(msg("Thread action unavailable")),
          new Error(m(msg("This connection cannot change threads."))),
          m,
        );
        return;
      }
      const priority = priorityFromAction(action);
      if (priority !== undefined) {
        const result = await updateThreadMetadata({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, priority },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(m(msg("Could not change priority")), squashAtomCommandFailure(result), m);
        }
        return;
      }
      if (action.startsWith("snooze:")) {
        const preset =
          action === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                action.slice("snooze:".length),
                timestampFormat,
                threadRef.environmentId,
                m,
              );
        if (!preset || snoozeAndAdvance(threadRef, preset)) return;
        const result = await snoozeThread(threadRef, preset.snoozedUntil);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(m(msg("Failed to snooze thread")), squashAtomCommandFailure(result), m);
        }
        return;
      }
      if (action.startsWith("group:")) {
        // Read again: a group can be renamed or removed while the menu is open.
        const group = joinableGroups([thread])?.find((g) => g.id === action.slice("group:".length));
        if (group) void setThreadGroups([{ thread, group }]);
        return;
      }
      if (action.startsWith("template:")) {
        if (!serverSettings) return;
        const id = action.slice("template:".length);
        const template = listEnvironmentTemplates(serverSettings).find((item) => item.id === id);
        if (template === undefined) return;
        const openThread = () => {
          if (revealThreadPopout(threadRef)) return;
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
        };
        const asks = await chooseRole(
          roleChoiceContext({
            registry: appAtomRegistry,
            threadRef,
            settings: serverSettings,
            m,
            openThread,
          }),
          template,
        );
        if (asks) openThread();
        return;
      }
      const reportFailure = async (
        title: string,
        run: () => Promise<AtomCommandResult<unknown, unknown>>,
      ) => {
        const result = await run();
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(title, squashAtomCommandFailure(result), m);
        }
      };
      if (action.startsWith("set-parent:")) {
        const parentThreadId = ThreadId.make(action.slice("set-parent:".length));
        await reportFailure(m(msg("Failed to update parent thread")), () =>
          setThreadHierarchy({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              parentThreadId,
              expectedParentThreadId: thread.hierarchyParentThreadId ?? null,
            },
          }),
        );
        return;
      }
      switch (action) {
        case "broadcast":
          openHierarchyDialog({
            mode: "broadcast",
            environmentId: thread.environmentId,
            root: { kind: "thread", threadId: thread.id },
            title: thread.title,
          });
          return;
        case "clear-parent":
          await reportFailure(m(msg("Failed to clear parent thread")), () =>
            setThreadHierarchy({
              environmentId: threadRef.environmentId,
              input: {
                threadId: threadRef.threadId,
                parentThreadId: null,
                expectedParentThreadId: thread.hierarchyParentThreadId ?? null,
              },
            }),
          );
          return;
        case "group":
          openThreadGroupDialog({ kind: "add", threads: [thread] });
          return;
        case "ungroup":
          void setThreadGroups(ungrouped([thread]));
          return;
        case "find":
          onFind?.(threadRef);
          return;
        case "popout":
          if (!wasPoppedOut) {
            popOutThread(threadRef, m);
            return;
          }
          closeThreadPopout(threadRef);
          // The thread comes into view in the main window. Chosen in the pop-out, its router
          // also brings that window to the front.
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
          return;
        case "reveal-in-graph": {
          const revealScope =
            thread.settledOverride === "settled" ||
            effectiveSnoozed(thread, { now: now.toISOString() })
              ? ("all" as const)
              : undefined;
          void router.navigate({
            to: "/topology",
            search: {
              focus: scopedThreadKey(threadRef),
              ...(revealScope ? { scope: revealScope } : {}),
            },
          });
          return;
        }
        case "project-settings": {
          const projects = readProjects();
          const project = projects.find(
            (candidate) =>
              candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
          );
          if (!project) return;
          const logicalProjectKeyByPhysicalKey = buildPhysicalToLogicalProjectKeyMap({
            projects,
            settings: projectGroupingSettings,
            primaryEnvironmentId,
          });
          const projectKey =
            logicalProjectKeyByPhysicalKey.get(derivePhysicalProjectKey(project)) ??
            deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
          void router.navigate({
            to: "/projects/$projectKey",
            params: { projectKey },
          });
          return;
        }
        case "new-thread-on-branch": {
          const result = await settlePromise(() =>
            handleNewThread(scopeProjectRef(threadRef.environmentId, thread.projectId), {
              branch: thread.branch,
              worktreePath: thread.worktreePath,
              envMode: thread.worktreePath ? "worktree" : "local",
              startFromOrigin: false,
            }),
          );
          if (result._tag === "Failure") {
            failureToast(m(msg("Could not create thread")), squashAtomCommandFailure(result), m);
          }
          return;
        }
        case "settle":
          if (settleAndAdvance(threadRef)) return;
          await reportFailure(m(msg("Failed to settle thread")), () => settleThread(threadRef));
          return;
        case "unsettle":
          await reportFailure(m(msg("Failed to un-settle thread")), () =>
            unsettleThread(threadRef),
          );
          return;
        case "unsnooze":
          await reportFailure(m(msg("Failed to wake thread")), () => unsnoozeThread(threadRef));
          return;
        case "pin":
          await reportFailure(m(msg("Failed to pin thread")), () => pinThread(threadRef));
          return;
        case "unpin": {
          await reportFailure(m(msg("Failed to unpin thread")), () =>
            confirmAndUnpinThread(threadRef),
          );
          return;
        }
        case "pin-in-group":
        case "unpin-in-group": {
          const pinned = action === "pin-in-group";
          await reportFailure(
            pinned
              ? m(msg("Failed to pin thread to group"))
              : m(msg("Failed to unpin thread from group")),
            () =>
              setThreadGroupPinned({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId, pinned },
              }),
          );
          return;
        }
        case "settle-policy": {
          appAtomRegistry.set(
            pendingThreadConstitutionOpenAtom,
            createPendingThreadConstitutionOpen(threadRef, "settle-policy"),
          );
          if (!isOpenThread) {
            void router.navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            });
          }
          return;
        }
        case "direct-delivery": {
          const result = await updateThreadMetadata({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              directDelivery: openProjection?.thread.directDelivery === false,
            },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const reason = readableErrorReason(
              squashAtomCommandFailure(result),
              threadRef.threadId,
              m,
            );
            failureToast(m(DIRECT_DELIVERY_COPY.failure), reason && new Error(reason), m);
          }
          return;
        }
        case "rename":
          onStartRename?.();
          return;
        case "regenerate-title": {
          if (isRegeneratingTitle) return;
          const toast = titleRegenerationToast(
            [
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ],
            m,
          );
          if (toast) toastManager.add(toast);
          return;
        }
        case "mark-unread":
          markThreadUnread(threadRef);
          return;
        case "handheld-compact": {
          const existingSession = readHandheldCompactionSession(
            threadRef.environmentId,
            threadRef.threadId,
          );
          if (existingSession !== null) {
            openHandheldCompactionSheet(scopedThreadKey(threadRef));
            return;
          }
          const result = await startHandheldCompaction({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, triggerReason: "manual" },
          });
          if (result._tag === "Success") {
            openHandheldCompactionSheet(scopedThreadKey(threadRef));
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast(
              m(msg("Could not start pre-compaction")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "move-workspace":
          openThreadWorkspaceDialog(threadRef, "project");
          return;
        case "continue-elsewhere":
          openThreadHandoffDialog(threadRef);
          return;
        case "turn-into-project": {
          const result = await turnThreadIntoProject(threadRef);
          if (result._tag === "Success") {
            toastManager.add({
              type: "success",
              title: m(msg("Project created")),
              description: thread.title,
            });
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast(
              m(msg("Could not turn thread into a project")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "copy-path": {
          const workspacePath = thread.worktreePath ?? projectCwd;
          if (!workspacePath) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(msg("Path unavailable")),
                description: m(msg("This thread does not have a workspace path to copy.")),
              }),
            );
            return;
          }
          copyPathToClipboard(workspacePath, { path: workspacePath });
          return;
        }
        case "copy-branch":
          if (thread.branch) {
            copyBranchToClipboard(thread.branch, { branch: thread.branch });
          }
          return;
        case "copy-thread":
          void copyThreadReference(
            threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
          );
          return;
        case "copy-thread-id":
          copyThreadIdToClipboard(thread.id, { threadId: thread.id });
          return;
        case "archive": {
          if (confirmThreadArchive) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(m(msg`Archive thread "${{ title: thread.title }}"?`)),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          let didArchive = false;
          const result = await archiveThread(threadRef, {
            onArchived: () => {
              didArchive = true;
            },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            failureToast(
              didArchive
                ? m(msg("Thread archived, but navigation failed"))
                : m(msg("Failed to archive thread")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "delete": {
          if (confirmThreadDelete) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                [
                  m(msg`Delete thread "${{ title: thread.title }}"?`),
                  m(msg("This permanently clears conversation history for this thread.")),
                ].join("\n"),
                { variant: "destructive" },
              ),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          const deleted = await deleteThread(threadRef);
          if (
            deleted._tag === "Failure" &&
            !isAtomCommandInterrupted(deleted) &&
            // A missing thread means cleanup failed after deletion; deleteThread already toasted that failure.
            readThreadShell(threadRef) !== null
          ) {
            failureToast(m(msg("Failed to delete thread")), squashAtomCommandFailure(deleted), m);
          }
          return;
        }
        default:
          return;
      }
    };
    return { items, run };
  };

  const openMenu = (position: { x: number; y: number }, source?: ContextMenuSource) => {
    void (async () => {
      const api = readLocalApi();
      if (!api || threadRef === null) return;
      const menu = readMenu(shortcutLabel);
      if (!menu) {
        failureToast(
          m(msg("Thread actions unavailable")),
          new Error(m(msg("This thread has not loaded yet."))),
          m,
        );
        return;
      }
      const clicked = await settlePromise(() => api.contextMenu.show(menu.items, position, source));
      if (clicked._tag === "Failure" || clicked.value === null) return;
      await menu.run(clicked.value);
    })();
  };

  const closeMenu = () => {
    void readLocalApi()?.contextMenu.close();
  };

  return { openMenu, closeMenu, readMenu };
}

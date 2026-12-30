import { composerRoleLabel, draftTemplateId } from "@deva/client-runtime/state/constitution-role";
import { useComposerDraftSettings } from "../../state/use-composer-drafts";
import { ThreadHeaderActions } from "./ThreadHeaderActions";
import type { ThreadConstitutionRouteParams } from "./thread-settings-routes";
import {
  answererAction,
  resolveThreadConstitutionSummary,
} from "@deva/client-runtime/state/thread-constitution";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useNavigation } from "@react-navigation/native";
import { environmentThreadShells } from "../../state/threads";
import { hierarchyEnvironment } from "../../state/hierarchy";
import { InheritedPolicyPill } from "./HierarchySheets";
import { ThreadWaitsPill } from "../queues/ThreadWaitsPill";
import { priorityChoices, priorityLabel } from "@deva/client-runtime/state/priority-quota";
import { useChangePriority } from "./PriorityQuota";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@deva/client-runtime/state/thread-list";
import {
  resolveParentThreadId,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
} from "@deva/contracts";
import { resolveEffectiveEnvironmentTemplate } from "@deva/shared/environmentTemplates";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly constitution: ThreadConstitutionRouteParams | null;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const canReadConstitution = useAtomValue(
    threadConstitutionEnvironment.get.permissionAtom(environmentId),
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig && !props.constitution?.queued ? props.thread : undefined;
  const { canChange, changePriority } = useChangePriority(environmentId);
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  const navigation = useNavigation();
  const canSend = useAtomValue(hierarchyEnvironment.send.permissionAtom(environmentId));
  const hasChildren = useAtomValue(
    environmentThreadShells.threadShellsAtom,
    (threads) =>
      thread !== undefined &&
      threads.some(
        (candidate) =>
          candidate.environmentId === environmentId &&
          resolveParentThreadId(candidate) === thread.id,
      ),
  );
  if (thread && hasChildren && canSend)
    titleMenu.push({
      id: "broadcast",
      title: gt`Broadcast to active children`,
      onPress: () =>
        navigation.navigate("HierarchyBroadcast", {
          environmentId,
          root: { kind: "thread", threadId: thread.id },
          title: thread.title,
        }),
    });
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (canChange)
      titleMenu.push({
        id: "priority",
        title: gt`Set priority`,
        icon: "flag",
        items: priorityChoices.map((priority) => ({
          id: "priority:" + (priority ?? "clear"),
          title: m(priorityLabel(priority)),
          onPress: () => void changePriority(thread.id, priority),
        })),
      });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
  }
  const threadId = props.thread?.id;
  if (threadId && !props.constitution?.queued)
    titleMenu.push({
      id: "standing-authority",
      title: gt`Decision authority`,
      icon: "checkmark.shield",
      disabled: !canReadConstitution,
      onPress: () =>
        navigation.navigate("ThreadConstitution", {
          environmentId,
          threadId,
          focusSection: "decision-authority",
        }),
    });
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [];
  const openThread = useOpenLinkedThread();
  const runAnswerer = useAtomCommand(threadConstitutionEnvironment.answerer, {
    reportFailure: false,
  });
  const action = answererAction(thread?.constitutionSummary);
  if (action && thread && canOperate) {
    actions.push({
      accessibilityLabel: action === "ask" ? gt`Ask` : gt`Hand off to Owner`,
      icon: action === "ask" ? "questionmark.circle.fill" : "arrow.up.circle",
      onPress: async () => {
        if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
        const result = await runAnswerer({ environmentId, input: { threadId: thread.id, action } });
        if (AsyncResult.isSuccess(result)) {
          if (action === "ask") openThread({ environmentId, threadId: result.value.threadId });
          else Dialog.alert(gt`Sent to Owner`);
        } else if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Answerer action failed`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  if (props.hasThreadCwd) {
    actions.push({
      accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
      icon: "folder",
      selected: filesVisible,
      disabled: !props.gitControls.canOpenFiles,
      separateBackground: false,
      onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
    });
  }
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const threadMenu =
    gitMenu && props.activityMenu
      ? { ...gitMenu, items: [...props.activityMenu.items, ...gitMenu.items] }
      : (gitMenu ?? props.activityMenu);
  const menus = [threadMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu != null);

  const bar = (
    <>
      <AppBar
        title={props.title}
        titleMenu={{ items: titleMenu, paneWidth: panes.contentPaneWidth }}
        subtitle={props.subtitle}
        subtitleAccent={props.subtitleAccent}
        onBackToList={goBack}
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt`Return to chat`,
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        hideBottomBorder
      />
      {props.constitution ? (
        <ThreadRoleActions
          constitution={props.constitution}
          thread={props.thread}
          actions={actions}
          menus={menus}
        />
      ) : (
        <ThreadHeaderActions
          target={null}
          actions={actions}
          menus={menus}
          width={panes.contentPaneWidth}
        />
      )}
      {props.thread && !props.constitution?.queued && (
        <View className="flex-row flex-wrap items-center">
          <InheritedPolicyPill environmentId={environmentId} threadId={props.thread.id} />
          <View className="px-4">
            <ThreadWaitsPill environmentId={environmentId} threadId={props.thread.id} />
          </View>
        </View>
      )}
    </>
  );
  if (!thread || !customFor || customFor !== snoozeKey) return bar;
  return (
    <>
      {bar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
  );
}

export function ThreadRoleActions(props: {
  readonly constitution: ThreadConstitutionRouteParams;
  readonly thread?: EnvironmentThreadShell | undefined;
  readonly actions?: readonly AppBarAction[];
  readonly menus?: readonly AppBarMenu[];
}) {
  const m = useMessages();
  const { panes } = useWorkspacePaneState();
  const { draftKey, queued, projectId } = props.constitution;
  const local = useComposerDraftSettings(draftKey ?? null);
  const settings = useAtomValue(
    serverEnvironment.settingsValueAtom(props.constitution.environmentId),
  );
  const cached = useAtomValue(threadConstitutionEnvironment.cachedAtom(props.constitution));
  const denied = useEnvironmentScopeDenied(
    props.constitution.environmentId,
    AuthOrchestrationReadScope,
  );
  const templateId = draftKey ? draftTemplateId(local.templateId, settings) : null;
  const template = resolveEffectiveEnvironmentTemplate(
    settings ?? DEFAULT_SERVER_SETTINGS,
    props.thread?.projectId ?? projectId ?? null,
    queued
      ? queued.toolOverrides
      : draftKey
        ? templateId
          ? { templateId }
          : undefined
        : props.thread?.source.toolOverrides,
  );
  const role = composerRoleLabel(
    template,
    draftKey
      ? local.constitution
      : queued
        ? queued.constitution
        : resolveThreadConstitutionSummary(cached, props.thread?.constitutionSummary),
    !!draftKey || !!queued,
    settings,
    m,
  );

  // An offline thread can still open the sheet and retry. Respect an explicit denial.
  const canOpen = draftKey || queued || !denied;
  return (
    <ThreadHeaderActions
      target={canOpen ? props.constitution : null}
      role={canOpen ? role : null}
      actions={props.actions ?? []}
      menus={props.menus ?? []}
      width={panes.contentPaneWidth}
    />
  );
}

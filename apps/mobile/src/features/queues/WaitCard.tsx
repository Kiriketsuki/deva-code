import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isSafeExternalUrl,
  WAIT_KIND_LABELS,
  WAIT_STATUS_LABELS,
  type ScopedCoordinatorWaitItem,
} from "@deva/client-runtime/state/coordinator-queue-items";
import type { ScopedThreadRef } from "@deva/contracts";
import { agentPlainText } from "@deva/shared/agentMarkdown";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { PillAction } from "../../components/ui/PillAction";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import type { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { readThreadShell } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { AgentText } from "../threads/AgentText";
import { QueueBadge, QueueCard, QueueSteerStatus, type OpenQueueThread } from "./QueueCard";
import { useQueueCommand } from "./useQueueCommand";

/** A list, a heading or another block needs its own line after the word before it. */
const asBlock = (text: string) =>
  /^\s*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})\s|>|\||`{3}|~{3})/.test(text) ? `\n\n${text}` : text;

export function WaitCard(props: {
  readonly offline: boolean;
  readonly entry: ScopedCoordinatorWaitItem;
  /** Null where every item is in one thread. The target thread can still open. */
  readonly onOpenThread: OpenQueueThread | null;
  readonly onOpenTarget: OpenQueueThread;
  /** From the screen, because the hook subscribes to every project. */
  readonly openPullRequest: ReturnType<typeof useNavigateToPullRequest>;
  readonly onUndelivered: () => void;
}) {
  const { environmentId, item } = props.entry;
  const gt = useGT();
  const m = useMessages();
  const canResolve = useAtomValue(queues.resolveWait.permissionAtom(environmentId));
  const resolveWait = useAtomCommand(queues.resolveWait, { reportFailure: false });
  const { pending, sign, run, allowRetry, retry } = useQueueCommand({
    environmentId,
    threadId: item.threadId,
    target: { targetKind: "wait", id: item.id },
    name: agentPlainText(item.label),
    onUndelivered: props.onUndelivered,
  });
  const owner: ScopedThreadRef = scopeThreadRef(environmentId, item.threadId);
  const source = { ...owner, projectId: item.projectId };
  const { targetThreadId } = item;
  const targetUrl =
    item.targetUrl !== null && isSafeExternalUrl(item.targetUrl) ? item.targetUrl : null;

  const resolve = () =>
    void run(
      () =>
        resolveWait({
          environmentId,
          input: { id: item.id, status: "resolved", wakeOwner: item.wakeOnResolve },
        }),
      {
        done: gt`Wait marked as resolved`,
        failed: gt`Unable to resolve wait`,
        delivery: ({ wait }) => wait.wakeStatus,
        conflict: {
          message: gt`Already updated`,
          description: gt`This wait was already resolved elsewhere.`,
        },
      },
    );
  const openUrl = (url: string) => {
    if (item.kind !== "pr") {
      void tryOpenExternalUrl(url);
      return;
    }
    const projectId = item.projectId ?? readThreadShell(owner)?.projectId;
    void props.openPullRequest(
      url,
      projectId ? { environmentId: String(environmentId), projectId: String(projectId) } : null,
    );
  };

  return (
    <QueueCard
      offline={props.offline}
      thread={owner}
      onOpenThread={props.onOpenThread}
      title={item.label}
      badges={
        <>
          <QueueBadge
            label={m(WAIT_STATUS_LABELS[item.status])}
            tone={item.status === "resolved" ? "success" : "muted"}
          />
          <QueueBadge label={m(WAIT_KIND_LABELS[item.kind])} />
        </>
      }
    >
      {item.summary ? <AgentText look="summary" value={item.summary} thread={source} /> : null}
      {item.resolutionSummary ? (
        <AgentText
          look="summary"
          value={gt`Resolution: ${{ resolution: asBlock(item.resolutionSummary) }}`}
          thread={source}
        />
      ) : null}
      {targetThreadId !== null || targetUrl !== null || item.status === "open" ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {targetThreadId !== null ? (
            <PillAction
              icon="arrow.up.right"
              label={gt`Open target thread`}
              onPress={() => props.onOpenTarget(scopeThreadRef(environmentId, targetThreadId))}
            />
          ) : null}
          {targetUrl !== null ? (
            <PillAction
              icon={item.kind === "pr" ? PullRequestGlyph.pullRequest : "link"}
              label={item.kind === "pr" ? gt`Open pull request` : gt`Open link`}
              onPress={() => openUrl(targetUrl)}
            />
          ) : null}
          {item.status === "open" ? (
            <PillAction
              icon="checkmark"
              label={gt({ context: "verb, marks a wait as resolved" })`Resolve`}
              disabled={props.offline || !canResolve || pending}
              onPress={resolve}
            />
          ) : null}
        </View>
      ) : null}
      <QueueSteerStatus
        status={item.wakeStatus}
        error={item.wakeError}
        allowRetry={allowRetry}
        pending={pending || props.offline}
        sign={sign}
        onRetry={() => void retry()}
      />
    </QueueCard>
  );
}

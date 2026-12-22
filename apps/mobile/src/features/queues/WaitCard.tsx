import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isSafeExternalUrl,
  WAIT_KIND_LABELS,
  WAIT_STATUS_LABELS,
  type ScopedCoordinatorWaitItem,
} from "@deva/client-runtime/state/coordinator-queue-items";
import type { ScopedThreadRef } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { PillAction } from "../../components/ui/PillAction";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { readThreadShell } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { QueueBadge, QueueCard, QueueSteerStatus, type OpenQueueThread } from "./QueueCard";
import { useQueueCommand, useQueueSteerRetry } from "./useQueueCommand";

export function WaitCard(props: {
  readonly entry: ScopedCoordinatorWaitItem;
  /** Null where every item is in one thread. The target thread can still open. */
  readonly onOpenThread: OpenQueueThread | null;
  readonly onOpenTarget: OpenQueueThread;
}) {
  const { environmentId, item } = props.entry;
  const gt = useGT();
  const m = useMessages();
  const openPullRequest = useNavigateToPullRequest({ replace: true });
  const canResolve = useAtomValue(queues.resolveWait.permissionAtom(environmentId));
  const resolveWait = useAtomCommand(queues.resolveWait, { reportFailure: false });
  const { pending, run } = useQueueCommand();
  const { canRetry, retry } = useQueueSteerRetry(environmentId);
  const owner: ScopedThreadRef = scopeThreadRef(environmentId, item.threadId);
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
    void openPullRequest(
      url,
      projectId ? { environmentId: String(environmentId), projectId: String(projectId) } : null,
    );
  };

  return (
    <QueueCard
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
      {item.summary ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {item.summary}
        </Text>
      ) : null}
      {item.resolutionSummary ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {gt`Resolution: ${{ resolution: item.resolutionSummary }}`}
        </Text>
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
              disabled={!canResolve || pending}
              onPress={resolve}
            />
          ) : null}
        </View>
      ) : null}
      <QueueSteerStatus
        status={item.wakeStatus}
        error={item.wakeError}
        canRetry={canRetry}
        onRetry={() => void retry({ targetKind: "wait", id: item.id })}
      />
    </QueueCard>
  );
}

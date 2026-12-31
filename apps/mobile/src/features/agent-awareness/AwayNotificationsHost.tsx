import { CardLinks, CardSheetNavigation } from "../queues/CardLinks";
import { awayDigestCount } from "@deva/client-runtime/state/away-notifications";
import { hasConstitutionProposal } from "@deva/client-runtime/state/constitution-proposal";
import {
  hasCompleteMergeApproval,
  mergeApprovalLockKey,
  mergeApprovalOutcomesAtom,
  syncMergeApprovalsWithSnapshot,
  type MergeApprovalNeedsYouItem,
} from "@deva/client-runtime/state/merge-approval-card";
import {
  type CoordinatorQueueSnapshot,
  type EnvironmentId,
  type ThreadId,
  type AwayDigest,
  type AwayDigestGroup,
} from "@deva/contracts";
import { agentPlainText } from "@deva/shared/agentMarkdown";
import { formatDuration } from "@deva/shared/orchestrationTimingCopy";
import { RegistryContext, useAtom, useAtomSubscribe, useAtomValue } from "@effect/atom-react";
import { NavigationContainerRefContext } from "@react-navigation/native";
import * as Schema from "effect/Schema";
import * as Notifications from "expo-notifications";
import { useGT, useMessages, part, plural } from "gt-react-native";
import { lazy, Suspense, createContext, useContext, useEffect, useState } from "react";
import { AppState, Linking, Platform, Pressable, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { away, selectedDigestAtom, pendingDigestsAtom } from "../../state/awayNotifications";
import { appAtomRegistry } from "../../state/atom-registry";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { useStableCallback } from "../../lib/useStableCallback";
import { isFreshResult } from "../../state/queueView";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useAtomCommand } from "../../state/use-atom-command";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { ConstitutionProposalCard } from "../queues/ConstitutionProposalCard";
import {
  formatMergeApprovalFeedback,
  MergeApprovalNeedsYouCard,
  type MergeApprovalActionFeedback,
} from "../queues/MergeApprovalNeedsYouCard";
import { DecisionPictures, QuestionHistory } from "../queues/QuestionHistory";
import { VisualArtifactPreview } from "../queues/VisualArtifactPreview";
import { VisualLoadingContext, makeSheetVisual } from "../queues/visualLoading";
import { AgentText } from "../threads/AgentText";
import { ThreadQuestionsCard, SheetSummary } from "../threads/ThreadQuestionsCard";
import { claimAndroidAwayAlert } from "./androidNotifications";
import { awayCardAtom, AwayCardTarget } from "./awaySheet";
import { alertKey, awayNotificationContent, recentIosRelayKeys } from "./awayAlerts";
import { agentAwarenessNotificationsReady } from "./remoteRegistration";
import { acceptAlert } from "./foregroundNotificationBehavior";
import { encodeThreadDeepLink } from "./notificationPayload";
import { isAgentThreadOnScreen } from "./notificationNavigation";
import { ensureAgentAlertChannel } from "./notificationPermissions";

const BotRequest = lazy(() => import("../bots/BotRequest"));
const isCardTarget = Schema.is(AwayCardTarget);
export function openAwayCard(data: Record<string, unknown>) {
  if (isCardTarget(data)) appAtomRegistry.set(awayCardAtom, data);
}

function AlertSubscription({ environmentId }: { environmentId: EnvironmentId }) {
  const m = useMessages();
  useAtomSubscribe(away.alertsAtom(environmentId), (batch) => {
    if (!batch) return;
    const present = async () => {
      if (!(await Notifications.getPermissionsAsync()).granted) return;
      if (Platform.OS === "android") await ensureAgentAlertChannel(m);
      const presented =
        Platform.OS === "ios" && AppState.currentState !== "active"
          ? recentIosRelayKeys(await Notifications.getPresentedNotificationsAsync(), Date.now())
          : null;
      const now = Date.now();
      const content = awayNotificationContent(environmentId, batch, m, (path, kind) => {
        if (AppState.currentState === "active" && isAgentThreadOnScreen(path)) return false;
        // Background APNs bypasses the foreground gate, even if the local batch arrives first.
        if (presented && kind !== "failure" && agentAwarenessNotificationsReady()) return false;
        const key = alertKey(path, kind);
        return (
          !presented?.has(key) && claimAndroidAwayAlert(key) && acceptAlert(path, kind, "away", now)
        );
      });
      if (content)
        await Notifications.scheduleNotificationAsync({
          content,
          trigger: Platform.OS === "android" ? { channelId: "agent-alerts" } : null,
        });
    };
    void present().catch((error: unknown) =>
      console.warn("[notifications] Could not show away alert", error),
    );
  });
  return null;
}

export function AwayAlertSubscriptions() {
  const ids = useAtomValue(connectedEnvironmentIdsAtom);
  return ids.map((environmentId) => (
    <AlertSubscription key={environmentId} environmentId={environmentId} />
  ));
}

export function AwayNotificationsHost({ navigate }: { navigate: (href: string) => void }) {
  const [card, setCard] = useAtom(awayCardAtom);
  const [selected, setSelected] = useAtom(selectedDigestAtom);
  const next = useAtomValue(pendingDigestsAtom).find((entry) => entry.key === selected);
  return (
    // This host is outside the navigator, and the media viewers in its cards read navigation.
    <NavigationContainerRefContext value={rootNavigationRef}>
      {/* Android mounts these in AndroidAlertHosts. */}
      {Platform.OS === "android" ? null : <AwayAlertSubscriptions />}
      <CardSheetNavigation
        value={(action) => {
          whenRootNavigationReady(() => {
            rootNavigationRef.dispatch(action);
            if (card) setCard((current) => (current === card ? null : current));
            else setSelected((current) => (current === selected ? null : current));
          });
        }}
      >
        {card ? (
          <CardSheet key={card.needsYouId} target={card} close={() => setCard(null)} />
        ) : next ? (
          <DigestSheet
            key={next.key}
            environmentId={next.environmentId}
            offline={next.offline}
            digest={next.digest}
            navigate={navigate}
          />
        ) : null}
      </CardSheetNavigation>
    </NavigationContainerRefContext>
  );
}

function MergeResultBanner(props: {
  readonly message: string;
  readonly description?: string;
  readonly tone?: "danger";
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const danger = props.tone === "danger";
  return (
    <View
      className={
        danger
          ? "flex-row items-start gap-2 rounded-2xl border border-danger-border bg-danger/15 px-3.5 py-3"
          : "flex-row items-start gap-2 rounded-2xl border border-border bg-card px-3.5 py-3"
      }
    >
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          textRole="footnote"
          className={
            danger ? "font-t3-medium text-danger-foreground" : "font-t3-medium text-foreground"
          }
        >
          {props.message}
        </Text>
        {props.description ? (
          <Text
            textRole="footnote"
            className={danger ? "text-danger-foreground" : "text-foreground-secondary"}
          >
            {props.description}
          </Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Dismiss message`}
        onPress={props.onDismiss}
        className="min-h-6 min-w-6 items-center justify-center active:opacity-60"
      >
        <SymbolView
          name="xmark"
          size={14}
          tintColorClassName={danger ? "accent-danger-foreground" : "accent-icon-muted"}
        />
      </Pressable>
    </View>
  );
}

function CardSheet({ target, close }: { target: typeof AwayCardTarget.Type; close: () => void }) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const [sheetVisual] = useState(makeSheetVisual);
  const [notice, setNotice] = useState<{
    readonly message: string;
    readonly description?: string;
    readonly tone?: "danger";
  } | null>(null);
  const result = useAtomValue(
    queues.threadSnapshotAtom(target.environmentId, target.threadId, { includeResolved: true }),
  );
  const snapshot = result._tag === "Success" ? result.value : null;
  const session = useAtomValue(queues.currentSessionAtom(target.environmentId));
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Releases connection-lost locks when a fresh snapshot arrives in the alert sheet.
  useEffect(() => {
    if (snapshot === null || !session?.has(snapshot)) return;
    syncMergeApprovalsWithSnapshot(registry, target.environmentId, snapshot, {
      threadId: target.threadId,
    });
  }, [registry, target.environmentId, target.threadId, snapshot, session]);
  const item = snapshot?.needsYou.find((request) => request.id === target.needsYouId) ?? null;
  const openMergeRules = (threadId?: ThreadId) => {
    close();
    whenRootNavigationReady(() => {
      if (threadId)
        rootNavigationRef.navigate("ThreadConstitution", {
          environmentId: target.environmentId,
          threadId,
          focusSection: "main-merges",
        });
      else
        rootNavigationRef.navigate("SettingsGovernance", { environmentId: target.environmentId });
    });
  };
  return (
    <Sheet title={gt`Needs you`} onClose={close}>
      <SheetScrollView
        onScrollBeginDrag={sheetVisual.onDrag}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 20, gap: 12 }}
      >
        {notice ? (
          <MergeResultBanner
            message={notice.message}
            {...(notice.description === undefined ? {} : { description: notice.description })}
            {...(notice.tone === undefined ? {} : { tone: notice.tone })}
            onDismiss={() => setNotice(null)}
          />
        ) : null}
        {item ? (
          <VisualLoadingContext value={sheetVisual}>
            <RequestCard
              item={item}
              offline={!isFreshResult(result, session)}
              environmentId={target.environmentId}
              openThread={close}
              openMergeRules={openMergeRules}
              onMergeResult={(feedback) => setNotice(formatMergeApprovalFeedback(gt, feedback))}
              closed={item.status !== "open"}
            />
          </VisualLoadingContext>
        ) : (
          <Text className="text-foreground-muted">
            {result._tag === "Initial" ? gt`Loading…` : gt`This request is unavailable.`}
          </Text>
        )}
      </SheetScrollView>
    </Sheet>
  );
}

// A digest records the moment the person returned. A later copy can still describe a closed card.
const DigestQueue = createContext<CoordinatorQueueSnapshot | null>(null);

const sections = ["needsYou", "decisions", "readyForReview", "blockedOrFailed"] as const;
function DigestSheet({
  environmentId,
  digest,
  offline,
  navigate,
}: {
  environmentId: EnvironmentId;
  digest: AwayDigest;
  offline: boolean;
  navigate: (href: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(away.ack.permissionAtom(environmentId));
  const session = useAtomValue(queues.currentSessionAtom(environmentId));
  const queue = useAtomValue(queues.globalSnapshotAtom(environmentId));
  const current =
    !offline && queue._tag === "Success" && session?.has(queue.value) ? queue.value : null;
  const ack = useAtomCommand(away.ack);
  const [pending, setPending] = useState(false);
  const [sheetVisual] = useState(() => makeSheetVisual(true));
  const [notice, setNotice] = useState<{
    readonly message: string;
    readonly description?: string;
    readonly tone?: "danger";
  } | null>(null);
  const later = () => appAtomRegistry.set(selectedDigestAtom, null);
  const openMergeRules = (threadId?: ThreadId) => {
    later();
    whenRootNavigationReady(() => {
      if (threadId)
        rootNavigationRef.navigate("ThreadConstitution", {
          environmentId,
          threadId,
          focusSection: "main-merges",
        });
      else rootNavigationRef.navigate("SettingsGovernance", { environmentId });
    });
  };
  const openThread = (threadId: ThreadId) => {
    const href = encodeThreadDeepLink({ environmentId, threadId });
    if (href) {
      later();
      navigate(href);
    }
  };
  const markReviewed = async () => {
    if (offline || !allowed || pending) return;
    setPending(true);
    const result = await ack({ environmentId, input: { digestId: digest.digestId } });
    if (result._tag === "Success") later();
    else {
      setPending(false);
      Dialog.alert(gt`Could not mark the digest as reviewed.`);
    }
  };
  const labels = {
    needsYou: gt`Needs you`,
    decisions: gt`Decisions made`,
    readyForReview: gt`Ready for review`,
    blockedOrFailed: gt`Blocked or failed`,
  };
  const duration = formatDuration(Date.parse(digest.windowEnd) - Date.parse(digest.windowStart), m);
  const count = awayDigestCount(digest);
  const content = (
    <Sheet title={offline ? gt`Not connected` : gt`While you were away`} onClose={later}>
      <SheetScrollView
        onScrollBeginDrag={sheetVisual.onDrag}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 18 }}
      >
        <Text className="text-foreground-muted">{gt`Away for ${{ duration }} · ${plural({ count }, { one: part`${{ count }} update`, other: part`${{ count }} updates` })}`}</Text>
        {notice ? (
          <MergeResultBanner
            message={notice.message}
            {...(notice.description === undefined ? {} : { description: notice.description })}
            {...(notice.tone === undefined ? {} : { tone: notice.tone })}
            onDismiss={() => setNotice(null)}
          />
        ) : null}
        {digest.groups.map((group) => (
          <View key={group.key} className="gap-3">
            <Text className="font-t3-medium text-lg text-foreground">{group.name}</Text>
            {sections.map((section) =>
              group[section].length > 0 ? (
                <View key={section} className="gap-2">
                  <Text className="font-t3-medium text-foreground-muted">{labels[section]}</Text>
                  {section === "needsYou"
                    ? group.needsYou.map((item) => (
                        <VisualLoadingContext key={item.id} value={sheetVisual}>
                          <RequestCard
                            environmentId={environmentId}
                            item={item}
                            offline={current === null}
                            openThread={() => openThread(item.threadId)}
                            openMergeRules={openMergeRules}
                            onMergeResult={(feedback) =>
                              setNotice(formatMergeApprovalFeedback(gt, feedback))
                            }
                          />
                        </VisualLoadingContext>
                      ))
                    : section === "decisions"
                      ? group.decisions.map((item) => (
                          <VisualLoadingContext key={item.id} value={sheetVisual}>
                            <DecisionCard item={item} environmentId={environmentId} />
                          </VisualLoadingContext>
                        ))
                      : group[section].map((item) => (
                          <Button
                            key={item.threadId}
                            label={item.title}
                            tone="text"
                            size="compact"
                            onPress={() => {
                              if (
                                section === "readyForReview" &&
                                item.url &&
                                /^https?:\/\//i.test(item.url)
                              )
                                void Linking.openURL(item.url).catch(() =>
                                  openThread(item.threadId),
                                );
                              else openThread(item.threadId);
                            }}
                          />
                        ))}
                  {digest.truncated[section] > 0 &&
                  digest.groups.findLast((candidate) => candidate[section].length > 0) === group ? (
                    <Text className="text-foreground-muted">{gt`and ${{ count: digest.truncated[section] }} more`}</Text>
                  ) : null}
                </View>
              ) : null,
            )}
          </View>
        ))}
        <View className="flex-row flex-wrap gap-2">
          <Button label={gt`Later`} onPress={later} />
          <Button
            label={gt`Mark all reviewed`}
            tone="primary"
            disabled={!allowed || offline}
            loading={pending}
            onPress={() => void markReviewed()}
          />
        </View>
      </SheetScrollView>
    </Sheet>
  );
  return <DigestQueue value={current}>{content}</DigestQueue>;
}

type RequestCardProps = {
  offline: boolean;
  item: AwayDigestGroup["needsYou"][number];
  environmentId: EnvironmentId;
  openThread: () => void;
  openMergeRules?: (ownerThreadId?: ThreadId) => void;
  onMergeResult?: (feedback: MergeApprovalActionFeedback) => void;
  closed?: boolean;
};

function RequestCard(props: RequestCardProps) {
  const gt = useGT();
  if (props.item.id.startsWith("bot-decision:"))
    return (
      <Suspense fallback={null}>
        <BotRequest environmentId={props.environmentId} id={props.item.id} />
      </Suspense>
    );
  if (hasConstitutionProposal(props.item)) {
    return (
      <View className="gap-1">
        <ConstitutionProposalCard environmentId={props.environmentId} item={props.item} />
        <Button size="compact" tone="text" label={gt`Open thread`} onPress={props.openThread} />
      </View>
    );
  }
  if (hasCompleteMergeApproval(props.item)) {
    return <MergeRequestCard {...props} item={props.item} />;
  }
  return <StandardRequestCard {...props} />;
}

function MergeRequestCard({
  item,
  environmentId,
  openThread,
  openMergeRules,
  onMergeResult,
}: Omit<RequestCardProps, "item"> & { readonly item: MergeApprovalNeedsYouItem }) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const outcomes = useAtomValue(mergeApprovalOutcomesAtom);
  const result = useAtomValue(
    queues.threadSnapshotAtom(environmentId, item.threadId, { includeResolved: true }),
  );
  const snapshot = result._tag === "Success" ? result.value : null;
  const session = useAtomValue(queues.currentSessionAtom(environmentId));
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Syncs live thread snapshots in the digest so disconnects release and closed cards update.
  useEffect(() => {
    if (snapshot === null || !session?.has(snapshot)) return;
    syncMergeApprovalsWithSnapshot(registry, environmentId, snapshot, { threadId: item.threadId });
  }, [registry, environmentId, item.threadId, snapshot, session]);

  // The digest is historical. A fresh list can omit a card that closed while we were away.
  const current = snapshot?.needsYou.find((candidate) => candidate.id === item.id);
  const fresh = isFreshResult(result, session);
  const liveItem = current ?? item;
  const key = mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId);
  const recorded = outcomes.get(key);
  const closedOutcome =
    liveItem.status === "open"
      ? recorded?.outcome === "merged" || recorded?.outcome === "declined"
        ? recorded.outcome
        : null
      : (recorded?.outcome ?? null);
  return (
    <View className="gap-1">
      <MergeApprovalNeedsYouCard
        environmentId={environmentId}
        item={liveItem}
        offline={!fresh}
        closedOutcome={closedOutcome ?? (fresh && !current ? "closed" : null)}
        closedCause={closedOutcome === "not_merged" ? (recorded?.cause ?? null) : null}
        dismissible={false}
        onOpenPullRequest={(url) => {
          void Linking.openURL(url);
        }}
        {...(openMergeRules ? { onOpenMergeRules: openMergeRules } : {})}
        {...(onMergeResult ? { onResult: onMergeResult } : {})}
      />
      <Button size="compact" tone="text" label={gt`Open thread`} onPress={openThread} />
    </View>
  );
}

// Place the warning on the card edge so it cannot move actions below it.
function CardWarning({ message }: { message: string }) {
  return (
    <Text
      numberOfLines={1}
      textRole="caption"
      className="absolute -top-2 right-4 rounded-full bg-grouped-card px-1.5 text-foreground-secondary"
    >
      {message}
    </Text>
  );
}

function StandardRequestCard({
  item: original,
  environmentId,
  openThread,
  closed: alreadyClosed,
  offline,
}: RequestCardProps) {
  const gt = useGT();
  const current = useContext(DigestQueue);
  const live = current?.needsYou.find((request) => request.id === original.id);
  const item = live ?? original;
  const form = item.questions?.length || item.options.some((option) => option.image);
  // The paged form reads its own queue and keeps its delivery receipt after closure.
  const closed = alreadyClosed ?? (current !== null && !form && live?.status !== "open");
  const allowed = useAtomValue(queues.resolveNeedsYou.permissionAtom(environmentId));
  const resolve = useAtomCommand(queues.resolveNeedsYou);
  const [state, setState] = useState<"open" | "pending" | "answered">("open");
  const [note, setNote] = useState("");
  const answer = async (chosenOptionId?: string) => {
    if (disabled || offline) return;
    setState("pending");
    const result = await resolve({
      environmentId,
      input: {
        id: item.id,
        ...(chosenOptionId ? { chosenOptionId } : { humanNote: note.trim() }),
        steerThread: true,
      },
    });
    setState(result._tag === "Success" ? "answered" : "open");
    if (result._tag === "Failure") Dialog.alert(gt`Could not send your answer.`);
  };
  const disabled = !allowed || state === "pending";
  const answerable = !closed && state !== "answered";
  return (
    <View className="gap-2 rounded-2xl bg-grouped-card p-4">
      <Text className="font-t3-medium text-foreground">{agentPlainText(item.title)}</Text>
      {!(answerable && form) ? (
        <SheetSummary
          summary={item.summary}
          thread={{ environmentId, threadId: item.threadId }}
          surface="--color-grouped-card"
        />
      ) : null}
      {item.links?.length && answerable && !form ? (
        <CardLinks links={item.links} thread={{ environmentId, threadId: item.threadId }} />
      ) : null}
      {item.visualArtifact && !(answerable && form) ? (
        <VisualArtifactPreview
          environmentId={environmentId}
          threadId={item.threadId}
          artifact={item.visualArtifact}
          closed={!answerable}
        />
      ) : null}
      {closed || state === "answered" ? (
        <>
          <QuestionHistory item={item} environmentId={environmentId} />
          <Text className="text-foreground">
            {state === "answered" ? gt`Answered` : gt`This request is closed.`}
          </Text>
        </>
      ) : form ? (
        <ThreadQuestionsCard
          environmentId={environmentId}
          threadId={item.threadId}
          offline={offline}
          requestId={item.id}
          sheetSummary={item.summary}
          maxHeight={380}
          pictureMaxHeight={470}
          onInputFocusChange={() => {}}
        />
      ) : (
        <>
          {offline ? <CardWarning message={gt`Not connected`} /> : null}
          <View className="flex-row flex-wrap gap-2">
            {item.options.map((option) => (
              <Button
                key={option.id}
                label={option.label}
                size="compact"
                tone={option.tone === "danger" ? "danger" : "secondary"}
                disabled={disabled || offline}
                onPress={() => void answer(option.id)}
              />
            ))}
          </View>
          {item.allowCustomAnswer ? (
            <>
              <AppTextInput
                accessibilityLabel={gt`Your answer`}
                placeholder={gt`Your answer`}
                editable={!disabled}
                value={note}
                onChangeText={setNote}
              />
              <Button
                size="compact"
                disabled={disabled || offline || !note.trim()}
                label={gt`Send answer`}
                onPress={() => void answer()}
              />
            </>
          ) : null}
        </>
      )}
      <Button size="compact" tone="text" label={gt`Open thread`} onPress={openThread} />
    </View>
  );
}

function DecisionCard({
  item,
  environmentId,
}: {
  item: AwayDigestGroup["decisions"][number];
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const current = useContext(DigestQueue);
  const offline = current === null;
  const changed =
    current !== null &&
    !current.decisions.some((live) => live.id === item.id && live.version === item.version);
  const allowed = useAtomValue(queues.overrideDecision.permissionAtom(environmentId));
  const override = useAtomCommand(queues.overrideDecision);
  const [choice, setChoice] = useState<string | null>(null);
  const [state, setState] = useState<"open" | "pending" | "saved">("open");
  const disabled = !allowed || state === "pending";
  const apply = useStableCallback(async () => {
    const overrideChoice = choice?.trim();
    if (!overrideChoice || disabled || offline || changed) return;
    setState("pending");
    const result = await override({
      environmentId,
      input: { id: item.id, expectedVersion: item.version, overrideChoice, steerThread: true },
    });
    setState(result._tag === "Success" ? "saved" : "open");
    if (result._tag === "Failure") Dialog.alert(gt`Could not override this decision.`);
  });
  const confirm = () => {
    if (item.reversible) void apply();
    else
      void Dialog.confirm({
        title: gt`Override irreversible decision?`,
        confirmText: gt`Override`,
        destructive: true,
        onConfirm: () => void apply(),
      });
  };
  return (
    <View className="gap-2 rounded-2xl bg-grouped-card p-4">
      <Text className="font-t3-medium text-foreground">{agentPlainText(item.title)}</Text>
      <Text className="text-foreground">{item.chosenOption}</Text>
      {state !== "saved" && (offline || changed) ? (
        <CardWarning message={offline ? gt`Not connected` : gt`Decision changed`} />
      ) : null}
      <AgentText
        look="rationale"
        value={item.rationale}
        thread={{ environmentId, threadId: item.threadId }}
      />
      <DecisionPictures environmentId={environmentId} decision={item} />
      {state === "saved" ? (
        <Text className="text-foreground">{gt`Decision overridden and steered`}</Text>
      ) : choice === null ? (
        <Button
          label={gt`Override`}
          size="compact"
          disabled={disabled || offline || changed}
          onPress={() => setChoice("")}
        />
      ) : (
        <>
          <AppTextInput
            accessibilityLabel={gt`New choice`}
            placeholder={gt`New choice`}
            editable={!disabled}
            value={choice}
            onChangeText={setChoice}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label={gt`Apply override & steer`}
              tone="primary"
              size="compact"
              disabled={disabled || offline || changed || !choice.trim()}
              onPress={confirm}
            />
            <Button
              label={gt`Cancel`}
              tone="text"
              size="compact"
              disabled={state === "pending"}
              onPress={() => setChoice(null)}
            />
          </View>
        </>
      )}
    </View>
  );
}

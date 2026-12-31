import { BotRequest } from "../bots/BotEntry";
import { CardLinks } from "./CardLinks";
import { VisualArtifactPreview } from "./VisualArtifactPreview";
import {
  isAwayDigestEmpty,
  type createAwayNotificationsEnvironmentAtoms,
} from "@deva/client-runtime/state/away-notifications";
import { hasConstitutionProposal } from "@deva/client-runtime/state/constitution-proposal";
import {
  isQueueResultStale,
  openThreadQuestions,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  hasCompleteMergeApproval,
  mergeApprovalLockKey,
  mergeApprovalOutcomesAtom,
  syncMergeApprovalsWithSnapshot,
  type MergeApprovalNeedsYouItem,
} from "@deva/client-runtime/state/merge-approval-card";
import { QuestionForm } from "./QuestionForm";
import type {
  AwayAlertItem,
  AwayDigest,
  AwayDigestGroup,
  EnvironmentId,
  ThreadId,
} from "@deva/contracts";
import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Atom, AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { use, useContext, useEffect, useRef, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { ensureLocalApi } from "~/localApi";
import { awayNotifications, awayCardAtom } from "~/state/awayNotifications";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { readThreadShell } from "~/state/entities";
import { environmentSummaries } from "~/state/presentation";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatElapsedDurationLabel } from "~/timestampFormat";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { CardLine, CardText } from "./CardText";
import { ConstitutionProposalEntry } from "./ConstitutionProposalEntry";
import { DecisionCard } from "./DecisionCard";
import {
  MergeApprovalNeedsYouCard,
  showMergeApprovalResultToast,
} from "./MergeApprovalNeedsYouCard";

type AwayRuntime = ReturnType<typeof createAwayNotificationsEnvironmentAtoms>;
type CardTarget = AwayAlertItem["deepLink"] & { environmentId: EnvironmentId };

const deferredDigestsAtom = Atom.make<ReadonlyMap<EnvironmentId, string>>(new Map()).pipe(
  Atom.keepAlive,
);

const nextDigestAtom = Atom.make((get) => {
  const deferred = get(deferredDigestsAtom);
  let next: { environmentId: EnvironmentId; digest: AwayDigest } | null = null;
  // Keep every stream mounted even while another environment owns the dialog.
  for (const environmentId of get(environmentSummaries.environmentIdsAtom)) {
    const result = get(awayNotifications.digestAtom(environmentId));
    const digest = result._tag === "Success" ? result.value.digest : null;
    if (
      !next &&
      digest &&
      !isAwayDigestEmpty(digest) &&
      deferred.get(environmentId) !== digest.digestId
    )
      next = { environmentId, digest };
  }
  return next;
});

export function AwayNotificationsHost() {
  const [card, setCard] = useAtom(awayCardAtom);
  const next = useAtomValue(nextDigestAtom);
  if (card) return <AwayCardDialog target={card} onClose={() => setCard(null)} />;
  if (!next) return null;
  return (
    <AwayDigestDialog
      key={next.environmentId + ":" + next.digest.digestId}
      {...next}
      runtime={awayNotifications}
    />
  );
}

function useOpenAwayThread(environmentId: EnvironmentId, close: () => void) {
  const router = useRouter();
  return (threadId: ThreadId) => {
    const ref = { environmentId, threadId };
    const route = resolveThreadOpenRoute(ref, readThreadShell(ref), false);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(route),
    });
    close();
  };
}

function AwayCardDialog({ target, onClose }: { target: CardTarget; onClose: () => void }) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const { environment: queues, global: queuesGlobal } = use(CoordinatorQueuesRuntimeContext);
  const openThread = useOpenAwayThread(target.environmentId, onClose);
  const outcomes = useAtomValue(mergeApprovalOutcomesAtom);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const result = useAtomValue(
    queues.threadSnapshotAtom(target.environmentId, target.threadId, { includeResolved: true }),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Releases connection-lost locks when a fresh snapshot arrives in the alert dialog.
  useEffect(() => {
    if (snapshot === null) return;
    syncMergeApprovalsWithSnapshot(registry, target.environmentId, snapshot, {
      threadId: target.threadId,
    });
  }, [registry, target.environmentId, target.threadId, snapshot]);
  const connectedSince = useAtomValue(queuesGlobal.connectedSinceAtom(target.environmentId));
  const card = snapshot?.needsYou.find((item) => item.id === target.needsYouId);
  const cardId = card?.id;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Scrolls the targeted card into view once opened from an alert click.
  useEffect(() => {
    if (cardId !== undefined) cardRef.current?.scrollIntoView({ block: "nearest" });
  }, [cardId]);
  const mergeKey =
    card !== undefined && hasCompleteMergeApproval(card)
      ? mergeApprovalLockKey(target.environmentId, card.mergeApproval.approvalId)
      : null;
  const recorded = mergeKey === null ? undefined : outcomes.get(mergeKey);
  const closedOutcome =
    card !== undefined && card.status === "open"
      ? recorded?.outcome === "merged" || recorded?.outcome === "declined"
        ? recorded.outcome
        : null
      : (recorded?.outcome ?? null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Needs you</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div ref={cardRef}>
            {card ? (
              hasCompleteMergeApproval(card) ? (
                <MergeApprovalNeedsYouCard
                  key={card.id}
                  environmentId={target.environmentId}
                  item={card}
                  offline={isQueueResultStale(result, connectedSince)}
                  closedOutcome={closedOutcome}
                  closedCause={closedOutcome === "not_merged" ? (recorded?.cause ?? null) : null}
                  dismissible={false}
                  onNavigateAway={onClose}
                  onResult={(feedback) => showMergeApprovalResultToast(gt, feedback)}
                />
              ) : (
                <DecisionCard
                  key={card.id}
                  environmentId={target.environmentId}
                  item={card}
                  onOpenThread={(ref) => openThread(ref.threadId)}
                  onNavigateAway={onClose}
                />
              )
            ) : result._tag === "Initial" ? (
              <T>Loading…</T>
            ) : (
              <T>This request is unavailable.</T>
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function AwayDigestDialog({
  environmentId,
  digest,
  runtime,
}: {
  environmentId: EnvironmentId;
  digest: AwayDigest;
  runtime: AwayRuntime;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [deferred, setDeferred] = useAtom(deferredDigestsAtom);
  const canAck = useAtomValue(runtime.ack.permissionAtom(environmentId));
  const ack = useAtomCommand(runtime.ack);
  const [pending, setPending] = useState(false);
  const later = () =>
    setDeferred((current) => new Map(current).set(environmentId, digest.digestId));
  const openThread = useOpenAwayThread(environmentId, later);
  const duration = formatElapsedDurationLabel(
    digest.windowStart,
    Date.parse(digest.windowEnd),
    messages,
  );
  const labels = {
    needsYou: gt`Needs you`,
    decisions: gt`Decisions made`,
    readyForReview: gt`Ready for review`,
    blockedOrFailed: gt`Blocked or failed`,
  };
  const sections = ["needsYou", "decisions", "readyForReview", "blockedOrFailed"] as const;
  return (
    <Dialog
      open={deferred.get(environmentId) !== digest.digestId}
      onOpenChange={(open) => {
        if (!open) later();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>While you were away</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Away for <Var>{duration}</Var>
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {digest.groups.map((group) => (
            <section key={group.key} className="space-y-3 wrap-anywhere text-sm">
              <h2 className="border-b pb-2 font-semibold">{group.name}</h2>
              {sections.map(
                (section) =>
                  group[section].length > 0 && (
                    <div key={section} className="space-y-2">
                      <h3 className="text-xs font-medium text-muted-foreground">
                        {labels[section]}
                      </h3>
                      {section === "needsYou"
                        ? group.needsYou.map((item) => (
                            <DigestRequest
                              key={item.id}
                              item={item}
                              environmentId={environmentId}
                              openThread={openThread}
                              onNavigateAway={later}
                            />
                          ))
                        : section === "decisions"
                          ? group.decisions.map((item) => (
                              <DigestDecision
                                key={item.id}
                                item={item}
                                environmentId={environmentId}
                              />
                            ))
                          : group[section].map((item) => (
                              <div key={item.threadId}>
                                <Button
                                  variant="link"
                                  size="sm-multiline"
                                  onClick={() => {
                                    if (
                                      section === "readyForReview" &&
                                      item.url &&
                                      /^https?:\/\//i.test(item.url)
                                    )
                                      void ensureLocalApi().shell.openExternal(item.url);
                                    else openThread(item.threadId);
                                  }}
                                >
                                  <span className="text-left wrap-anywhere">{item.title}</span>
                                </Button>
                              </div>
                            ))}
                      {digest.truncated[section] > 0 &&
                        digest.groups.findLast((candidate) => candidate[section].length > 0) ===
                          group && (
                          <p className="text-xs text-muted-foreground">
                            <T>
                              and <Var>{digest.truncated[section]}</Var> more
                            </T>
                          </p>
                        )}
                    </div>
                  ),
              )}
            </section>
          ))}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={later}>
            <T>Later</T>
          </Button>
          <Button
            disabled={!canAck || pending}
            onClick={async () => {
              setPending(true);
              const result = await ack({ environmentId, input: { digestId: digest.digestId } });
              if (result._tag !== "Success") setPending(false);
            }}
          >
            <T>Mark all reviewed</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

type DigestRequestProps = {
  environmentId: EnvironmentId;
  item: AwayDigestGroup["needsYou"][number];
  openThread: (id: ThreadId) => void;
  onNavigateAway?: () => void;
};

function DigestRequest(props: DigestRequestProps) {
  if (props.item.id.startsWith("bot-decision:"))
    return (
      <BotRequest
        id={props.item.id}
        environmentId={props.environmentId}
        close={props.onNavigateAway}
      />
    );
  if (hasConstitutionProposal(props.item)) {
    return <ConstitutionProposalEntry {...props} item={props.item} />;
  }
  if (hasCompleteMergeApproval(props.item)) {
    return <DigestMergeRequest {...props} item={props.item} />;
  }
  return <StandardDigestRequest {...props} />;
}

function DigestMergeRequest({
  environmentId,
  item,
  openThread,
  onNavigateAway,
}: Omit<DigestRequestProps, "item"> & { readonly item: MergeApprovalNeedsYouItem }) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const { environment: queues, global: queuesGlobal } = use(CoordinatorQueuesRuntimeContext);
  const outcomes = useAtomValue(mergeApprovalOutcomesAtom);
  const result = useAtomValue(
    queues.threadSnapshotAtom(environmentId, item.threadId, { includeResolved: true }),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Syncs live thread snapshots in the digest so disconnects release and closed cards update.
  useEffect(() => {
    if (snapshot === null) return;
    syncMergeApprovalsWithSnapshot(registry, environmentId, snapshot, { threadId: item.threadId });
  }, [registry, environmentId, item.threadId, snapshot]);

  const connectedSince = useAtomValue(queuesGlobal.connectedSinceAtom(environmentId));
  const liveItem = snapshot?.needsYou.find((candidate) => candidate.id === item.id) ?? item;
  const key = mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId);
  const recorded = outcomes.get(key);
  const closedOutcome =
    liveItem.status === "open"
      ? recorded?.outcome === "merged" || recorded?.outcome === "declined"
        ? recorded.outcome
        : null
      : (recorded?.outcome ?? null);
  return (
    <MergeApprovalNeedsYouCard
      environmentId={environmentId}
      item={liveItem}
      offline={isQueueResultStale(result, connectedSince)}
      closedOutcome={closedOutcome}
      closedCause={closedOutcome === "not_merged" ? (recorded?.cause ?? null) : null}
      dismissible={false}
      showThreadLink
      onOpenThread={({ threadId }) => openThread(threadId)}
      onNavigateAway={onNavigateAway}
      onResult={(feedback) => showMergeApprovalResultToast(gt, feedback)}
    />
  );
}

function StandardDigestRequest({ environmentId, item, openThread }: DigestRequestProps) {
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const allowed = useAtomValue(queues.resolveNeedsYou.permissionAtom(environmentId));
  const resolve = useAtomCommand(queues.resolveNeedsYou);
  const [state, setState] = useState<"open" | "pending" | "answered" | "dismissed">("open");
  return (
    <article className="space-y-2 rounded-lg border p-3">
      <h4 className="font-medium">
        <CardLine value={item.title} />
      </h4>
      <CardText value={item.summary} className="text-muted-foreground" />
      {item.links?.length ? (
        <CardLinks
          links={item.links}
          threadRef={{ environmentId, threadId: item.threadId }}
          onOpenThread={(ref) => openThread(ref.threadId)}
        />
      ) : null}
      {item.visualArtifact ? (
        <VisualArtifactPreview
          environmentId={environmentId}
          threadRef={{ environmentId, threadId: item.threadId }}
          artifact={item.visualArtifact}
        />
      ) : null}
      {state === "dismissed" ? null : state === "answered" ? (
        <p role="status">
          <T>Answered</T>
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {item.questions?.length || item.options.some((option) => option.image) ? (
            <div className="flex w-full min-w-0 flex-col gap-2">
              <QuestionForm
                threadRef={{ environmentId, threadId: item.threadId }}
                items={openThreadQuestions([item], item.threadId)}
                onComplete={setState}
              />
            </div>
          ) : (
            item.options.map((option) => (
              <Button
                key={option.id}
                size="sm-multiline"
                variant={option.tone === "danger" ? "destructive-outline" : "outline"}
                disabled={!allowed || state === "pending"}
                onClick={async () => {
                  setState("pending");
                  const result = await resolve({
                    environmentId,
                    input: { id: item.id, chosenOptionId: option.id, steerThread: true },
                  });
                  setState(result._tag === "Success" ? "answered" : "open");
                }}
              >
                <span className="wrap-anywhere">{option.label}</span>
              </Button>
            ))
          )}
          <Button size="sm" variant="ghost" onClick={() => openThread(item.threadId)}>
            <T>Open thread</T>
          </Button>
        </div>
      )}
    </article>
  );
}

function DigestDecision({
  environmentId,
  item,
}: {
  environmentId: EnvironmentId;
  item: AwayDigestGroup["decisions"][number];
}) {
  const gt = useGT();
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const allowed = useAtomValue(queues.overrideDecision.permissionAtom(environmentId));
  const override = useAtomCommand(queues.overrideDecision);
  const [choice, setChoice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const apply = async () => {
    const overrideChoice = choice?.trim();
    if (!overrideChoice || !allowed || pending) return;
    if (!item.reversible && !(await requestConfirmDialog(gt`Override irreversible decision?`)))
      return;
    setPending(true);
    const result = await override({
      environmentId,
      input: { id: item.id, expectedVersion: item.version, overrideChoice, steerThread: true },
    });
    setPending(false);
    if (result._tag === "Success") setSaved(true);
  };
  return (
    <article className="space-y-1">
      <h4 className="font-medium">
        <CardLine value={item.title} />
      </h4>
      <p>{item.chosenOption}</p>
      <CardText value={item.rationale} className="text-muted-foreground" />
      {saved ? (
        <p role="status">
          <T>Decision overridden and steered</T>
        </p>
      ) : choice === null ? (
        <Button variant="outline" size="sm" disabled={!allowed} onClick={() => setChoice("")}>
          <T>Override</T>
        </Button>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Input
            aria-label={gt`New choice`}
            placeholder={gt`New choice`}
            disabled={pending || !allowed}
            value={choice}
            onChange={(event) => setChoice(event.target.value)}
          />
          <Button size="sm" disabled={!allowed || pending || !choice.trim()} onClick={apply}>
            <T>Apply override & steer</T>
          </Button>
          <Button variant="ghost" size="sm" disabled={pending} onClick={() => setChoice(null)}>
            <T>Cancel</T>
          </Button>
        </div>
      )}
    </article>
  );
}

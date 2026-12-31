import { BotRequest } from "../bots/BotEntry";
import { CardLinks } from "./CardLinks";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import { hasConstitutionProposal } from "@deva/client-runtime/state/constitution-proposal";
import { openThreadQuestions } from "@deva/client-runtime/state/coordinator-queues";
import { hasCompleteMergeApproval } from "@deva/client-runtime/state/merge-approval-card";
import type { CoordinatorNeedsYouItem, EnvironmentId, ScopedThreadRef } from "@deva/contracts";
import { T, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, ArrowUpRightIcon, CheckIcon, XIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CardLine, CardText } from "./CardText";
import { ConstitutionProposalEntry } from "./ConstitutionProposalEntry";
import { MergeApprovalNeedsYouCard } from "./MergeApprovalNeedsYouCard";
import { hasQuestionImage, QuestionHistory } from "./QuestionFields";
import { QuestionForm } from "./QuestionForm";
import { SteerStatusRow } from "./SteerStatusRow";
import {
  NEEDS_YOU_CATEGORY_LABELS,
  NEEDS_YOU_PRIORITY_LABELS,
  needsYouPriorityVariant,
} from "./coordinatorQueues.logic";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

type DecisionCardProps = {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorNeedsYouItem;
  readonly showThreadLink?: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly onNavigateAway?: (() => void) | undefined;
};

export function DecisionCard(props: DecisionCardProps) {
  const { environmentId, item, showThreadLink = false, onOpenThread, onNavigateAway } = props;
  if (item.id.startsWith("bot-decision:"))
    return <BotRequest id={item.id} environmentId={environmentId} close={onNavigateAway} />;
  if (hasConstitutionProposal(item)) {
    return <ConstitutionProposalEntry {...{ environmentId, item, onNavigateAway }} />;
  }
  if (hasCompleteMergeApproval(item)) {
    return (
      <MergeApprovalNeedsYouCard
        environmentId={environmentId}
        item={item}
        dismissible={false}
        showThreadLink={showThreadLink}
        onOpenThread={onOpenThread}
        onNavigateAway={onNavigateAway}
      />
    );
  }
  return <StandardDecisionCard {...props} />;
}

function StandardDecisionCard(props: DecisionCardProps) {
  const { environmentId, item, showThreadLink = false, onOpenThread, onNavigateAway } = props;
  const messages = useMessages();
  const threadRef = scopeThreadRef(environmentId, item.threadId);
  const chosenOptionLabel =
    item.chosenOptionId === null
      ? null
      : (item.options.find((option) => option.id === item.chosenOptionId)?.label ??
        item.chosenOptionId);

  return (
    <article
      data-slot="decision-card"
      data-decision-id={item.id}
      className="flex flex-col gap-3 rounded-lg border border-border/80 bg-card p-3.5 shadow-xs"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant={needsYouPriorityVariant(item.priority)}>
            {messages(NEEDS_YOU_PRIORITY_LABELS[item.priority])}
          </Badge>
          <Badge size="sm" variant="outline">
            {messages(NEEDS_YOU_CATEGORY_LABELS[item.category])}
          </Badge>
          {item.status === "resolved" ? (
            <Badge size="sm" variant="success">
              <CheckIcon aria-hidden="true" />
              <T>Resolved</T>
            </Badge>
          ) : item.status === "dismissed" ? (
            <Badge size="sm" variant="secondary">
              <XIcon aria-hidden="true" />
              <T>Dismissed</T>
            </Badge>
          ) : null}
          {showThreadLink && onOpenThread ? (
            <Button
              size="micro"
              variant="ghost-muted"
              className="ms-auto"
              onClick={() => onOpenThread(threadRef)}
            >
              <T>Open thread</T>
              <ArrowUpRightIcon aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        <h3 className="font-medium text-foreground text-sm leading-snug">
          <CardLine value={item.title} />
        </h3>
        {item.summary.trim().length > 0 ? (
          <CardText
            value={item.summary}
            className="whitespace-pre-wrap text-muted-foreground text-xs leading-relaxed"
            panelThreadRef={showThreadLink || onNavigateAway ? undefined : threadRef}
          />
        ) : null}
      </div>

      {item.defaultTaken !== null ? (
        <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/8 px-2.5 py-2 text-warning-foreground text-xs">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            <T>
              Default already taken: <Var>{<CardLine value={item.defaultTaken} />}</Var>
            </T>
          </span>
        </div>
      ) : null}

      {item.links?.length ? (
        <CardLinks links={item.links} threadRef={threadRef} onOpenThread={onOpenThread} />
      ) : null}
      {item.visualArtifact !== null ? (
        <VisualArtifactPreview
          environmentId={environmentId}
          artifact={item.visualArtifact}
          threadRef={threadRef}
        />
      ) : null}

      {item.status === "open" ? (
        <QuestionForm threadRef={threadRef} items={openThreadQuestions([item], item.threadId)} />
      ) : (
        <div className="flex flex-col gap-1 rounded-md bg-muted/40 px-2.5 py-2 text-xs">
          <QuestionHistory environmentId={environmentId} item={item} />
          {item.questions?.map((question) => {
            const answer = item.answers?.find((entry) => entry.questionId === question.id);
            if (!answer || hasQuestionImage(question)) return null;
            return (
              <div key={question.id}>
                <p className="font-medium">
                  <CardLine value={question.prompt} />
                </p>
                {answer.optionIds.map((id) => (
                  <p key={id}>{question.options.find((option) => option.id === id)?.label ?? id}</p>
                ))}
                {answer.customText && <p className="whitespace-pre-wrap">{answer.customText}</p>}
              </div>
            );
          })}
          {chosenOptionLabel !== null && !item.options.some((option) => option.image) ? (
            <p className="font-medium text-foreground">
              <T>
                Chosen: <Var>{chosenOptionLabel}</Var>
              </T>
            </p>
          ) : null}
          {item.humanNote ? (
            <p className="whitespace-pre-wrap text-muted-foreground">{item.humanNote}</p>
          ) : null}
        </div>
      )}

      <SteerStatusRow
        threadRef={threadRef}
        target={{ targetKind: "needs_you", id: item.id }}
        status={item.steerStatus}
        error={item.steerError}
      />
    </article>
  );
}

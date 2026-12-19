import type { SwarmBoardMember, SwarmBoardMemberState, SwarmBoardSnapshot } from "@deva/contracts";
import { sortSwarmMembers } from "@deva/client-runtime/state/swarm-board";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import { SwarmMentionGraph } from "./SwarmMentionGraph";
import { SwarmStatusDot } from "./SwarmBoardParts";

const STATE_LABELS: Readonly<Record<SwarmBoardMemberState, string>> = {
  working: msg("Working"),
  waiting: msg("Waiting"),
  killed: msg("Killed"),
};

function FailureCallout(props: { readonly member: SwarmBoardMember }) {
  const { member } = props;
  return (
    <p
      data-slot="swarm-failure"
      className="mt-1 rounded-sm bg-destructive/8 px-1.5 py-1 text-destructive-foreground text-xs"
    >
      {member.failureKind === "quota" ? <T>Quota reached.</T> : <T>Last step failed.</T>}{" "}
      {member.failureText}
    </p>
  );
}

function RosterRow(props: {
  readonly member: SwarmBoardMember;
  readonly isCurrent: boolean;
  readonly onSelect: (name: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { member } = props;
  return (
    <li
      data-slot="swarm-roster-row"
      data-state={member.state}
      className="rounded-md border border-border/70 bg-card px-2.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <SwarmStatusDot state={member.state} />
        <button
          type="button"
          aria-label={gt`Show posts for ${{ name: member.name }}`}
          onClick={() => props.onSelect(member.name)}
          className="min-w-0 truncate font-medium text-foreground text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {member.name}
        </button>
        {props.isCurrent ? (
          <Badge size="sm" variant="info">
            <T context="badge, marks the swarm member this thread is">you</T>
          </Badge>
        ) : null}
        {member.role && member.role !== "worker" ? (
          <Badge size="sm" variant="outline">
            {member.role}
          </Badge>
        ) : null}
        {member.model ? (
          <Badge size="sm" variant="secondary">
            {member.model}
          </Badge>
        ) : null}
        {member.unreadCount > 0 ? (
          <Badge size="sm" variant="info" aria-label={gt`${{ count: member.unreadCount }} unread`}>
            {member.unreadCount}
          </Badge>
        ) : null}
      </div>
      <p className="mt-0.5 flex flex-wrap gap-x-2 text-muted-foreground text-2xs">
        <span>{m(STATE_LABELS[member.state])}</span>
        {member.wakeMode ? (
          <span>
            <T>
              Wake: <Var>{member.wakeMode}</Var>
            </T>
          </span>
        ) : null}
        <span>
          <T>
            Steps: <Var>{member.stepCount}</Var>
          </T>
        </span>
        <span>
          <T>
            Posts: <Var>{member.postCount}</Var>
          </T>
        </span>
      </p>
      {member.state === "working" && member.activity ? (
        <p data-slot="swarm-activity" className="mt-0.5 truncate text-foreground text-xs">
          {member.activity}
        </p>
      ) : null}
      {member.lastStepFailed ? <FailureCallout member={member} /> : null}
    </li>
  );
}

export function SwarmRosterTab(props: {
  readonly snapshot: SwarmBoardSnapshot;
  readonly onSelectMember: (name: string) => void;
}) {
  const { snapshot } = props;
  const [hideInactive, setHideInactive] = useState(false);
  const [showKilled, setShowKilled] = useState(false);
  const sorted = sortSwarmMembers(snapshot.members);
  const killedCount = sorted.filter((member) => member.state === "killed").length;
  const shown = showKilled ? sorted : sorted.filter((member) => member.state !== "killed");
  return (
    <div className="flex flex-col gap-4">
      <section>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <h3 className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
            <T>Mentions</T>
          </h3>
          <Button
            size="xs"
            variant={hideInactive ? "secondary" : "ghost-muted"}
            aria-pressed={hideInactive}
            onClick={() => setHideInactive((current) => !current)}
          >
            <T>Hide inactive</T>
          </Button>
        </div>
        <SwarmMentionGraph
          members={snapshot.members}
          edges={snapshot.edges}
          hideInactive={hideInactive}
          onSelectMember={props.onSelectMember}
        />
      </section>
      <section>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <h3 className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
            <T>Roster</T>
          </h3>
          {killedCount > 0 ? (
            <Button
              size="xs"
              variant={showKilled ? "secondary" : "ghost-muted"}
              aria-pressed={showKilled}
              onClick={() => setShowKilled((current) => !current)}
            >
              {showKilled ? (
                <T>Hide killed</T>
              ) : (
                <T>
                  Show killed (<Var>{killedCount}</Var>)
                </T>
              )}
            </Button>
          ) : null}
        </div>
        <ul className="flex flex-col gap-1.5">
          {shown.map((member) => (
            <RosterRow
              key={member.name}
              member={member}
              isCurrent={member.name === snapshot.currentMember}
              onSelect={props.onSelectMember}
            />
          ))}
        </ul>
      </section>
    </div>
  );
}

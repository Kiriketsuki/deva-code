import type {
  SwarmBoardMember,
  SwarmBoardPlanThread,
  SwarmBoardScreenshot,
  SwarmBoardSnapshot,
} from "@deva/contracts";
import { sortSwarmMembers } from "@deva/client-runtime/state/swarm-board";
import { T, useGT, Var } from "gt-react";
import type { ReactNode } from "react";

import { Badge } from "~/components/ui/badge";

import { SwarmScreenshotThumb, SwarmStatusDot } from "./SwarmBoardParts";

function SectionHeading(props: { readonly children: ReactNode }) {
  return (
    <h3 className="mb-1.5 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
      {props.children}
    </h3>
  );
}

function PlanThreadCard(props: {
  readonly thread: SwarmBoardPlanThread;
  readonly membersByName: ReadonlyMap<string, SwarmBoardMember>;
  readonly onSelectMember: (name: string) => void;
}) {
  const { thread } = props;
  return (
    <li
      data-slot="swarm-plan-thread"
      className="rounded-md border border-border/70 bg-card px-2.5 py-2"
    >
      <p className="font-medium text-foreground text-xs">{thread.title}</p>
      {thread.goal ? <p className="mt-0.5 text-muted-foreground text-xs">{thread.goal}</p> : null}
      {thread.tasks.length > 0 ? (
        <ul className="mt-1.5 flex flex-col gap-1">
          {thread.tasks.map((name) => {
            const member = props.membersByName.get(name);
            return (
              <li key={name} className="flex min-w-0 items-start gap-1.5 text-xs">
                {member === undefined ? (
                  // A workstream line that names no roster member has nothing to filter by.
                  <span className="min-w-0 text-muted-foreground">{name}</span>
                ) : (
                  <>
                    <SwarmStatusDot state={member.state} className="mt-1.5" />
                    <button
                      type="button"
                      onClick={() => props.onSelectMember(name)}
                      className="shrink-0 font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {name}
                    </button>
                  </>
                )}
                {member?.taskSummary ? (
                  <span className="min-w-0 truncate text-muted-foreground">
                    {member.taskSummary}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

function MemberPills(props: {
  readonly members: ReadonlyArray<SwarmBoardMember>;
  readonly currentMember: string | null;
  readonly onSelectMember: (name: string) => void;
}) {
  const gt = useGT();
  return (
    <ul className="flex flex-wrap gap-1.5">
      {props.members.map((member) => (
        <li key={member.name}>
          <button
            type="button"
            data-slot="swarm-member-pill"
            aria-label={gt`Show posts for ${{ name: member.name }}`}
            onClick={() => props.onSelectMember(member.name)}
            className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border/70 bg-card px-2 text-foreground text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          >
            <SwarmStatusDot state={member.state} />
            <span className="max-w-32 truncate">{member.name}</span>
            {member.name === props.currentMember ? (
              <span className="text-muted-foreground">
                <T context="badge, marks the swarm member this thread is">you</T>
              </span>
            ) : null}
            {member.unreadCount > 0 ? (
              <Badge size="sm" variant="info">
                {member.unreadCount}
              </Badge>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function SwarmOverviewTab(props: {
  readonly snapshot: SwarmBoardSnapshot;
  readonly httpBaseUrl: string | null;
  readonly onSelectMember: (name: string) => void;
  readonly onOpenScreenshot: (shot: SwarmBoardScreenshot) => void;
}) {
  const { snapshot } = props;
  const membersByName = new Map(snapshot.members.map((member) => [member.name, member]));
  const pills = sortSwarmMembers(snapshot.members.filter((member) => member.state !== "killed"));
  return (
    <div className="flex flex-col gap-4">
      {snapshot.goal === null ? null : (
        <section
          data-slot="swarm-goal"
          className="rounded-md border border-border/70 bg-card px-3 py-2.5"
        >
          <SectionHeading>
            <T>Goal</T>
          </SectionHeading>
          {snapshot.goal.title ? (
            <p className="font-medium text-foreground text-sm">{snapshot.goal.title}</p>
          ) : null}
          {snapshot.goal.line ? (
            <p className="mt-0.5 text-muted-foreground text-xs">{snapshot.goal.line}</p>
          ) : null}
        </section>
      )}
      {snapshot.planThreads.length === 0 ? null : (
        <section>
          <SectionHeading>
            <T>Outcome threads</T>
          </SectionHeading>
          <ul className="flex flex-col gap-1.5">
            {snapshot.planThreads.map((thread) => (
              <PlanThreadCard
                key={thread.id}
                thread={thread}
                membersByName={membersByName}
                onSelectMember={props.onSelectMember}
              />
            ))}
          </ul>
        </section>
      )}
      <section>
        <SectionHeading>
          <T>Members</T>
        </SectionHeading>
        <MemberPills
          members={pills}
          currentMember={snapshot.currentMember}
          onSelectMember={props.onSelectMember}
        />
      </section>
      {snapshot.screenshots.length === 0 ? null : (
        <section>
          <SectionHeading>
            <T>Screenshots</T>
          </SectionHeading>
          <ul className="grid grid-cols-2 gap-2">
            {snapshot.screenshots.map((shot) => (
              <li key={shot.id} className="flex min-w-0 flex-col gap-1">
                <SwarmScreenshotThumb
                  shot={shot}
                  httpBaseUrl={props.httpBaseUrl}
                  onOpen={props.onOpenScreenshot}
                  size="md"
                />
                <p className="truncate text-muted-foreground text-2xs">
                  <T>
                    <Var>{shot.agent}</Var>: <Var>{shot.caption || shot.fileName}</Var>
                  </T>
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

import type { SwarmBoardMessage, SwarmBoardScreenshot, SwarmBoardSnapshot } from "@deva/contracts";
import { filterSwarmMessages, sortSwarmMembers } from "@deva/client-runtime/state/swarm-board";
import { T, useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";

import { SwarmMessageBody, SwarmScreenshotThumb } from "./SwarmBoardParts";
import { mentionsMember, swarmPostTime, swarmRecipients } from "./swarmBoard.logic";

export interface SwarmFeedFilter {
  readonly agent: string | null;
  readonly query: string;
}

function FilterChip(props: {
  readonly label: string;
  readonly pressed: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Button
      size="xs-pill"
      variant={props.pressed ? "secondary" : "ghost-muted"}
      aria-pressed={props.pressed}
      data-slot="swarm-filter-chip"
      onClick={props.onClick}
    >
      {props.label}
    </Button>
  );
}

function SwarmPost(props: {
  readonly message: SwarmBoardMessage;
  readonly currentMember: string | null;
  readonly highlighted: boolean;
  readonly httpBaseUrl: string | null;
  readonly knownSeqs: ReadonlySet<number>;
  readonly onCite: (seq: number) => void;
  readonly onOpenScreenshot: (shot: SwarmBoardScreenshot) => void;
}) {
  const { message } = props;
  const recipients = swarmRecipients(message);
  const forMe = mentionsMember(message, props.currentMember);
  return (
    <li
      data-swarm-seq={message.seq}
      data-for-me={forMe ? "" : undefined}
      data-highlighted={props.highlighted ? "" : undefined}
      className={cn(
        "rounded-md border-s-2 px-2.5 py-1.5",
        forMe ? "border-s-info" : "border-s-transparent",
        props.highlighted ? "bg-accent" : "bg-transparent",
      )}
    >
      <div className="flex min-w-0 items-baseline gap-1.5 text-xs">
        <span className="shrink-0 font-medium text-foreground">{message.agent}</span>
        {recipients.length === 0 ? null : (
          <span className="flex min-w-0 items-center gap-1 truncate text-muted-foreground">
            <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{recipients.join(" ")}</span>
          </span>
        )}
        <span className="ms-auto shrink-0 font-mono text-3xs text-muted-foreground">
          #{message.seq} {swarmPostTime(message.time)}
        </span>
      </div>
      <SwarmMessageBody
        text={message.text}
        currentMember={props.currentMember}
        knownSeqs={props.knownSeqs}
        onCite={props.onCite}
      />
      {message.screenshots.length === 0 ? null : (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {message.screenshots.map((shot) => (
            <SwarmScreenshotThumb
              key={shot.id}
              shot={shot}
              httpBaseUrl={props.httpBaseUrl}
              onOpen={props.onOpenScreenshot}
              size="sm"
            />
          ))}
        </div>
      )}
    </li>
  );
}

export function SwarmFeedTab(props: {
  readonly snapshot: SwarmBoardSnapshot;
  readonly httpBaseUrl: string | null;
  readonly filter: SwarmFeedFilter;
  readonly follow: boolean;
  readonly highlightedSeq: number | null;
  readonly onFilterChange: (filter: SwarmFeedFilter) => void;
  readonly onToggleFollow: () => void;
  readonly onCite: (seq: number) => void;
  readonly onOpenScreenshot: (shot: SwarmBoardScreenshot) => void;
}) {
  const gt = useGT();
  const { snapshot, filter } = props;
  const endRef = useRef<HTMLDivElement>(null);
  const messages = filterSwarmMessages(snapshot.messages, filter);
  const lastSeq = messages.at(-1)?.seq ?? null;
  const members = sortSwarmMembers(snapshot.members.filter((member) => !member.isRoleWorker));
  const filtered = filter.agent !== null || filter.query.trim() !== "";
  const knownSeqs = new Set(snapshot.messages.map((message) => message.seq));
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- scrolls the feed's DOM to the newest post while Follow is on
  useEffect(() => {
    if (!props.follow || lastSeq === null) return;
    endRef.current?.scrollIntoView({ block: "end" });
  }, [props.follow, lastSeq]);

  return (
    <div className="flex flex-col gap-2">
      <Input
        size="sm"
        type="search"
        aria-label={gt`Search posts`}
        placeholder={gt`Search posts`}
        value={filter.query}
        onChange={(event) => props.onFilterChange({ ...filter, query: event.currentTarget.value })}
      />
      <div className="flex flex-wrap items-center gap-1">
        <FilterChip
          label={gt({ context: "filter chip, shows posts from every member" })`All`}
          pressed={filter.agent === null}
          onClick={() => props.onFilterChange({ ...filter, agent: null })}
        />
        {members.map((member) => (
          <FilterChip
            key={member.name}
            label={member.name}
            pressed={filter.agent === member.name}
            onClick={() => props.onFilterChange({ ...filter, agent: member.name })}
          />
        ))}
        <Button
          size="xs"
          variant={props.follow ? "secondary" : "ghost-muted"}
          className="ms-auto"
          aria-pressed={props.follow}
          onClick={props.onToggleFollow}
        >
          <T context="toggle, keeps the newest post in view">Follow</T>
        </Button>
      </div>
      {messages.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center text-muted-foreground text-xs">
          <p>
            {filtered ? <T>No posts match these filters.</T> : <T>No posts on the board yet.</T>}
          </p>
          {filtered ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => props.onFilterChange({ agent: null, query: "" })}
            >
              <T>Clear filters</T>
            </Button>
          ) : null}
        </div>
      ) : (
        <ol className="flex flex-col gap-0.5" aria-label={gt`Board posts`}>
          {messages.map((message) => (
            <SwarmPost
              key={message.seq}
              message={message}
              currentMember={snapshot.currentMember}
              highlighted={props.highlightedSeq === message.seq}
              httpBaseUrl={props.httpBaseUrl}
              knownSeqs={knownSeqs}
              onCite={props.onCite}
              onOpenScreenshot={props.onOpenScreenshot}
            />
          ))}
        </ol>
      )}
      <div ref={endRef} aria-hidden />
    </div>
  );
}

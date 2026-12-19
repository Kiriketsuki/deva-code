import type { SwarmBoardScreenshot, SwarmBoardSnapshot } from "@deva/contracts";
import { filterSwarmMessages, summarizeSwarmBoard } from "@deva/client-runtime/state/swarm-board";
import { T, useGT, Var } from "gt-react";
import { Maximize2Icon, Minimize2Icon, NetworkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";

import { SwarmScreenshotLightbox } from "./SwarmBoardParts";
import { SwarmFeedTab, type SwarmFeedFilter } from "./SwarmFeedTab";
import { SwarmOverviewTab } from "./SwarmOverviewTab";
import { SwarmRosterTab } from "./SwarmRosterTab";
import { SWARM_BOARD_TABS, type SwarmBoardTab } from "./swarmBoard.logic";

export interface SwarmBoardViewProps {
  readonly snapshot: SwarmBoardSnapshot | null;
  readonly httpBaseUrl: string | null;
  readonly maximized: boolean;
  readonly canRefresh: boolean;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onToggleMaximized: () => void;
}

const NO_FILTER: SwarmFeedFilter = { agent: null, query: "" };

function SwarmHeaderActions(props: SwarmBoardViewProps) {
  const gt = useGT();
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {props.canRefresh ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Refresh swarm board`}
          disabled={props.refreshing}
          onClick={props.onRefresh}
        >
          <RefreshCwIcon aria-hidden />
        </Button>
      ) : null}
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={props.maximized ? gt`Collapse swarm board` : gt`Expand swarm board`}
        aria-pressed={props.maximized}
        onClick={props.onToggleMaximized}
      >
        {props.maximized ? <Minimize2Icon aria-hidden /> : <Maximize2Icon aria-hidden />}
      </Button>
    </div>
  );
}

function SwarmEmptyState(props: SwarmBoardViewProps) {
  return (
    <div data-slot="swarm-board-panel" className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex items-center justify-end border-b border-border/70 px-3 py-1.5">
        <SwarmHeaderActions {...props} />
      </div>
      <div
        data-slot="swarm-board-empty"
        className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
      >
        <NetworkIcon aria-hidden className="size-5 text-muted-foreground" />
        <p className="font-medium text-foreground text-sm">
          <T>No swarm on this thread</T>
        </p>
        <p className="max-w-72 text-muted-foreground text-xs">
          <T>
            Start one with <code>/swarm</code> in an Antigravity thread. The board shows its
            members, posts and mentions here as they happen.
          </T>
        </p>
      </div>
    </div>
  );
}

function SwarmStatusLine(props: { readonly snapshot: SwarmBoardSnapshot }) {
  const summary = summarizeSwarmBoard(props.snapshot);
  return (
    <p data-slot="swarm-status-line" className="truncate text-muted-foreground text-xs">
      {summary.killedCount > 0 ? (
        <T>
          <Var>{summary.workingCount}</Var> working, <Var>{summary.waitingCount}</Var> waiting,{" "}
          <Var>{summary.killedCount}</Var> killed
        </T>
      ) : (
        <T>
          <Var>{summary.workingCount}</Var> working, <Var>{summary.waitingCount}</Var> waiting
        </T>
      )}
    </p>
  );
}

export function SwarmBoardView(props: SwarmBoardViewProps) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<SwarmBoardTab>("overview");
  const [filter, setFilter] = useState<SwarmFeedFilter>(NO_FILTER);
  const [follow, setFollow] = useState(true);
  // The request count lets a second click on the same citation scroll to it again.
  const [highlight, setHighlight] = useState<{ seq: number; request: number } | null>(null);
  const [lightbox, setLightbox] = useState<SwarmBoardScreenshot | null>(null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- scrolls the cited post into view once the board tab has rendered it
  useEffect(() => {
    if (highlight === null) return;
    containerRef.current
      ?.querySelector(`[data-swarm-seq="${highlight.seq}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [highlight]);
  const { snapshot } = props;
  if (snapshot === null) return <SwarmEmptyState {...props} />;

  const selectMember = (name: string) => {
    setFilter({ agent: name, query: "" });
    setTab("board");
  };
  const cite = (seq: number) => {
    // A cited post outside the current filter would not render, so the filter clears.
    if (!filterSwarmMessages(snapshot.messages, filter).some((message) => message.seq === seq)) {
      setFilter(NO_FILTER);
    }
    setFollow(false);
    setHighlight((current) => ({ seq, request: (current?.request ?? 0) + 1 }));
    setTab("board");
  };

  return (
    <div
      ref={containerRef}
      data-slot="swarm-board-panel"
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-border/70 bg-background px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <NetworkIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <h2 className="min-w-0 truncate font-medium text-foreground text-sm">
            {snapshot.title || gt`Swarm Board`}
          </h2>
          <Badge size="sm" variant="success">
            <T context="status badge, the board updates as agents post">Live</T>
          </Badge>
          <div className="ms-auto">
            <SwarmHeaderActions {...props} />
          </div>
        </div>
        <SwarmStatusLine snapshot={snapshot} />
        <ToggleGroup
          size="segmented"
          variant="segmented"
          aria-label={gt`Swarm board views`}
          value={[tab]}
          onValueChange={(next) => {
            const candidate = next[0];
            if (SWARM_BOARD_TABS.includes(candidate as SwarmBoardTab)) {
              setTab(candidate as SwarmBoardTab);
            }
          }}
        >
          <ToggleGroupItem value="overview">
            <T>Overview</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="board">
            <T context="tab name, the swarm's message board">Board</T>
            <Badge size="sm" variant="secondary">
              {snapshot.totalMessages}
            </Badge>
          </ToggleGroupItem>
          <ToggleGroupItem value="roster">
            <T>Roster & Mentions</T>
            <Badge size="sm" variant="secondary">
              {snapshot.members.length}
            </Badge>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-3">
          {tab === "overview" ? (
            <SwarmOverviewTab
              snapshot={snapshot}
              httpBaseUrl={props.httpBaseUrl}
              onSelectMember={selectMember}
              onOpenScreenshot={setLightbox}
            />
          ) : tab === "board" ? (
            <SwarmFeedTab
              snapshot={snapshot}
              httpBaseUrl={props.httpBaseUrl}
              filter={filter}
              follow={follow}
              highlightedSeq={highlight?.seq ?? null}
              onFilterChange={setFilter}
              onToggleFollow={() => setFollow((current) => !current)}
              onCite={cite}
              onOpenScreenshot={setLightbox}
            />
          ) : (
            <SwarmRosterTab snapshot={snapshot} onSelectMember={selectMember} />
          )}
        </div>
      </ScrollArea>
      <SwarmScreenshotLightbox
        shot={lightbox}
        httpBaseUrl={props.httpBaseUrl}
        onClose={() => setLightbox(null)}
      />
    </div>
  );
}

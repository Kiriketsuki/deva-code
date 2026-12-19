import type { SwarmBoardMemberState, SwarmBoardScreenshot } from "@deva/contracts";
import { resolveSwarmScreenshotUrl } from "@deva/client-runtime/state/swarm-board";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { cn } from "~/lib/utils";

import { swarmStateDotClass, tokenizeSwarmMessage } from "./swarmBoard.logic";

export function SwarmStatusDot(props: {
  readonly state: SwarmBoardMemberState;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      data-state={props.state}
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        swarmStateDotClass(props.state),
        props.className,
      )}
    />
  );
}

export function SwarmMessageBody(props: {
  readonly text: string;
  readonly currentMember: string | null;
  /** Posts on the loaded board. Any other `#N`, such as an issue number, stays plain text. */
  readonly knownSeqs: ReadonlySet<number>;
  readonly onCite: (seq: number) => void;
}) {
  const gt = useGT();
  const tokens = tokenizeSwarmMessage(props.text);
  return (
    <p className="whitespace-pre-wrap break-words text-foreground text-xs leading-relaxed">
      {tokens.map((token) => {
        switch (token.kind) {
          case "text":
            return <span key={token.start}>{token.value}</span>;
          case "all":
            return (
              <span
                key={token.start}
                data-token="all"
                className="rounded-sm bg-warning/12 px-0.5 font-medium text-warning-foreground"
              >
                {token.value}
              </span>
            );
          case "mention":
            return (
              <span
                key={token.start}
                data-token="mention"
                className={cn(
                  "rounded-sm px-0.5 font-medium",
                  token.name === props.currentMember
                    ? "bg-info/12 text-info-foreground"
                    : "bg-accent text-foreground",
                )}
              >
                {token.value}
              </span>
            );
          case "cite":
            if (!props.knownSeqs.has(token.seq))
              return <span key={token.start}>{token.value}</span>;
            return (
              <button
                key={token.start}
                type="button"
                data-token="cite"
                aria-label={gt`Go to post ${{ seq: token.seq }}`}
                onClick={() => props.onCite(token.seq)}
                className="rounded-sm px-0.5 font-mono text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {token.value}
              </button>
            );
        }
      })}
    </p>
  );
}

export function SwarmScreenshotThumb(props: {
  readonly shot: SwarmBoardScreenshot;
  readonly httpBaseUrl: string | null;
  readonly onOpen: (shot: SwarmBoardScreenshot) => void;
  readonly size: "sm" | "md";
}) {
  const gt = useGT();
  const src =
    props.httpBaseUrl === null
      ? null
      : resolveSwarmScreenshotUrl(props.httpBaseUrl, props.shot.relativeUrl);
  const label = props.shot.caption || props.shot.fileName;
  return (
    <button
      type="button"
      data-slot="swarm-screenshot"
      aria-label={gt`Open screenshot ${{ label }}`}
      onClick={() => props.onOpen(props.shot)}
      className={cn(
        "group/shot relative block shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-border/70 bg-muted/30 focus-visible:outline-2 focus-visible:outline-ring",
        props.size === "sm" ? "h-14 w-24" : "aspect-video w-full",
      )}
    >
      {src === null ? null : (
        <img
          src={src}
          alt={label}
          loading="lazy"
          className="size-full object-cover text-3xs text-muted-foreground"
        />
      )}
      <span className="absolute start-1 top-1 rounded-sm bg-background/85 px-1 font-mono text-3xs text-muted-foreground ring-1 ring-border/60">
        #{props.shot.seq}
      </span>
    </button>
  );
}

export function SwarmScreenshotLightbox(props: {
  readonly shot: SwarmBoardScreenshot | null;
  readonly httpBaseUrl: string | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const shot = props.shot;
  const src =
    shot === null || props.httpBaseUrl === null
      ? null
      : resolveSwarmScreenshotUrl(props.httpBaseUrl, shot.relativeUrl);
  return (
    <Dialog
      open={shot !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup variant="media" showCloseButton={false} aria-label={gt`Screenshot preview`}>
        {shot === null ? null : (
          <div className="flex flex-col items-center gap-2 p-4" data-slot="swarm-lightbox">
            <div className="flex w-full items-center justify-between gap-2 text-white">
              <span className="truncate text-sm font-medium">{shot.caption || shot.fileName}</span>
              <Button
                size="icon"
                variant="media-close"
                aria-label={gt`Close screenshot preview`}
                onClick={props.onClose}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            {src === null ? null : (
              <img
                src={src}
                alt={shot.caption || shot.fileName}
                className="max-h-[78vh] max-w-full rounded-md object-contain"
              />
            )}
            <p className="text-white/70 text-xs">
              <T>
                Posted by <Var>{shot.agent}</Var> in #<Var>{shot.seq}</Var>
              </T>
            </p>
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}

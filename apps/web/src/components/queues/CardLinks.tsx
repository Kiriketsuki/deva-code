import {
  cardLinkLabel,
  MAX_CARD_LINKS,
  ThreadId,
  type CoordinatorCardLink,
  type ScopedThreadRef,
} from "@deva/contracts";
import { useRouter } from "@tanstack/react-router";
import { CircleDotIcon, FileTextIcon, MessageSquareIcon } from "lucide-react";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { useOpenIssueLink } from "~/lib/openIssueLink";
import { msg, useMessages } from "gt-react";
import { thrownErrorMessage } from "@deva/client-runtime/errors";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useOpenLink } from "~/browser/useOpenLink";
import { useOpenChangeRequestLink } from "~/lib/openPullRequestLink";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { resolveThreadOpenRoute, resolveThreadPanelHost } from "~/lib/sideChatPane";
import { readThreadShell, useQuietThreadShell } from "~/state/entities";
import { useRightPanelStore } from "~/rightPanelStore";
import { buildThreadRouteParams } from "~/threadRoutes";

const icons = {
  pr: PullRequestGlyph.pullRequest,
  issue: CircleDotIcon,
  file: FileTextIcon,
  thread: MessageSquareIcon,
};

export function CardLinks({
  links,
  threadRef,
  onOpenThread,
}: {
  links: readonly CoordinatorCardLink[];
  threadRef: ScopedThreadRef;
  onOpenThread?: ((ref: ScopedThreadRef) => void) | undefined;
}) {
  const router = useRouter();
  const view = useOwnerWindow();
  const m = useMessages();
  const panel = resolveThreadPanelHost(threadRef, useQuietThreadShell(threadRef), view !== window);
  const openIssue = useOpenIssueLink(threadRef, panel);
  const openPr = useOpenChangeRequestLink(threadRef, panel);
  const openLink = useOpenLink(panel);
  const revealPanel = () => onOpenThread?.(panel);
  const open = (ref: ScopedThreadRef) => {
    if (onOpenThread) onOpenThread(ref);
    else
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          resolveThreadOpenRoute(ref, readThreadShell(ref), view !== window),
        ),
      });
  };
  return (
    <div className="flex min-w-0 flex-wrap gap-1.5">
      {links.slice(0, MAX_CARD_LINKS).map((link) => {
        const label = cardLinkLabel(link);
        if (!label) return null;
        const { kind, target } = link;
        const Icon = icons[kind];
        const content = (
          <>
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{label}</span>
          </>
        );
        const className =
          "inline-flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs text-foreground hover:underline";
        const key = kind + target;
        if (kind === "thread" || kind === "file")
          return (
            <button
              key={key}
              className={className}
              type="button"
              onClick={() => {
                if (kind === "thread") open({ ...threadRef, threadId: ThreadId.make(target) });
                else {
                  useRightPanelStore.getState().openFile(panel, target);
                  revealPanel();
                }
              }}
            >
              {content}
            </button>
          );
        return (
          <a
            key={key}
            className={className}
            href={target}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.button !== 0
              )
                return;
              if (openIssue(event, target) || openPr(event, target)) {
                revealPanel();
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              void openLink(target, { event, onPreviewOpened: revealPanel }).catch(
                (error: unknown) => {
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title: m(msg("Unable to open link")),
                      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
                    }),
                  );
                },
              );
            }}
          >
            {content}
          </a>
        );
      })}
    </div>
  );
}

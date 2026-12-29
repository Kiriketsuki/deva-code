import {
  hasAgentMarkdown,
  markdownWithoutEmbeds,
  opensFromAgentText,
} from "@deva/shared/agentMarkdown";
import type { ScopedThreadRef } from "@deva/contracts";
import type { Components } from "hast-util-to-jsx-runtime";
import { Children, createContext, use, useDeferredValue } from "react";

import { cn } from "~/lib/utils";
import { useOpenIssueLink } from "~/lib/openIssueLink";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { hastPlainTextDeep } from "../chat/markdownHast.logic";
import { createMarkdownRenderer } from "../chat/markdownRenderer";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type CardThread = ScopedThreadRef | undefined;
const PanelThreadContext = createContext<CardThread>(undefined);
// `userMessage` keeps each list number as the agent wrote it.
const flags = { math: false, breaks: true, escapeHtml: true, insights: false };
const renderer = (parts: Partial<Components>) =>
  createMarkdownRenderer({
    markdown: { ...flags, extensions: { userMessage: true } },
    // The shared rules can miss a picture. A checkbox would look like a control of the app.
    components: { img: ({ alt }) => alt, input: ({ checked }) => (checked ? "☑" : "☐"), ...parts },
    urlTransform: (url) => (opensFromAgentText(url) ? url : ""),
  });

const Heading: Components["h5"] = ({ children }) => <h5>{children}</h5>;
export const blocks = renderer({
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h6: Heading,
  a: function CardLink({ href, children }) {
    const threadRef = use(PanelThreadContext);
    const openIssue = useOpenIssueLink(threadRef);
    const openPullRequest = useOpenPrLink(threadRef);
    if (!href) return children;
    const onClick = (event: React.MouseEvent<HTMLElement>) => {
      if (threadRef && /^http/i.test(href) && !openIssue(event, href)) openPullRequest(event, href);
    };
    const link = <a {...{ href, onClick, children }} target="_blank" rel="noopener noreferrer" />;
    return <SharedTooltipTrigger render={link} label={href} />;
  },
});

// After this start a line holds no list, heading or other block, so none of its signs get lost.
const LINE_START = "\u2060 ";
export const line = renderer({
  br: () => " ",
  p: ({ children }) =>
    Children.map(children, (child, index) =>
      index === 0 && typeof child === "string" ? child.replace(LINE_START, "") : child,
    ),
  a: ({ node, href = "", children }) =>
    /^(?:http:\/\/|mailto:)?$/.test(href.replace(hastPlainTextDeep(node), ""))
      ? children
      : [children, ` (${href})`],
});

const LOOK = "chat-markdown wrap-anywhere [&_strong]:text-foreground [&_code]:whitespace-pre-wrap";
const BLOCKS =
  "whitespace-normal [&_pre_code]:whitespace-pre [&_:is(table,pre_code)]:text-xs! [&_table]:block [&_table]:overflow-x-auto [&_[data-alert]]:before:font-bold [&_[data-alert]]:before:capitalize [&_[data-alert]]:before:content-[attr(data-alert)]";

// A text of an agent on a card. Nothing in it loads by itself or looks like a control of the app.
// `panelThreadRef` is the thread whose panel is on the screen. Without it, a link opens a new tab.
export function CardText(props: { value: string; className: string; panelThreadRef?: CardThread }) {
  if (!hasAgentMarkdown(props.value)) return <p className={props.className}>{props.value}</p>;
  return (
    <PanelThreadContext value={props.panelThreadRef}>
      <div data-slot="card-text" className={cn(props.className, LOOK, BLOCKS)}>
        {blocks.element(blocks.parse(markdownWithoutEmbeds(props.value)))}
      </div>
    </PanelThreadContext>
  );
}

/** One line of an agent, such as a question: bold, italic and code only. */
export function CardLine({ value }: { readonly value: string }) {
  if (!hasAgentMarkdown(value)) return value;
  const source = markdownWithoutEmbeds(LINE_START + value.trim().replace(/\s*[\r\n]\s*/g, " "));
  return <span className={LOOK}>{line.element(line.parse(source))}</span>;
}

// A long list paints its first cards at once and formats the rest in the background. Later it always
// shows all cards, so a new card never removes the one in which a person types.
export const useCardsToShow = (count: number) => (useDeferredValue(count > 0, false) ? count : 12);

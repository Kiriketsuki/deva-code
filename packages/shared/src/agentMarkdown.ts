import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified, type Processor } from "unified";

import {
  applyMarkdownEdits,
  markdownDestination,
  splitLeadingBom,
  type MarkdownEdit,
} from "./markdownEdits.ts";
import { remarkKeepWindowsProsePaths } from "./markdownWindowsPaths.ts";
import { parseThreadLinkHref } from "./threadLinks.ts";

/**
 * What a text of an agent can show on a card. An agent can read a page of a stranger before it
 * writes, so nothing in its text loads by itself. The phone and the web share these rules.
 */

type MarkdownNode = Root | RootContent;

// remark-gfm finds more addresses after the parse, in nodes without a position. No edit can use them.
function remarkOnlyPlacedNodes(this: Processor) {
  const data = this.data();
  data.fromMarkdownExtensions = (data.fromMarkdownExtensions ?? []).map((extension) =>
    Array.isArray(extension) ? extension.map((part) => ({ ...part, transforms: [] })) : extension,
  );
}

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkOnlyPlacedNodes)
  .use(remarkKeepWindowsProsePaths);

// One card asks several questions about the same text. Each reader leaves the tree as it is.
let lastParse: { readonly markdown: string; readonly root: Root } | null = null;
function parse(markdown: string): Root {
  if (lastParse?.markdown !== markdown) lastParse = { markdown, root: parser.parse(markdown) };
  return lastParse.root;
}

/**
 * `active`: a tap opens the link. `address`: for a text in a control, where a tap must not open
 * one. The label stands there with its address in brackets, or alone when it is the address.
 */
export type AgentLinks = "active" | "address";

export interface AgentMarkdownOptions {
  readonly threadLinks?: boolean;
}

/** Only a web, mail or phone link opens from a text of an agent, plus thread links when opted in. */
export function opensFromAgentText(url: string, options?: AgentMarkdownOptions): boolean {
  return (
    /^(?:https?|mailto|tel):/i.test(url) ||
    (options?.threadLinks === true && parseThreadLinkHref(url) !== null)
  );
}

const LINE_END = /\r\n|\r|\n/;
const trimmedLines = (text: string) => text.split(LINE_END).map((line) => line.trim());
// A character reference never opens Markdown syntax, a link or math, unlike a backslash escape.
const literalMarkdown = (text: string) =>
  text.replace(/[!-/:-@[-`{-~]/g, (character) => `&#${character.charCodeAt(0)};`);

/** The words of a text node as references. Each line keeps its indent and the signs of its quotes. */
function literalText(value: string, source: string, quotes: number): string {
  const words = value.split(LINE_END);
  const lines = source.split(LINE_END);
  if (words.length !== lines.length) return literalMarkdown(words.join(" "));
  const signs = new RegExp(`^(?:[ \\t]*>){0,${quotes}}[ \\t]*`);
  const start = (index: number) => (index === 0 ? "" : signs.exec(lines[index]!)![0]);
  return words.map((line, index) => start(index) + literalMarkdown(line)).join("\n");
}

/** What stands around the label of a link. */
function linkSigns(
  label: string,
  url: string,
  links: AgentLinks,
  options?: AgentMarkdownOptions,
): [before: string, after: string] {
  if (!opensFromAgentText(url, links === "active" ? options : undefined)) return ["", ""];
  if (links === "active") return ["[", `](${markdownDestination(url.replace(/!(?=\[)/g, "%21"))})`];
  const isAddress = [label, `http://${label}`, `mailto:${label}`].includes(url);
  return ["", isAddress ? "" : literalMarkdown(` (${url})`)];
}

const wordsOf = (node: MarkdownNode): string =>
  "value" in node ? node.value : "children" in node ? node.children.map(wordsOf).join("") : "";

/** `__init__`, `2*3*4`, `5~10` and `src/*.ts, lib/*.ts` are no bold, italic or old text. */
function keepsItsSigns(node: MarkdownNode, source: string): boolean {
  if (!["emphasis", "strong", "delete"].includes(node.type)) return false;
  const start = node.position?.start.offset ?? 0;
  const end = node.position?.end.offset ?? 0;
  const text = source.slice(start, end);
  const before = source[start - 1] ?? "";
  if (/^__\w+__$/.test(text)) return true;
  const opensInWord = /\w/.test(before) && /^[*~]+\w/.test(text);
  const closesInWord = /\w/.test(source[end] ?? "") && /\w[*~]+$/.test(text);
  if (node.type === "delete") return opensInWord || closesInWord;
  if (!text.startsWith("*")) return false;
  if (opensInWord && closesInWord) return true;
  return /[/,|({]\*+$/.test(text) && (before === "/" || /^\*+[./]/.test(text));
}

function linkDefinitions(node: MarkdownNode, found = new Map<string, string>()) {
  if (node.type === "definition" && !found.has(node.identifier))
    found.set(node.identifier, node.url);
  if ("children" in node) for (const child of node.children) linkDefinitions(child, found);
  return found;
}

function withoutEmbeds(
  markdown: string,
  links: AgentLinks,
  options?: AgentMarkdownOptions,
): string {
  const [, source] = splitLeadingBom(markdown);
  const root = parse(markdown);
  const definitions = linkDefinitions(root);
  const edits: MarkdownEdit[] = [];
  const visit = (node: MarkdownNode, inLink: boolean, isBlock: boolean, quotes: number) => {
    const start = node.position?.start.offset ?? 0;
    const end = node.position?.end.offset ?? 0;
    const replace = (content: string) => edits.push({ start, end, content });
    if (node.type === "definition") return replace("");
    if (node.type === "text")
      return replace(literalText(node.value, source.slice(start, end), quotes));
    if (node.type === "html") {
      const lines = trimmedLines(node.value).filter(Boolean).join("\n");
      // The blank line keeps the next block out of this paragraph.
      return replace(literalMarkdown(lines) + (isBlock ? "\n" : ""));
    }
    if (node.type === "image" || node.type === "imageReference") {
      const url = node.type === "image" ? node.url : (definitions.get(node.identifier) ?? "");
      const label = (node.alt?.trim() || url).replace(/\s+/g, " ");
      return replace(
        (inLink ? ["", ""] : linkSigns(label, url, links)).join(literalMarkdown(label)),
      );
    }
    if (!("children" in node)) return;
    const isLink = node.type === "link" || node.type === "linkReference";
    const url =
      node.type === "link" ? node.url : (isLink && definitions.get(node.identifier)) || "";
    const first = node.children[0]?.position?.start.offset ?? end;
    const last = node.children.at(-1)?.position?.end.offset ?? end;
    const signs =
      isLink && !inLink
        ? linkSigns(wordsOf(node), url, links, options)
        : isLink
          ? ["", ""]
          : keepsItsSigns(node, source)
            ? [source.slice(start, first), source.slice(last, end)].map(literalMarkdown)
            : null;
    if (signs) edits.push({ start, end: first, content: signs[0]! });
    const holdsBlocks = ["root", "blockquote", "listItem"].includes(node.type);
    node.children.forEach((child, index) => {
      visit(
        child,
        inLink || (isLink && opensFromAgentText(url, links === "active" ? options : undefined)),
        holdsBlocks,
        node.type === "blockquote" ? quotes + 1 : quotes,
      );
      const tableEnd = child.type === "table" && child.position?.end.offset;
      const next = node.children[index + 1]?.position?.start.offset;
      // The native parser of the phone reads a code fence right after a table as one more row.
      if (tableEnd && next)
        edits.push({ start: tableEnd, end: tableEnd, content: source.slice(tableEnd, next) });
    });
    if (signs && last > start) edits.push({ start: last, end, content: signs[1]! });
  };
  visit(root, false, false, 0);
  return applyMarkdownEdits(markdown, edits);
}

const isSafe = (node: MarkdownNode, links: AgentLinks, options?: AgentMarkdownOptions): boolean =>
  !["image", "imageReference", "html"].includes(node.type) &&
  (node.type !== "link" || (links === "active" && opensFromAgentText(node.url, options))) &&
  (!("children" in node) || node.children.every((child) => isSafe(child, links, options)));

// A parse takes some milliseconds on a phone. Bold words, code and web links need no edit.
const MAY_NEED_EDITS = /<[!/?a-z]|!\[|\]\((?!https?:\/\/)|\]:|__|\w[*~]+\w|[/,|({]\*/i;

const MAX_LEVELS = 100;
// Each level of a tree costs one call here and in the views. Thousands of them use up the stack.
function isDeep(root: Root): boolean {
  let level: MarkdownNode[] = [root];
  for (let count = 0; count < MAX_LEVELS; count += 1) {
    level = level.flatMap((node): MarkdownNode[] => ("children" in node ? node.children : []));
    if (level.length === 0) return false;
  }
  return true;
}

// Two signs open and close one level.
const MAX_SIGNS = 2 * MAX_LEVELS;
// The parser needs seconds for a line that opens some hundred quotes or lists. Each round starts
// at the spaces before its sign, so a line has one way to match. A second way can hang the app.
const opensManyBlocks = (text: string) =>
  /^(?:[ \t]*(?:>|(?:[*+-]|\d{1,9}[.)])(?=[ \t]))){30}/m.test(text);
const mayBeDeep = (text: string) =>
  /^[ \t]{60}/m.test(text) || text.split(/[*_~]/, MAX_SIGNS + 1).length > MAX_SIGNS;

const plainWords = (markdown: string) => trimmedLines(markdown).map(literalMarkdown).join("\n");

/**
 * For text that must not load anything by itself, in a view that opens only web links: raw HTML
 * shows as its text, an image as a link to it, and any other address as its label. A parse of the
 * result proves it. A text without that proof shows as plain words, and so does a text that could
 * stop the parser or the view.
 */
export function markdownWithoutEmbeds(
  markdown: string,
  links: AgentLinks = "active",
  options?: AgentMarkdownOptions,
): string {
  if (opensManyBlocks(markdown)) return plainWords(markdown);
  const mayHoldLink = links === "address" && /[[<@]|:\/\/|www\./i.test(markdown);
  const mayNeedEdits = mayHoldLink || MAY_NEED_EDITS.test(markdown);
  if (!mayNeedEdits && !mayBeDeep(markdown)) return markdown;
  try {
    if (isDeep(parse(markdown))) return plainWords(markdown);
    if (!mayNeedEdits) return markdown;
    const result = withoutEmbeds(markdown, links, options);
    return isSafe(parse(result), links, options) ? result : plainWords(markdown);
  } catch {
    return plainWords(markdown);
  }
}

/** A text that is no card for a person. With more signs, the parser needs seconds on a phone. */
const CARD_LIMITS: ReadonlyArray<readonly [sign: RegExp, count: number]> = [
  [/\n/, 500],
  [/\|/, 500],
  [/\[/, 300],
  [/</, 300],
  [/www\./i, 100],
  [/:\/\//, 200],
  [/@/, 300],
  [/\t/, 500],
  [/[*_~]/, 1500],
  [/[!-/:-@[-`{-~]/, 4000],
];
const isTooLarge = (text: string) =>
  text.length > 10_000 ||
  CARD_LIMITS.some(([sign, count]) => text.split(sign, count + 2).length > count + 1);

const MAY_HOLD_MARKDOWN =
  /[*_`~[\]<&\\|@]|^[ \t]*(?:[#>]|[-+=]|\d{1,9}[.)])|^(?: {4}| *\t)|https?:|www\.|xmpp:/im;
const HOLDS_MARKDOWN = /\*\*[^\s*]|`[^`\n]+`|\]\(\S|^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/m;

/**
 * False when the text looks the same as plain text, so its view can stay a plain one. A true for
 * a plain text does no harm. A false for Markdown shows its signs, as for a text that is too large.
 */
export function hasAgentMarkdown(text: string): boolean {
  if (isTooLarge(text) || !MAY_HOLD_MARKDOWN.test(text) || opensManyBlocks(text)) return false;
  if (HOLDS_MARKDOWN.test(text)) return true;
  try {
    return !isPlain(text);
  } catch {
    return false;
  }
}

function isPlain(text: string): boolean {
  const [, source] = splitLeadingBom(text);
  const words = (part: string) => trimmedLines(part).join("\n");
  return parse(text).children.every(
    (block) =>
      block.type === "paragraph" &&
      block.children.every(
        (node) =>
          node.type === "text" &&
          words(node.value) ===
            words(source.slice(node.position?.start.offset, node.position?.end.offset)),
      ),
  );
}

function plainText(node: MarkdownNode, source: string): string {
  if (node.type === "break") return "\n";
  if ("value" in node) return node.value;
  if (!("children" in node)) return "";
  const parts = node.children.map((child) => plainText(child, source));
  if (node.type === "list" && node.ordered) {
    // The author can skip a number.
    const numbers = node.children.map((item) => {
      const start = item.position?.start.offset ?? 0;
      return Number.parseInt(source.slice(start, start + 9), 10);
    });
    return parts.map((part, index) => `${numbers[index]}. ${part}`).join("\n");
  }
  if (node.type === "tableRow") return parts.join(", ");
  const holdsLines = ["root", "blockquote", "list", "listItem", "table"].includes(node.type);
  return holdsLines ? parts.filter(Boolean).join("\n") : parts.join("");
}

/** The text without its Markdown signs, for a one-line preview, a notification or a screen reader. */
export function agentPlainText(markdown: string): string {
  if (!hasAgentMarkdown(markdown)) return markdown;
  try {
    const text = markdownWithoutEmbeds(markdown);
    return plainText(parse(text), splitLeadingBom(text)[1]);
  } catch {
    return markdown;
  }
}

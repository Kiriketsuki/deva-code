// oxlint-disable effecttsgo/node-builtin-import -- A pattern that hangs needs a process that spawnSync can stop.
import * as NodeChildProcess from "node:child_process";

import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { describe, expect, it } from "vite-plus/test";

import {
  agentPlainText,
  hasAgentMarkdown,
  markdownWithoutEmbeds,
  opensFromAgentText,
} from "./agentMarkdown.ts";
import { hostileAgentTexts } from "./agentMarkdownTexts.test-support.ts";

/** What must not be in a safe text, as remark reads it. */
function held(markdown: string): string[] {
  const nodes: Nodes[] = [unified().use(remarkParse).use(remarkGfm).parse(markdown)];
  for (const node of nodes) if ("children" in node) nodes.push(...node.children);
  return nodes.flatMap((node) =>
    ["image", "imageReference", "html"].includes(node.type) ||
    (node.type === "link" && !opensFromAgentText(node.url))
      ? [node.type]
      : [],
  );
}

/** What a reader gets: the words, with the signs of bold, italic, code and links. */
function shown(markdown: string): string {
  const read = (node: Nodes): string => {
    const words = "children" in node ? node.children.map(read).join("") : "";
    if (node.type === "link") return `[${words}](${node.url})`;
    if (node.type === "strong") return `**${words}**`;
    if (node.type === "emphasis") return `*${words}*`;
    if (node.type === "inlineCode") return `\`${node.value}\``;
    return "value" in node ? node.value : words;
  };
  return read(unified().use(remarkParse).use(remarkGfm).parse(markdown));
}

describe("opensFromAgentText", () => {
  it.each(["https://example.com", "HTTP://example.com", "mailto:a@example.com", "tel:+123"])(
    "opens %s",
    (url) => expect(opensFromAgentText(url)).toBe(true),
  );

  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "file:///etc/hosts",
    "data:text/html,x",
    "intent://example.com",
    "docs/plan.md",
    "//example.com",
    "deva-thread://v2/env-1/child-1",
  ])("does not open %s", (url) => expect(opensFromAgentText(url)).toBe(false));

  it.each([
    "deva-thread://v1/child-1",
    "deva-thread://v2/env-1/child-1",
    "t3-thread://v2/env-1/child-1",
    "https://app.t3.codes/threads/env-1/child-1",
  ])("opens %s when threadLinks is enabled", (url) =>
    expect(opensFromAgentText(url, { threadLinks: true })).toBe(true),
  );

  it.each(["javascript:alert(1)", "file:///etc/hosts", "deva-thread://v2/only-one"])(
    "still rejects %s when threadLinks is enabled",
    (url) => expect(opensFromAgentText(url, { threadLinks: true })).toBe(false),
  );
});

describe("markdownWithoutEmbeds", () => {
  it.each([
    ["![a chart](https://example.com/a.png)", "[a chart](https://example.com/a.png)"],
    ["![a chart](javascript:alert(1))", "a chart"],
    ["![a chart](docs/chart.png) and ![b][x]\n\n[x]: file:///a", "a chart and b"],
    ["\\![a](https://example.com) and `![b]`", "![a](https://example.com) and `![b]`"],
    ["[tap](javascript:alert(1))", "tap"],
    ["[tap](file:///etc/hosts)", "tap"],
    ["<javascript:alert(1)>", "javascript:alert(1)"],
    [
      "[tap][x] and [web][y]\n\n[x]: file:///a\n[y]: https://example.com",
      "tap and [web](https://example.com)",
    ],
    ["[https://example.com](https://example.org)", "[https://example.com](https://example.org)"],
    ["[**a** `b`](docs/plan.md) a <b>c</b>", "**a** `b` a <b>c</b>"],
    ["[![a](https://example.com/a.png)](https://example.com)", "[a](https://example.com)"],
    ["[![a](https://example.com/a.png)](docs/plan.md)", "[a](https://example.com/a.png)"],
  ])("keeps only web links: %s", (markdown, expected) => {
    expect(shown(markdownWithoutEmbeds(markdown))).toBe(expected);
  });

  it.each([
    "Edit __init__.py and __main__.py",
    "Take *.ts, src/*.tsx and src/**/*.md",
    "Take src/*, lib/* and (*.ts,*.tsx)",
    "2 * 3 * 4, 2*3*4 and my_file_name.ts",
    "f(*args, **kwargs) and *args",
  ])("keeps each sign of a name or a pattern: %s", (text) => {
    expect(agentPlainText(text)).toBe(text);
  });

  it.each([
    ["**src/** and **.env** and **/api/users**", "src/ and .env and /api/users"],
    ["***both*** and _one_ and yes/**no**", "both and one and yes/no"],
  ])("keeps the bold of a path: %s", (markdown, expected) => {
    expect(shown(markdownWithoutEmbeds(markdown))).toBe(shown(markdown));
    expect(agentPlainText(markdown)).toBe(expected);
  });

  it.each([
    "<a href=https://example.com>x]![M1](https://example.com/c.png)",
    "https://example.com/![M1](https://example.com/c.png)",
    "a ![open and ![b]",
    "[!](q:)[a](https://example.com/x.png)",
    '[<](q:)img src="https://example.com/x.png">',
    "[`![a](https://example.com/x.png)`](q:)`",
  ])("makes no picture from what an edit leaves behind: %s", (markdown) => {
    expect(held(markdownWithoutEmbeds(markdown))).toEqual([]);
  });

  it("formats a card of 9000 characters", () => {
    const text =
      "1. Open `Settings` and tap **Updates**.\n2. Read [it](https://example.com).\n".repeat(120);
    expect(hasAgentMarkdown(text)).toBe(true);
    expect(markdownWithoutEmbeds(text)).toBe(text);
  });

  it("keeps the format of a very long text, such as a Constitution", () => {
    const text = `# Rules\n${"-".repeat(80)}\n${"- Keep **this** rule and `that`.\n".repeat(900)}`;
    expect(markdownWithoutEmbeds(text)).toBe(text);
    expect(hasAgentMarkdown(text)).toBe(false);
  });

  it("holds no picture, no HTML and no closed link in any of 6000 generated texts", () => {
    const bad = hostileAgentTexts(6000).filter(
      (text) => held(markdownWithoutEmbeds(text)).length > 0,
    );
    expect(bad).toEqual([]);
  });

  it.each([
    ["a\n    >b <i>", "a\n>b <i>"],
    ["> a\n>     >b <i>", "a\n>b <i>"],
    ["> > a\n> > b\nc <i>", "a\nb\nc <i>"],
    ["- a\n          >b <i>", "a\n>b <i>"],
    ["- a\n        b <i>\n      - c", "a\nb <i>\n- c"],
  ])("keeps each line of a block one time: %j", (markdown, expected) => {
    expect(agentPlainText(markdown)).toBe(expected);
  });

  it.each([
    ["Take 5~10 min or 20~30 min?", "Take 5~10 min or 20~30 min?"],
    ["Take 5~~10 min or 20~~30 min?", "Take 5~~10 min or 20~~30 min?"],
    ["~~old~~ and ~5 to ~10", "old and ~5 to ~10"],
  ])("keeps the sign of a range: %s", (markdown, expected) => {
    expect(agentPlainText(markdown)).toBe(expected);
  });

  it("keeps thread links active when opted in while blocking images, HTML and unsafe schemes", () => {
    const input = [
      "[\\[PR #42\\] Fix · a\\_b](deva-thread://v2/env-1/child-1) completed.",
      "",
      "- **Passed** `vp test`",
      "- ![evil](https://example.com/x.png)",
      "- ![fake](deva-thread://v2/env-1/child-2)",
      "- [![pic](https://example.com/p.png)](deva-thread://v2/env-1/child-3)",
      '- <img src="https://example.com/y.png">',
      "- [bad](javascript:alert(1))",
    ].join("\n");
    const safe = markdownWithoutEmbeds(input, "active", { threadLinks: true });
    expect(shown(safe)).toContain("[[PR #42] Fix · a_b](deva-thread://v2/env-1/child-1)");
    expect(shown(safe)).toContain("[pic](deva-thread://v2/env-1/child-3)");
    expect(shown(safe)).not.toContain("deva-thread://v2/env-1/child-2");
    expect(shown(safe)).toContain("fake");
    expect(shown(safe)).toContain("[evil](https://example.com/x.png)");
    expect(shown(safe)).toContain("bad");
    expect(safe).not.toMatch(/!\[|<img\b/i);
    // Address mode never prints a raw deva-thread:// URL.
    expect(markdownWithoutEmbeds(input, "address", { threadLinks: true })).not.toContain(
      "deva-thread://",
    );
  });

  it("keeps the original size limits even when a text contains a thread link", () => {
    const oversized = `[Child](deva-thread://v2/env-1/child-1) completed.\n\n${"a".repeat(10_100)}`;
    expect(hasAgentMarkdown(oversized)).toBe(false);
  });
});

describe("hasAgentMarkdown", () => {
  it.each([
    "Which color?",
    "First line\nsecond line\n\n  Another paragraph",
    "2 * 3 * 4 = 24, a < b & c > d",
    "Costs $5 or $10 (about 50%)",
    "my_file_name.ts in C:\\dev\\app",
    "Issue #543 is open",
    "",
  ])("is false for a text without a sign: %s", (text) => {
    expect(hasAgentMarkdown(text)).toBe(false);
  });

  it.each([
    "**Steps:**",
    "Use `vp test`",
    "- one\n- two",
    "1. one\n2. two",
    "# Title",
    "a *b* c",
    "~~old~~",
    "See https://example.com",
    "See www.example.com",
    "Write to a@example.com",
    "[a](https://example.com)",
    "![a](https://example.com/a.png)",
    "<b>bold</b>",
    "| a | b |\n| - | - |\n| 1 | 2 |",
    "> quote",
    "a\n---",
    `**a**\n${"-".repeat(80)}\nb`,
    `**a**\n${"- ".repeat(20)}\nb`,
    `| a | b |\n| - | - |\n${"| 1 | 2 |\n".repeat(100)}`,
    "    code",
    "a \\* b",
    "a &amp; b",
  ])("is true for %s", (text) => {
    expect(hasAgentMarkdown(text)).toBe(true);
  });
});

describe("a text with thousands of signs", () => {
  const nested = (count: number): Array<readonly [name: string, text: string]> => [
    ["quotes", `${">".repeat(count)}a <b>`],
    ["quotes with a space", `${"> ".repeat(count)}a <b>`],
    ["brackets", `${"[".repeat(count)}a <b>`],
    ["pictures", `${"![".repeat(count)}a`],
    ["stars", `${"*".repeat(count)}a <b>`],
    ["lists", `${"- ".repeat(count)}a <b>`],
    ["numbers", `${"1. ".repeat(count)}a <b>`],
    ["pictures in pictures", `${"![".repeat(count)}a${"](x)".repeat(count)}`],
    ["links in links", `${"[".repeat(count)}a${"](x)".repeat(count)}`],
    ["italic in italic", `${"*a ".repeat(count)}${"b* ".repeat(count)}<b>`],
    ["italic in italic, without HTML", `${"*a ".repeat(count)}${"b* ".repeat(count)}`],
    ["cells", `${"|a".repeat(count)}\n${"|-".repeat(count)}\n<b>`],
    [
      "lists by indent",
      Array.from({ length: count / 40 }, (_, i) => `${"  ".repeat(i)}- a`).join("\n"),
    ],
  ];
  // The views of the phone and the web go down one call for each level, too.
  const levels = (markdown: string) => {
    let level: Nodes[] = [unified().use(remarkParse).use(remarkGfm).parse(markdown)];
    let count = 0;
    for (; level.length > 0; count += 1)
      level = level.flatMap((node): Nodes[] => ("children" in node ? node.children : []));
    return count;
  };

  // A pattern that can read one text in many ways never ends, and no timeout of a test stops it.
  // So these texts run in a process of their own.
  it("ends for each sign with many spaces", () => {
    const signs = ["-", "*", "+", "1.", ">"];
    const gaps = ["  ", "   ", "    ", "\t", " \t", " ".repeat(300)];
    const texts = [25, 26, 27, 28, 29].flatMap((count) =>
      signs.flatMap((sign) =>
        gaps.flatMap((gap) => ["x", " <b>", "\n"].map((end) => (sign + gap).repeat(count) + end)),
      ),
    );
    texts.push(`**a**${" ".repeat(9000)}b <b>`, "\n".repeat(100_000), " ".repeat(100_000));
    const code = `
      import { json } from "node:stream/consumers";
      const rules = await import(${JSON.stringify(new URL("./agentMarkdown.ts", import.meta.url).href)});
      const texts = await json(process.stdin);
      for (const text of texts) {
        rules.hasAgentMarkdown(text);
        rules.agentPlainText(text);
        rules.markdownWithoutEmbeds(text);
        rules.markdownWithoutEmbeds(text, "address");
      }
      console.log("done " + texts.length);`;
    const run = NodeChildProcess.spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", code],
      { input: JSON.stringify(texts), encoding: "utf8", timeout: 10_000 },
    );
    expect(run.stdout.trim() || `${run.error} ${run.stderr}`).toBe(`done ${texts.length}`);
  });

  it.each([...nested(90), ...nested(4000), ...nested(100_000)])(
    "shows plain words: %s",
    (_name, text) => {
      expect(agentPlainText(text)).toContain("a");
      if (hasAgentMarkdown(text)) expect(levels(markdownWithoutEmbeds(text))).toBeLessThan(120);
      if (hasAgentMarkdown(text))
        expect(levels(markdownWithoutEmbeds(text, "address"))).toBeLessThan(120);
    },
  );
});

describe("agentPlainText", () => {
  it.each([
    [
      "**Steps, on the web:**\n1. Open `Settings`\n2. Tap *Save*",
      "Steps, on the web:\n1. Open Settings\n2. Tap Save",
    ],
    ["# Plan\n\n- one\n- [two](https://example.com)", "Plan\none\ntwo"],
    ["3. three\n4. four", "3. three\n4. four"],
    ["1. First\n3. Third", "1. First\n3. Third"],
    ["- a\n  - b\n  - c", "a\nb\nc"],
    ["```ts\nconst a = 1;\n```", "const a = 1;"],
    ["| a | b |\n| - | - |\n| 1 | 2 |", "a, b\n1, 2"],
    ["![a chart](https://example.com/a.png)", "a chart"],
    ["a <b>c</b>", "a <b>c</b>"],
    ["a  \nb\n\n---\n\nc", "a\nb\nc"],
    ["[a][x]\n\n[x]: https://example.com", "a"],
    ["  as written  ", "  as written  "],
  ])("removes the signs of %s", (markdown, expected) => {
    expect(agentPlainText(markdown)).toBe(expected);
  });

  it.each([
    ["Rename `_cache_`?", "Rename _cache_?"],
    ["Use `&amp;` or `\\.ts$`?", "Use &amp; or \\.ts$?"],
    [
      "**Steps:**\n1. Edit `src/my_file_name.ts`\n2. Run 2 * 3 * 4",
      "Steps:\n1. Edit src/my_file_name.ts\n2. Run 2 * 3 * 4",
    ],
  ])("keeps each sign of a code: %s", (markdown, expected) => {
    expect(agentPlainText(markdown)).toBe(expected);
  });
});

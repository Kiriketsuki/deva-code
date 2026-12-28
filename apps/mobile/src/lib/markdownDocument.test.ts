import { describe, expect, it } from "vite-plus/test";

import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import {
  markdownForNativeRendering,
  markdownWithoutEmbeds,
  parseMarkdownDocument,
} from "./markdownDocument";
const render = (markdown: string) =>
  markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);

describe("bare URLs", () => {
  it.each([
    [
      "参考链接：https://github.com/pingdotgg/t3code",
      "参考链接：<https://github.com/pingdotgg/t3code>",
    ],
    [
      "详见 https://github.com/pingdotgg/t3code，这里有说明",
      "详见 <https://github.com/pingdotgg/t3code>，这里有说明",
    ],
    [
      "Preview: https://demo--app.example.xyz/path.",
      "Preview: <https://demo--app.example.xyz/path>.",
    ],
    [
      "| Link | Status |\n| --- | --- |\n| https://demo--app.example.xyz|live|",
      "| Link | Status |\n| --- | --- |\n| <https://demo--app.example.xyz>|live|",
    ],
    ["Siehe https://de.example.org/wiki/Straße.", "Siehe <https://de.example.org/wiki/Straße>."],
    [
      "Log in at https://example.xyz/login?next=/repos/3 now",
      "Log in at <https://example.xyz/login?next=/repos/3> now",
    ],
    ["See **https://example.xyz/glob/*.ts**", "See **<https://example.xyz/glob/*.ts>**"],
    ["See https://example.xyz/price/$5 now", "See <https://example.xyz/price/$5> now"],
    ["参考链接：https://example.xyz/price/$5 。", "参考链接：<https://example.xyz/price/$5> 。"],
    [
      "Costs $5 to $10, see https://example.xyz/price/$5 now",
      "Costs $5 to $10, see <https://example.xyz/price/$5> now",
    ],
    [
      'Use URL="https://demo--app.example.xyz/path"',
      'Use URL="<https://demo--app.example.xyz/path>"',
    ],
  ])("are wrapped for the native renderer: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it.each([
    "参考：<https://example.com>",
    "[demo](https://demo--app.example.xyz) and `https://demo--app.example.xyz`",
    '<img src="https://example.xyz/a.png?a=',
    "Between $a$ and https://example.xyz/$b$",
  ])("are left alone in links, code, HTML attributes and math: %s", (markdown) => {
    expect(render(markdown)).toBe(markdown);
  });
});

describe("ruby annotations", () => {
  it("keep readings apart from their base text when the markup has no rp", () => {
    expect(render("お<ruby>茶<rt>ちゃ</rt></ruby>を<ruby>飲<rt>の</rt></ruby>みます")).toBe(
      "お茶 (ちゃ) を飲 (の) みます",
    );
  });
});

describe("ruby annotations inside emphasis", () => {
  it.each([
    ["**<ruby>茶<rt>ちゃ</rt></ruby>**を", "**茶 (ちゃ)​**を"],
    ["~~<ruby>茶<rt>ちゃ</rt></ruby>~~", "~~茶 (ちゃ)​~~"],
  ])("keep the closing delimiter able to close: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });
});

// Rules can come from an agent, so an image in them must not send a request by itself.
describe("text without embeds", () => {
  it.each([
    ["![a](https://example.com/a.png)", "[a](<https://example.com/a.png>)"],
    ["![](https://example.com/a.png)", null],
    ["!![a](https://example.com/a.png)", "\\![a](<https://example.com/a.png>)"],
    ["![a][r]\n\n[r]: https://example.com/a.png", "[a][r]\n\n[r]: https://example.com/a.png"],
    ["[![a](https://example.com/a.png)](https://example.com)", "[a](https://example.com)"],
    ["- | a |\n  | - |\n  | ![a](https://example.com/a.png) |", null],
    ['<img src="https://example.com/a.png">', null],
    ["<div>\n\n![a](https://example.com/a.png)\n\n</div>", null],
    ["<div>![a](https://example.com/a.png)</div>", null],
    ['> <video src="https://example.com/a.mp4"></video>', null],
  ])("holds no image and no HTML: %s", (markdown, expected) => {
    const result = markdownWithoutEmbeds(markdown);
    if (expected !== null) expect(result).toBe(expected);
    expect(JSON.stringify(parseMarkdownDocument(result))).not.toMatch(
      /"type":"(?:image|imageReference|html)"/,
    );
  });

  it("shows raw HTML as the text that the author wrote", () => {
    const tree = parseMarkdownDocument(
      markdownWithoutEmbeds("a <b class='x'>b</b>\n\n<!-- # c -->\n---"),
    );
    expect(tree.children.map((node) => node.type)).toEqual([
      "paragraph",
      "paragraph",
      "thematicBreak",
    ]);
    expect(tree.children[0]).toMatchObject({ children: [{ value: "a <b class='x'>b</b>" }] });
    expect(tree.children[1]).toMatchObject({ children: [{ value: "<!-- # c -->" }] });
  });

  it.each([
    [
      "[the **plan**](docs/plan.md) and [a](https://example.com)",
      "the **plan** and [a](https://example.com)",
    ],
    ["[![a](https://example.com/a.png)](docs/plan.md)", "[a](<https://example.com/a.png>)"],
    ["`src/main.ts:4` and /home/sample/main.ts", "`src/main.ts:4` and /home/sample/main.ts"],
  ])("shows a file without a link, because this view cannot open it: %s", (markdown, expected) => {
    expect(markdownForNativeRendering(markdownWithoutEmbeds(markdown))).toBe(expected);
  });

  it("leaves code and plain text as written", () => {
    const markdown = "1 < 2 and `![a](b)`\n\n```html\n<img src='x'>\n```";
    expect(markdownWithoutEmbeds(markdown)).toBe(markdown);
  });
});

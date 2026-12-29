import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { blocks, blocksWithThreads, line } from "./CardText";

// These texts skip the shared rules, so only the renderers of the web protect the page.
it.each([
  { text: "![a](https://e.example/x.png)", shown: "a" },
  { text: "![a](deva-thread://v2/env-1/child-1)", shown: "a" },
  { text: "[!](q:)[a](https://e.example/x.png)", shown: "a", link: true },
  { text: '<img src="https://e.example/x.png">', shown: "&lt;img src=" },
  { text: '[<](q:)img src="https://e.example/x.png">', shown: "&lt;img src=", link: true },
  { text: "<a href=https://e.example>x]![a](https://e.example/x.png)", shown: "a", link: true },
  { text: "<form><button>Approve</button></form>", shown: "&lt;button&gt;Approve" },
  { text: "<script>alert(1)</script>", shown: "&lt;script&gt;" },
  { text: "[run](javascript:alert(1))", shown: "run" },
  { text: "- [x] Recommended", shown: "Recommended" },
  { text: "Between 5~10 and 7~12", shown: "Between 5~10 and 7~12" },
])("draws no picture, HTML or control when the shared rules miss it: $text", (row) => {
  // A link of `blocks` needs the router, so those rows check only `line`.
  for (const renderer of row.link ? [line] : [line, blocks, blocksWithThreads]) {
    const html = renderToStaticMarkup(renderer.element(renderer.parse(row.text)));
    expect(html).toContain(row.shown);
    expect(html).not.toMatch(/<(?:img|input|script|form|button|iframe|style|svg|a)\b/i);
  }
});

it("renders a thread link as plain label text when no thread context is present", () => {
  const html = renderToStaticMarkup(
    blocksWithThreads.element(
      blocksWithThreads.parse("[Build: Parser Fix](deva-thread://v2/env-1/child-1) completed."),
    ),
  );
  expect(html).toContain("Build: Parser Fix");
  expect(html).toContain("completed.");
  expect(html).not.toContain("deva-thread://");
  expect(html).not.toMatch(/<a\b/i);
});

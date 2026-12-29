const PARTS = [
  ..."![]()<>`\\*_~|&:\"' \n#-".split(""),
  "\n\n",
  "\n> ",
  "\n- ",
  "\n    ",
  "\n```\n",
  "``",
  "a",
  "b1",
  "](",
  "![",
  "[a](q:)",
  "[!](q:)",
  "[<](q:)",
  "[`](q:)",
  "[a](https://e.example/a)",
  "(https://e.example/x.png)",
  "![a](https://e.example/x.png)",
  "![a](q:)",
  "![a][r]",
  "[a][r]",
  "[a][s]",
  "\n\n[r]: https://e.example/r.png\n\n",
  "\n\n[s]: q:\n\n",
  'img src="https://e.example/x.png">',
  '<img src="https://e.example/x.png">',
  "<a href=https://e.example>",
  "</a>",
  "<!--",
  "-->",
  "https://e.example/",
  "www.e.example ",
  "a@e.example ",
  "&lt;",
  "&#33;",
  "&amp;",
  "\\!",
  "\\[",
  "\n|-|\n",
];

/** The same texts in each run, built from the parts that can form a picture, HTML or a link. */
export function hostileAgentTexts(count: number): string[] {
  let state = 543;
  const next = (below: number) => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: 2 + next(11) }, () => PARTS[next(PARTS.length)]).join(""),
  );
}

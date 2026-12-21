import { expect, it } from "vite-plus/test";
import { compactionPresentation } from "./compactionPresentation";

it("only exposes a compaction summary and savings after completion", () => {
  const input = { label: "Context compaction failed", locale: "en", active: false };
  const counts = { beforeTokenCount: 500, afterTokenCount: 100 };
  expect(
    compactionPresentation({ ...input, active: true, item: { status: "running", ...counts } }),
  ).toMatchObject({
    label: "Compacting context...",
    expandable: false,
    tokens: null,
  });
  expect(
    compactionPresentation({
      ...input,
      item: { status: "failed", summary: "No space", ...counts },
    }),
  ).toMatchObject({
    label: "Context compaction failed · No space",
    expandable: false,
    tokens: null,
  });
  expect(
    compactionPresentation({
      ...input,
      item: { status: "completed", summary: " Current plan ", ...counts },
    }),
  ).toMatchObject({
    label: "Context compacted",
    expandable: true,
    summary: "Current plan",
    tokens: { before: "500", after: "100" },
  });
});

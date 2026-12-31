import { expect, it } from "@effect/vitest";
import { botPage } from "./botPage.ts";

it.each([
  ["directory", 25, 16],
  ["inbox", 25, 16],
  ["activity", 25, 16],
  ["memory", 20, 12],
] as const)("resumes %s at the first omitted row under both wire limits", (kind, limit, kib) => {
  const memory = kind === "memory";
  const rows = Array.from({ length: 53 }, (_, index) => ({
    index,
    name: "界".repeat(42),
    label: "漢".repeat(210) + '"'.repeat(44),
  }));
  const cursor = (n: number) => "c".repeat(200) + "." + String(n);
  const page = botPage(99, rows, false, cursor, memory);
  expect(page.items.length).toBeLessThan(limit);
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(kib * 1024);
  const next = page.items.length + 1;
  expect(
    Buffer.byteLength(
      JSON.stringify({ sequence: 99, items: rows.slice(0, next), nextCursor: cursor(next) }),
    ),
  ).toBeGreaterThan(kib * 1024);
  expect(page.nextCursor).toBe(cursor(next - 1));
  const small = botPage(
    99,
    rows.map((row) => row.index),
    false,
    cursor,
    memory,
  );
  expect(small.items).toHaveLength(limit);
  expect(small.nextCursor).toBe(cursor(limit));
  const all: number[] = [];
  while (all.length < rows.length) {
    const part = botPage(99, rows.slice(all.length), false, cursor, memory);
    expect(part.items.length).toBeGreaterThan(0);
    all.push(...part.items.map((row) => row.index));
  }
  expect(all).toEqual(rows.map((row) => row.index));
});

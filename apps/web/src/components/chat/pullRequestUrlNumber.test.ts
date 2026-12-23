import { describe, expect, it } from "vite-plus/test";

import { pullRequestNumberFromUrl } from "./pullRequestUrlNumber";

describe("pullRequestNumberFromUrl", () => {
  it.each([
    ["https://github.com/acme/web/pull/1842", "1842"],
    ["https://github.com/acme/web/pull/1842/", "1842"],
    ["https://github.com/acme/web/pull/1842?diff=split#files", "1842"],
    ["https://github.com/acme/web/pull/007", "007"],
    ["https://github.com/acme/web/pull/1842/files", null],
    ["https://github.com/acme/web/pull/new", null],
    ["https://github.com/acme/web/pull/1842abc", null],
    ["https://github.com/acme/web/pull/1234567890123", null],
    ["https://12345", null],
    ["not a url 42", null],
    ["", null],
  ])("reads %j as %j", (url, expected) => {
    expect(pullRequestNumberFromUrl(url)).toBe(expected);
  });
});

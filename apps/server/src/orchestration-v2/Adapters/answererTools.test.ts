import { expect, it } from "@effect/vitest";
import { isAnswererCommand, isAnswererLookup } from "./answererTools.ts";

it("permits web lookups and selected git and GitHub reads", () => {
  expect(isAnswererLookup("WebSearch", {})).toBe(true);
  expect(isAnswererLookup("WebFetch", {})).toBe(true);
  for (const command of [
    "git status -sb",
    "git log --oneline -n 5",
    "git diff --staged -- src/file.ts",
    "git show HEAD:src/file.ts",
    "git blame -L 1,20 src/file.ts",
    "git branch --list",
    "git rev-parse --short HEAD",
    "git ls-files",
    "gh pr view 111 --json title,body",
    "gh pr diff 111",
    "gh pr list --state open",
    "gh pr checks 111",
    "gh issue view 111 -R owner/repo",
    "gh issue list",
  ])
    expect(isAnswererLookup("Bash", { command }), command).toBe(true);
});

it("rejects shell syntax, write flags, other subcommands and malformed inputs", () => {
  for (const command of [
    "git branch new",
    "git branch --list -D main",
    "git branch --list --set-upstream-to=origin/main",
    "git -c core.pager=evil log",
    "git diff --output=x",
    "git log --out=x",
    "git show -o x",
    "git diff -ox",
    "git diff --ext-diff",
    "git log --textconv",
    "git status --porcelain;touch x",
    "git log && echo x",
    "git diff | sh",
    "git diff > file",
    "git status <file",
    "git log `echo x`",
    "git log $(echo x)",
    "git status\nrm x",
    "git status\rwhoami",
    "git status &",
    "git diff \\--output=x",
    "git log $FLAGS",
    "gh api repos/foo",
    "gh pr checkout 1",
    "gh pr view 2 --web",
    "gh issue close 1",
    "git reset",
    "bash -c git",
    "git",
    "",
  ])
    expect(isAnswererCommand(command), command).toBe(false);
  expect(isAnswererLookup("Bash", {})).toBe(false);
  expect(isAnswererLookup("Bash", { command: ["git status"] })).toBe(false);
  expect(isAnswererLookup("PowerShell", { command: "git status" })).toBe(false);
});

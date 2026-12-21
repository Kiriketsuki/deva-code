import * as NodePath from "@effect/platform-node/NodePath";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { answererReadPath, isAnswererCommand, isAnswererLookup } from "./answererTools.ts";

it("permits web lookups and selected git and GitHub reads", () => {
  expect(isAnswererLookup("WebSearch", {})).toBe(true);
  expect(isAnswererLookup("WebFetch", {})).toBe(true);
  for (const command of [
    "git status -sb",
    "git log --oneline -n 5",
    "git log origin/main..HEAD",
    "git diff a...b",
    "git diff HEAD~2 HEAD^ -- src/dir/file.ts",
    "git diff --staged -- src/file.ts",
    "git show HEAD:src/file.ts",
    "git show main",
    "git ls-files src/dir/file.ts",
    "git ls-files -- -file.ts",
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

it("rejects shell syntax, outside paths, write flags, other subcommands and malformed inputs", () => {
  for (const command of [
    "git branch new",
    "git branch --list -D main",
    "git branch --list --set-upstream-to=origin/main",
    "git -c core.pager=evil log",
    "git diff -p /dev/null C:/Users/x/.ssh/id_ed25519",
    "git diff /dev/null ~/.config/gh/hosts.yml",
    "git diff C:/Windows/win.ini C:/Windows/system.ini",
    "git show HEAD:../x",
    "git log -- ../x",
    "git blame /etc/passwd",
    "git ls-files ~",
    "git ls-files c:other",
    "git status src/../file",
    "git branch --list ..",
    "git rev-parse src\\file",
    "git diff -- src/file.ts -dir/../../x",
    "git diff --output=x",
    "git diff ^--output=x",
    "git diff ^^^-ox",
    "gh pr view 2 ^--web",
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

it.effect("limits Answerer reads and search roots to the worktree", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const cwd = "/work/repo";
    const read = (file_path: unknown) => answererReadPath(path, cwd, "Read", { file_path });
    expect(read("src/file")).toBe("/work/repo/src/file");
    expect(read("/work/repo/file")).toBe("/work/repo/file");
    expect(read("src/../file")).toBeDefined();
    for (const target of [
      "../file",
      "/work/repo-other/file",
      "/etc/passwd",
      "~/.config/gh/hosts.yml",
      "C:\\other\\file",
      null,
    ]) {
      expect(read(target)).toBeUndefined();
    }
    for (const tool of ["Glob", "Grep"]) {
      expect(answererReadPath(path, cwd, tool, {})).toBe(cwd);
      expect(answererReadPath(path, cwd, tool, { path: "../" })).toBeUndefined();
    }
    const glob = (pattern: string) => answererReadPath(path, cwd, "Glob", { pattern });
    expect(glob("src/**/*.ts")).toBe(cwd);
    for (const pattern of ["../**", "{..,x}/*", "{..,x}/{..,x}/*", "..", "src/..", "a{", "b}"]) {
      expect(glob(pattern), pattern).toBeUndefined();
    }
  }).pipe(Effect.provide(NodePath.layerPosix)),
);

it.effect("checks drive letters and mixed Windows separators for Answerer reads", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const read = (file_path: string) =>
      answererReadPath(path, "C:\\work\\repo", "Read", { file_path });
    expect(read("c:/WORK/repo\\file")).toBeDefined();
    expect(read("D:/work/repo/file")).toBeUndefined();
    expect(read("C:other")).toBeUndefined();
    expect(read("src/..\\..\\file")).toBeUndefined();
    expect(read("\\\\server\\share\\file")).toBeUndefined();
  }).pipe(Effect.provide(NodePath.layerWin32)),
);

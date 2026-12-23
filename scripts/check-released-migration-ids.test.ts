// oxlint-disable effecttsgo/node-builtin-import -- runs the script with bash and a fake git, gh and node in a temp folder
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";

const BASE_SHA = "a".repeat(40);

// Each fake logs its calls. A commit is always missing, so the script must fetch it.
const FAKES = {
  git: String.raw`#!/usr/bin/env bash
echo "git $*" >> state/calls.log
case "$1" in
  ls-remote) printf '%s\trefs/tags/v1.0.0\n' "$BASE_SHA"; exit 0 ;;
  cat-file) exit 1 ;;
  rev-parse) [[ "$2" == --is-shallow-repository ]] && { cat state/shallow; exit 0; } ;;
  fetch) exit 0 ;;
esac
echo "fake git: unexpected call: $*" >&2
exit 3
`,
  gh: String.raw`#!/usr/bin/env bash
echo "gh $*" >> state/calls.log
echo v1.0.0
`,
  node: String.raw`#!/usr/bin/env bash
echo "node $*" >> state/calls.log
[[ " $* " == *" --release-tags "* ]] && echo "$BASE_SHA"
exit 0
`,
};

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) NodeFS.rmSync(root, { recursive: true, force: true });
});

const runScript = (shallow: boolean) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "released-ids-"));
  roots.push(root);
  const bin = NodePath.join(root, "bin");
  const state = NodePath.join(root, "state");
  for (const dir of [bin, state]) NodeFS.mkdirSync(dir);
  for (const [name, body] of Object.entries(FAKES)) {
    NodeFS.writeFileSync(NodePath.join(bin, name), body, { mode: 0o755 });
  }
  NodeFS.writeFileSync(NodePath.join(state, "shallow"), shallow ? "true\n" : "false\n");
  NodeFS.copyFileSync(
    NodePath.join(import.meta.dirname, "check-released-migration-ids.sh"),
    NodePath.join(root, "check.sh"),
  );
  const result = NodeChildProcess.spawnSync(
    "bash",
    [
      "-c",
      `export PATH="$PWD/bin:$PATH"; for tool in git gh node; do [[ "$(command -v $tool)" == "$PWD/bin/$tool" ]] || exit 99; done; bash check.sh`,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, BASE_SHA, GITHUB_REPOSITORY: "owner/repo", RUNNER_TEMP: root },
    },
  );
  const calls = NodeFS.readFileSync(NodePath.join(state, "calls.log"), "utf8")
    .split("\n")
    .filter(Boolean);
  return { status: result.status, output: result.stderr + result.stdout, calls };
};

describe("check-released-migration-ids.sh", () => {
  it("fetches a missing commit with its history in a full clone", () => {
    const result = runScript(false);
    assert.strictEqual(result.status, 0, result.output);
    const fetches = result.calls.filter((call) => call.startsWith("git fetch"));
    assert.deepStrictEqual(fetches, [`git fetch --no-tags origin ${BASE_SHA}`]);
    assert.isFalse(result.calls.some((call) => call.includes("--depth")));
    assert.isTrue(result.calls.some((call) => call.includes("--released-base")));
  });

  it("fetches a missing commit at depth 1 in a shallow clone", () => {
    const result = runScript(true);
    assert.strictEqual(result.status, 0, result.output);
    const fetches = result.calls.filter((call) => call.startsWith("git fetch"));
    assert.deepStrictEqual(fetches, [`git fetch --no-tags --depth=1 origin ${BASE_SHA}`]);
  });
});

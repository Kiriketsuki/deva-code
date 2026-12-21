// oxlint-disable effecttsgo/node-builtin-import -- runs the publish step with bash and a fake gh in a temp folder
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";

const RUN_SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

const workflow = NodeFS.readFileSync(
  NodePath.join(import.meta.dirname, "..", ".github", "workflows", "build-platforms.yml"),
  "utf8",
);

// The run block of the "Publish GitHub Release" step, without its YAML indent.
const publishScript = (() => {
  const step = workflow.indexOf("      - name: Publish GitHub Release\n");
  const run = workflow.indexOf("        run: |\n", step) + "        run: |\n".length;
  const lines: string[] = [];
  for (const line of workflow.slice(run).split("\n")) {
    if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
    lines.push(line.slice(10));
  }
  return lines.join("\n");
})();

// The fake gh keeps the tag and the release in files, and logs each call it gets.
const FAKE_GH = String.raw`#!/usr/bin/env bash
state="$FAKE_GH_STATE"
echo "$*" >> "$state/calls.log"
case "$1 $2" in
  "api repos/"*)
    case "$2" in
      */git/matching-refs/tags/*) [[ -f "$state/tag" ]] && cat "$state/tag"; exit 0 ;;
      */git/tags/*) cat "$state/annotated"; exit 0 ;;
    esac ;;
  "api --method")
    [[ -f "$state/post-fails" ]] && { echo "HTTP 422" >&2; exit 1; }
    sha="$(sed -n 's/^sha=//p' <<< "$(printf '%s\n' "$@")")"
    echo "commit $(cat "$state/post-writes" 2>/dev/null || echo "$sha")" > "$state/tag"
    exit 0 ;;
  "release view")
    [[ -f "$state/view-error" ]] && { echo "HTTP 502" >&2; exit 1; }
    [[ -f "$state/release" ]] || { echo "release not found" >&2; exit 1; }
    if [[ " $* " == *" assets "* ]]; then
      [[ -f "$state/assets" ]] && awk -v OFS='\t' '{print $1, ($3 == "" ? "uploaded" : $3), ($4 == "" ? 1 : $4)}' "$state/assets"
      exit 0
    fi
    cat "$state/release"; exit 0 ;;
  "release create") echo true > "$state/release"; exit 0 ;;
  "release upload")
    # Like gh, --clobber deletes each same-name asset before the upload starts.
    shift 3
    clobber=false
    for file in "$@"; do [[ "$file" == --clobber ]] && clobber=true; done
    for file in "$@"; do
      [[ "$file" == --clobber ]] && continue
      name="$(basename "$file")"
      if [[ -f "$state/assets" ]] && awk -v n="$name" '$1 == n {f = 1} END {exit !f}' "$state/assets"; then
        $clobber || { echo "HTTP 422 already_exists" >&2; exit 1; }
        awk -v n="$name" '$1 != n' "$state/assets" > "$state/assets.new"
        mv "$state/assets.new" "$state/assets"
      fi
    done
    [[ -f "$state/upload-fails" ]] && exit 1
    for file in "$@"; do
      [[ "$file" == --clobber ]] || echo "$(basename "$file") new" >> "$state/assets"
    done
    exit 0 ;;
  "release edit") echo false > "$state/release"; exit 0 ;;
esac
echo "fake gh: unexpected call: $*" >&2
exit 3
`;

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) NodeFS.rmSync(root, { recursive: true, force: true });
});

interface Scenario {
  readonly tag?: string;
  readonly release?: "true" | "false";
  readonly flags?: ReadonlyArray<"post-fails" | "view-error" | "upload-fails">;
  readonly postWrites?: string;
  readonly annotated?: string;
  readonly assets?: string;
  readonly event?: "release" | "workflow_dispatch";
}

const setUp = (scenario: Scenario) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "publish-step-"));
  roots.push(root);
  const state = NodePath.join(root, "state");
  const bin = NodePath.join(root, "bin");
  const assets = NodePath.join(root, "release-assets");
  for (const dir of [state, bin, assets]) NodeFS.mkdirSync(dir);
  NodeFS.writeFileSync(NodePath.join(bin, "gh"), FAKE_GH, { mode: 0o755 });
  NodeFS.writeFileSync(NodePath.join(assets, "latest.yml"), "version: 1.0.0\n");
  NodeFS.writeFileSync(NodePath.join(root, "step.sh"), publishScript);
  if (scenario.tag) NodeFS.writeFileSync(NodePath.join(state, "tag"), scenario.tag);
  if (scenario.release) NodeFS.writeFileSync(NodePath.join(state, "release"), scenario.release);
  if (scenario.postWrites)
    NodeFS.writeFileSync(NodePath.join(state, "post-writes"), scenario.postWrites);
  if (scenario.annotated)
    NodeFS.writeFileSync(NodePath.join(state, "annotated"), scenario.annotated);
  if (scenario.assets) NodeFS.writeFileSync(NodePath.join(state, "assets"), scenario.assets);
  for (const flag of scenario.flags ?? []) NodeFS.writeFileSync(NodePath.join(state, flag), "");
  return { root, state, bin, event: scenario.event ?? "workflow_dispatch" };
};

const runStep = (env: ReturnType<typeof setUp>) => {
  const result = NodeChildProcess.spawnSync(
    "bash",
    [
      "-c",
      `export PATH="$PWD/bin:$PATH"; [[ "$(command -v gh)" == "$PWD/bin/gh" ]] || exit 99; bash step.sh`,
    ],
    {
      cwd: env.root,
      encoding: "utf8",
      env: {
        ...process.env,
        FAKE_GH_STATE: "state",
        // The fake gh must answer every call. A wrong PATH fails with 99 and no token.
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        GITHUB_REPOSITORY: "owner/repo",
        TAG: "v1.0.0",
        RUN_SHA,
        EVENT_NAME: env.event,
      },
    },
  );
  const read = (name: string) => {
    const file = NodePath.join(env.state, name);
    return NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8").trim() : "";
  };
  const calls = read("calls.log").split("\n").filter(Boolean);
  const verbs = calls.map((call) =>
    call.startsWith("api --method POST") ? "create-tag" : call.split(" ").slice(0, 2).join(" "),
  );
  return {
    status: result.status,
    stderr: result.stderr + result.stdout,
    calls,
    verbs,
    release: read("release"),
    assets: read("assets"),
  };
};

const isPublic = (release: string) => release === "false";

describe("publish-release step", () => {
  it("makes the tag, proves it, uploads to a draft and then publishes", () => {
    const result = runStep(setUp({}));
    assert.strictEqual(result.status, 0, result.stderr);
    const order = result.verbs.filter((verb) => !verb.startsWith("api repos/"));
    assert.deepStrictEqual(order, [
      "create-tag",
      "release view",
      "release create",
      "release upload",
      "release edit",
    ]);
    assert.isTrue(isPublic(result.release));
    assert.include(
      result.calls.find((call) => call.startsWith("release upload")),
      "--clobber",
    );
  });

  it("stops before any release when the tag names another commit", () => {
    const result = runStep(setUp({ tag: `commit ${OTHER_SHA}` }));
    assert.strictEqual(result.status, 1);
    assert.match(
      result.stderr,
      /names b{40}, but this run built a{40}\. The job published nothing\./,
    );
    assert.deepStrictEqual(
      result.verbs.filter((verb) => verb.startsWith("release") || verb === "create-tag"),
      [],
    );
  });

  it("stops before any release when an annotated tag names another commit", () => {
    const result = runStep(setUp({ tag: `tag ${"c".repeat(40)}`, annotated: OTHER_SHA }));
    assert.strictEqual(result.status, 1);
    assert.isFalse(result.verbs.some((verb) => verb.startsWith("release")));
  });

  it("stops before any release when the new tag does not name the commit of the run", () => {
    for (const scenario of [{ postWrites: OTHER_SHA }, { flags: ["post-fails"] as const }]) {
      const result = runStep(setUp(scenario));
      assert.strictEqual(result.status, 1);
      assert.isFalse(result.verbs.some((verb) => verb.startsWith("release")));
    }
  });

  it("keeps the release a draft when the upload fails, and a rerun publishes it", () => {
    const env = setUp({ flags: ["upload-fails"] });
    const failed = runStep(env);
    assert.strictEqual(failed.status, 1);
    assert.strictEqual(failed.release, "true");
    assert.notInclude(failed.verbs, "release edit");

    NodeFS.rmSync(NodePath.join(env.state, "upload-fails"));
    NodeFS.rmSync(NodePath.join(env.state, "calls.log"));
    const rerun = runStep(env);
    assert.strictEqual(rerun.status, 0, rerun.stderr);
    assert.notInclude(rerun.verbs, "create-tag");
    assert.notInclude(rerun.verbs, "release create");
    assert.includeMembers(rerun.verbs, ["release upload", "release edit"]);
    assert.isTrue(isPublic(rerun.release));
  });

  it("continues on a rerun after a failure that left a tag with no release", () => {
    const result = runStep(setUp({ tag: `commit ${RUN_SHA}` }));
    assert.strictEqual(result.status, 0, result.stderr);
    assert.notInclude(result.verbs, "create-tag");
    assert.includeMembers(result.verbs, ["release create", "release upload", "release edit"]);
  });

  it("changes nothing on a public release and exits 1", () => {
    const result = runStep(setUp({ tag: `commit ${RUN_SHA}`, release: "false" }));
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /Release v1\.0\.0 is public, and a public release is final\./);
    assert.deepStrictEqual(
      result.verbs.filter((verb) => verb.startsWith("release") || verb === "create-tag"),
      ["release view"],
    );
  });

  it("keeps every asset of a public release when a rerun fails", () => {
    // The first attempt published the release. The rerun then meets a failed upload.
    const env = setUp({
      tag: `commit ${RUN_SHA}`,
      release: "false",
      assets: "latest.yml old",
      flags: ["upload-fails"],
    });
    const rerun = runStep(env);
    assert.strictEqual(rerun.status, 1);
    assert.strictEqual(rerun.assets, "latest.yml old");
    assert.isTrue(isPublic(rerun.release));
    assert.notInclude(rerun.verbs, "release upload");
    assert.notInclude(rerun.verbs, "release edit");
  });

  it("adds only the missing assets to a release that a person published", () => {
    const env = setUp({ tag: `commit ${RUN_SHA}`, release: "false", event: "release" });
    NodeFS.writeFileSync(NodePath.join(env.root, "release-assets", "app.zip"), "zip\n");
    NodeFS.writeFileSync(NodePath.join(env.state, "assets"), "latest.yml old\n");
    const result = runStep(env);
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stderr, /already has latest\.yml\. The job left that asset unchanged\./);
    const uploads = result.calls.filter((call) => call.startsWith("release upload"));
    assert.strictEqual(uploads.length, 1);
    assert.notInclude(uploads[0], "--clobber");
    assert.notInclude(uploads[0], "latest.yml");
    assert.deepStrictEqual(result.assets.split("\n"), ["latest.yml old", "app.zip new"]);
    assert.notInclude(result.verbs, "release edit");
  });

  it("keeps every asset of a published release when the release event upload fails", () => {
    const env = setUp({
      tag: `commit ${RUN_SHA}`,
      release: "false",
      event: "release",
      assets: "latest.yml old",
      flags: ["upload-fails"],
    });
    NodeFS.writeFileSync(NodePath.join(env.root, "release-assets", "app.zip"), "zip\n");
    const result = runStep(env);
    assert.strictEqual(result.status, 1);
    assert.strictEqual(result.assets, "latest.yml old");
    assert.notInclude(result.verbs, "release edit");
  });

  it("stops a release event run when a person returned the release to draft", () => {
    const env = setUp({
      tag: `commit ${RUN_SHA}`,
      release: "true",
      event: "release",
      assets: "latest.yml old",
    });
    const result = runStep(env);
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /Release v1\.0\.0 is a draft again\./);
    assert.strictEqual(result.release, "true");
    assert.strictEqual(result.assets, "latest.yml old");
    assert.notInclude(result.verbs, "release upload");
    assert.notInclude(result.verbs, "release edit");
  });

  it("stops a release event run when a person deleted the release", () => {
    const result = runStep(setUp({ tag: `commit ${RUN_SHA}`, event: "release" }));
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /Release v1\.0\.0 no longer exists\./);
    assert.strictEqual(result.release, "");
    assert.notInclude(result.verbs, "create-tag");
    assert.notInclude(result.verbs, "release create");
    assert.notInclude(result.verbs, "release upload");
  });

  it("stops a release event run on an incomplete asset and names it", () => {
    const env = setUp({
      tag: `commit ${RUN_SHA}`,
      release: "false",
      event: "release",
      assets: "latest.yml old starter 0",
    });
    NodeFS.writeFileSync(NodePath.join(env.root, "release-assets", "app.zip"), "zip\n");
    const result = runStep(env);
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /incomplete asset: latest\.yml\./);
    assert.strictEqual(result.assets, "latest.yml old starter 0");
    assert.notInclude(result.verbs, "release upload");
  });

  it("stops without a create when gh cannot read the release", () => {
    const result = runStep(setUp({ flags: ["view-error"] }));
    assert.strictEqual(result.status, 1);
    assert.notInclude(result.verbs, "release create");
    assert.notInclude(result.verbs, "release upload");
  });
});

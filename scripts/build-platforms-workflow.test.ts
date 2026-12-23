// oxlint-disable effecttsgo/node-builtin-import -- reads the workflow file synchronously
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

const workflow = NodeFS.readFileSync(
  NodePath.join(import.meta.dirname, "..", ".github", "workflows", "build-platforms.yml"),
  "utf8",
);

// Splits the jobs map on its two-space job keys. The file has no other two-space keys.
const jobs = new Map(
  workflow
    .slice(workflow.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[a-z][a-z0-9-]*:\n)/)
    .slice(1)
    .map((block) => [block.slice(2, block.indexOf(":")), block] as const),
);

const job = (name: string) => {
  const block = jobs.get(name);
  assert.isDefined(block, `job ${name}`);
  return block!;
};
const field = (block: string, key: string) =>
  new RegExp(`^ {4}${key}: (.+)$`, "m").exec(block)?.[1] ?? "";

describe("build-platforms.yml", () => {
  it("stops the publish after a cancel or a failed platform, and not after a skipped one", () => {
    const publish = job("publish-release");
    const condition = field(publish, "if");
    assert.notInclude(condition, "always()");
    assert.match(condition, /^\$\{\{ !cancelled\(\) && /);
    assert.match(publish, /\n {4}needs:\s*\[[^\]]*\bbuild-bundle\b/);

    // Runs the condition as JavaScript. Each result is success, failure, cancelled or skipped.
    const body = condition
      .replace(/^\$\{\{ (.*) \}\}$/, "$1")
      .replace("cancelled()", "cancelled")
      .replace(/needs\.([a-z-]+)\./g, 'needs["$1"].');
    const evaluate = new Function("needs", "cancelled", `return ${body};`);
    const publishes = (results: Record<string, string>, cancelled = false) => {
      const all = {
        "migration-ids": "success",
        "build-bundle": "success",
        "build-linux": "success",
        "build-windows": "success",
        "build-macos": "skipped",
        "build-android": "success",
        ...results,
      };
      const needs = Object.fromEntries(
        Object.entries(all).map(([name, result]) => [name, { result }]),
      );
      return evaluate(
        { ...needs, meta: { result: "success", outputs: { should_publish: "true" } } },
        cancelled,
      ) as boolean;
    };

    assert.isTrue(publishes({}));
    assert.isTrue(publishes({ "build-macos": "success" }));
    assert.isTrue(publishes({ "build-android": "skipped" }));
    assert.isFalse(publishes({}, true));
    assert.isFalse(publishes({ "build-windows": "failure" }));
    assert.isFalse(publishes({ "build-android": "failure" }));
    assert.isFalse(publishes({ "build-macos": "cancelled" }));
    // A failed needed job skips every job after it, so skipped alone cannot pass.
    assert.isFalse(
      publishes({
        "build-bundle": "failure",
        "build-linux": "skipped",
        "build-windows": "skipped",
        "build-macos": "skipped",
      }),
    );
    assert.isFalse(publishes({ "build-linux": "failure", "build-windows": "skipped" }));
    assert.isFalse(
      publishes({
        "migration-ids": "failure",
        "build-bundle": "skipped",
        "build-linux": "skipped",
        "build-windows": "skipped",
        "build-android": "skipped",
      }),
    );
  });

  it("makes the tag with the refs API and proves it before a draft release exists", () => {
    const publish = job("publish-release");
    assert.match(publish, /RUN_SHA: \$\{\{ github\.sha \}\}/);
    const creates = publish
      .split("\n")
      .filter((line) => line.trim().startsWith("gh release create"));
    assert.strictEqual(creates.length, 1);
    assert.include(creates[0], "--verify-tag");
    assert.include(creates[0], "--draft");
    assert.notInclude(creates[0], "--target");

    const order = [
      "bash scripts/check-released-migration-ids.sh",
      'gh api --method POST "repos/$GITHUB_REPOSITORY/git/refs"',
      'require_tag "The job published nothing."',
      'gh release create "$TAG"',
      'gh release upload "$TAG"',
      'require_tag "The release stays a draft."',
      'gh release edit "$TAG" --draft=false',
    ].map((text) => publish.indexOf(text));
    for (const index of order) assert.isAbove(index, -1);
    assert.deepStrictEqual(
      order,
      order.toSorted((left, right) => left - right),
    );
  });

  it("serializes the publish job across versions without a cancel of the running one", () => {
    const publish = job("publish-release");
    assert.match(
      publish,
      /\n {4}concurrency:\n {6}group: publish-release-\$\{\{ github\.repository \}\}\n {6}cancel-in-progress: false\n/,
    );
    assert.notMatch(workflow, /\bqueue:/);
  });

  it("checks migration ids against every published release before any build starts", () => {
    for (const name of ["migration-ids", "publish-release"]) {
      const block = job(name);
      assert.include(block, "bash scripts/check-released-migration-ids.sh", name);
      assert.include(block, "scripts/check-migration-ids.mjs\n", name);
      assert.include(block, "scripts/check-released-migration-ids.sh\n", name);
    }
    assert.notInclude(workflow, "actions/runs");
    for (const [name, block] of jobs) {
      if (!name.startsWith("build-")) continue;
      const needs = field(block, "needs");
      assert.isTrue(
        needs.includes("migration-ids") || needs.includes("build-bundle"),
        `${name} waits for migration-ids`,
      );
    }
    assert.include(field(job("build-bundle"), "needs"), "migration-ids");
    assert.include(field(job("publish-release"), "if"), "needs.migration-ids.result == 'success'");
  });
});
